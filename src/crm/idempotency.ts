// F1.7: envio idempotente. Um clique repetido, um duplo envio do navegador ou uma nova tentativa
// depois de a resposta se perder (rede caiu, aba recarregada) não podem mandar a mesma mensagem
// duas vezes ao contato. O cliente manda o cabeçalho Idempotency-Key (um id por envio, reusado
// nas novas tentativas do mesmo envio):
// - mesma chave e mesmo conteúdo, envio concluído com sucesso → devolve a mesma resposta, sem
//   reenviar (cabeçalho Idempotent-Replayed: true);
// - mesma chave enquanto o primeiro envio ainda está em andamento → espera por ele (até 30 s) e
//   devolve o mesmo resultado; se ele falhar, 409 e a chave fica livre para nova tentativa; se
//   ainda não terminou, 409 e a chave continua reservada (um envio em andamento nunca é
//   descartado, nem pela idade);
// - mesma chave com outro conteúdo → 422 (chave reaproveitada por engano);
// - falha (resposta fora de 2xx) não fica guardada: a nova tentativa envia de fato.
// - até 1.000 chaves; se todas forem de envios ainda em andamento, a chave nova recebe 503
//   (Retry-After) em vez de o cache crescer sem limite.
// A chave vale por usuário e por rota. Sem o cabeçalho, nada muda.
//
// Limite da garantia (não é "exatamente uma vez"): o resultado fica só em memória, por 10
// minutos. Se o processo cair depois de o WhatsApp aceitar a mensagem e antes de a rota responder,
// ou se o servidor reiniciar, a mesma chave deixa de ser reconhecida e uma nova tentativa envia
// de novo. Nessa janela não dá para saber se o WhatsApp aceitou; o servidor nunca repete um envio
// por conta própria, só quando o usuário tenta de novo. Registrar o envio de forma durável antes
// de chamar o WhatsApp, com reconciliação na partida, fica para uma fatia própria.
import { createHash } from 'crypto';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { currentUser } from '../auth.js';
import type { DurableSendLedger } from './durable-send-ledger.js';

export const IDEMPOTENCY_TTL_MS = 10 * 60_000;
export const IDEMPOTENCY_MAX_ENTRIES = 1_000;
const KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

type Result = { status: number; body: unknown };
type Entry = { fingerprint: string; result: Result | null; done: boolean; expiresAt: number; settled: Promise<Result | null> };

export type IdempotencyCache = {
  entries: Map<string, Entry>;
  ttlMs: number;
  maxEntries: number;
  /** Quanto um pedido repetido espera o envio original em andamento antes de responder 409. */
  waitMs: number;
  now: () => number;
};

export const IDEMPOTENCY_WAIT_MS = 30_000;

export function createIdempotencyCache({ ttlMs = IDEMPOTENCY_TTL_MS, maxEntries = IDEMPOTENCY_MAX_ENTRIES, waitMs = IDEMPOTENCY_WAIT_MS, now = Date.now } = {}): IdempotencyCache {
  return { entries: new Map(), ttlMs, maxEntries, waitMs, now };
}

const PENDING = Symbol('pending');

function prune(cache: IdempotencyCache) {
  const now = cache.now();
  // Só saem os concluídos vencidos. Um envio em andamento nunca é descartado pela idade: a chamada
  // ao WhatsApp pode ainda terminar, e liberar a chave permitiria um segundo envio.
  for (const [key, entry] of cache.entries) if (entry.done && entry.expiresAt <= now) cache.entries.delete(key);
  // Abre espaço para uma chave nova descartando os concluídos mais antigos (Map mantém a ordem
  // de inserção). Envios em andamento nunca são descartados: protegem um envio ativo.
  for (const [key, entry] of cache.entries) {
    if (cache.entries.size < cache.maxEntries) break;
    if (entry.done) cache.entries.delete(key);
  }
}

export const fingerprintOf = (...parts: unknown[]) => {
  const hash = createHash('sha256');
  for (const part of parts) {
    hash.update(Buffer.isBuffer(part) ? part : Buffer.from(JSON.stringify(part ?? null)));
    hash.update('\u0000');
  }
  return hash.digest('hex');
};

/**
 * Middleware para uma rota de envio. `fingerprint` resume o conteúdo do pedido (destino, texto,
 * arquivo): a mesma chave com outro conteúdo é recusada.
 */
export function idempotent(cache: IdempotencyCache, scope: string, fingerprint: (req: Request) => string, ledger?: DurableSendLedger): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    const key = req.get('Idempotency-Key');
    if (key === undefined) return next();
    if (!KEY_PATTERN.test(key)) return res.status(400).json({ error: 'Cabeçalho Idempotency-Key inválido (use de 8 a 128 letras, números, "-" ou "_").' });

    prune(cache);
    const user = currentUser(req);
    const cacheKey = `${scope}\u0000${user?.id ?? ''}\u0000${key}`;
    const print = fingerprint(req);
    const existing = cache.entries.get(cacheKey);
    if (existing) {
      if (existing.fingerprint !== print) return res.status(422).json({ error: 'Esta chave de envio já foi usada para outro conteúdo.' });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const result = existing.done ? existing.result : await Promise.race([
        existing.settled,
        new Promise<typeof PENDING>(resolve => { timer = setTimeout(() => resolve(PENDING), cache.waitMs); })
      ]);
      clearTimeout(timer);
      // O envio original ainda não terminou: a chave continua reservada para ele (não envia de novo).
      if (result === PENDING) return res.status(409).json({ error: 'O envio anterior ainda não terminou. Aguarde e confira a conversa antes de tentar de novo.' });
      if (!result) return res.status(409).json({ error: 'O envio anterior com esta chave não foi concluído. Tente de novo.' });
      res.set('Idempotent-Replayed', 'true');
      return res.status(result.status).json(result.body);
    }


    if (cache.entries.size >= cache.maxEntries) {
      // Tudo ocupado por envios em andamento: recusa a chave nova em vez de crescer sem limite.
      res.set('Retry-After', '5');
      return res.status(503).json({ error: 'Muitos envios em andamento. Aguarde alguns segundos e tente de novo.' });
    }

    if (ledger) {
      try {
        const durable = ledger.begin(cacheKey, print);
        if (durable.kind === 'conflict') return res.status(422).json({ error: 'Esta chave de envio já foi usada para outro conteúdo.' });
        if (durable.kind === 'pending') return res.status(409).json({ error: 'O resultado do envio anterior é incerto. Confira a conversa no WhatsApp antes de tentar novamente; o CRM não repetirá o envio automaticamente.' });
        if (durable.kind === 'completed') {
          res.set('Idempotent-Replayed', 'true');
          return res.status(durable.entry.result!.status).json(durable.entry.result!.body);
        }
      } catch (error) {
        console.error('[CRM][send-ledger] Não foi possível reservar a chave de envio:', error);
        res.set('Retry-After', '5');
        return res.status(503).json({ error: 'Não foi possível registrar a intenção de envio com segurança. Nenhuma mensagem foi enviada.' });
      }
    }

    let settle!: (result: Result | null) => void;
    const settled = new Promise<Result | null>(resolve => { settle = resolve; });
    const entry: Entry = { fingerprint: print, result: null, done: false, expiresAt: Infinity, settled };
    cache.entries.set(cacheKey, entry);

    // O resultado é guardado quando a rota responde, mesmo que o navegador já tenha fechado a
    // conexão: é justamente a resposta perdida que a nova tentativa vai receber.
    const json = res.json.bind(res);
    res.json = (body: unknown) => {
      if (!entry.done && entry.expiresAt === Infinity) {
        const result = { status: res.statusCode, body };
        if (result.status >= 200 && result.status < 300) {
          // A resposta confirmada precisa estar durável antes de chegar ao navegador.
          ledger?.complete(cacheKey, print, result);
          entry.result = result;
          entry.done = true;
          entry.expiresAt = cache.now() + cache.ttlMs;
          settle(result);
        } else {
          // Só erros 4xx são pré-condições recusadas antes do envio. 5xx permanece ambíguo:
          // o WhatsApp pode ter aceitado a mensagem antes da falha local.
          if (result.status < 500) ledger?.release(cacheKey, print);
          if (cache.entries.get(cacheKey) === entry) cache.entries.delete(cacheKey);
          entry.expiresAt = 0;
          settle(null);
        }
      }
      return json(body);
    };
    // A rota respondeu sem passar por res.json (ex.: erro inesperado tratado pelo Express): conta
    // como falha e libera a chave. Navegador que desistiu ('close' antes de 'finish') não libera:
    // a rota pode ainda estar enviando.
    res.once('finish', () => {
      if (entry.done || entry.expiresAt !== Infinity) return;
      // Sem resposta HTTP conclusiva, mantemos a intenção durável como ambígua.
      if (cache.entries.get(cacheKey) === entry) cache.entries.delete(cacheKey);
      entry.expiresAt = 0;
      settle(null);
    });
    next();
  };
}
