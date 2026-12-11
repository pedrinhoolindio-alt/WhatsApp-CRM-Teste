// F1.7: envio idempotente com proteção em memória e registro durável.
// Um clique repetido, duplo envio do navegador ou nova tentativa após perda da resposta
// não devem mandar a mesma mensagem duas vezes. O cliente envia Idempotency-Key, reutilizada
// nas tentativas do mesmo envio:
// - mesma chave e conteúdo, envio concluído → reproduz a resposta, sem reenviar;
// - mesma chave enquanto o envio está em andamento → aguarda até 30 s; se não concluir,
//   responde 409 e mantém a chave reservada;
// - mesma chave após reinício com intenção pendente → responde 409 como resultado ambíguo;
//   o operador deve conferir a conversa no WhatsApp antes de qualquer nova tentativa;
// - mesma chave e conteúdo diferente → 422;
// - falha 4xx de pré-condição → libera a chave, pois o envio não foi aceito pela rota;
// - falha 5xx ou ausência de resposta conclusiva → mantém a intenção durável como ambígua;
// - respostas 2xx confirmadas são persistidas antes de chegar ao navegador e podem ser
//   reproduzidas após reinício.
// A chave vale por usuário e por rota. Sem o cabeçalho, nada muda.
//
// Limite da garantia (não é "exatamente uma vez"): se a conexão cair durante o envio,
// não há como saber automaticamente se o WhatsApp aceitou a mensagem. O CRM bloqueia
// o reenvio automático nesse caso e exige conferência humana. O livro durável fica em
// data/send-ledger.json; intenções pendentes não expiram automaticamente. Resultados
// concluídos expiram após 24 horas. O cache em memória continua acelerando repetições
// enquanto o processo está ativo.
import { createHash } from 'crypto';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { currentUser } from '../auth.js';
import { LedgerOwnerLimitError, type DurableSendLedger } from './durable-send-ledger.js';
import { newOutgoingMessageId } from './outgoing-media.js';

/** Código das respostas de resultado incerto: o navegador abre a conferência em vez de um erro comum. */
export const SEND_UNCERTAIN = 'send_uncertain';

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
      // Reserva o espaço antes de qualquer await: pedidos concorrentes não podem ultrapassar o limite.
      res.set('Retry-After', '5');
      return res.status(503).json({ error: 'Muitos envios em andamento. Aguarde alguns segundos e tente de novo.' });
    }

    let settle!: (result: Result | null) => void;
    const settled = new Promise<Result | null>(resolve => { settle = resolve; });
    const entry: Entry = { fingerprint: print, result: null, done: false, expiresAt: Infinity, settled };
    cache.entries.set(cacheKey, entry);

    if (ledger) {
      try {
        // O id da mensagem é escolhido antes do envio e gravado com a intenção: o eco do
        // WhatsApp com esse id conclui a intenção pendente (confirmEcho), mesmo após reinício.
        const messageId = newOutgoingMessageId();
        const durable = await ledger.begin(cacheKey, print, { owner: user?.id ?? '', messageId });
        if (durable.kind === 'started') {
          res.locals.outgoingMessageId = messageId;
          res.locals.idempotencyLedgerKey = { key: cacheKey, fingerprint: print };
        }
        if (durable.kind === 'conflict') {
          cache.entries.delete(cacheKey);
          entry.expiresAt = 0;
          settle(null);
          return res.status(422).json({ error: 'Esta chave de envio já foi usada para outro conteúdo.' });
        }
        if (durable.kind === 'pending') {
          cache.entries.delete(cacheKey);
          entry.expiresAt = 0;
          settle(null);
          return res.status(409).json({ error: 'O resultado do envio anterior é incerto. Confira a conversa no WhatsApp antes de tentar novamente; o CRM não repetirá o envio automaticamente.', code: SEND_UNCERTAIN, scope, key });
        }
        if (durable.kind === 'completed') {
          const result = durable.entry.result!;
          entry.result = result;
          entry.done = true;
          entry.expiresAt = cache.now() + cache.ttlMs;
          settle(result);
          res.set('Idempotent-Replayed', 'true');
          return res.status(result.status).json(result.body);
        }
      } catch (error) {
        if (cache.entries.get(cacheKey) === entry) cache.entries.delete(cacheKey);
        entry.expiresAt = 0;
        settle(null);
        if (error instanceof LedgerOwnerLimitError) {
          return res.status(429).json({ error: error.message, code: 'send_uncertain_limit' });
        }
        console.error('[CRM][send-ledger] Não foi possível reservar a chave de envio:', error);
        res.set('Retry-After', '5');
        return res.status(503).json({ error: 'Não foi possível registrar a intenção de envio com segurança. Nenhuma mensagem foi enviada.' });
      }
    }

    // O resultado é guardado quando a rota responde, mesmo que o navegador já tenha fechado a
    // conexão: é justamente a resposta perdida que a nova tentativa vai receber.
    const json = res.json.bind(res);
    res.json = (body: unknown) => {
      if (!entry.done && entry.expiresAt === Infinity) {
        const result = { status: res.statusCode, body };
        if (result.status >= 200 && result.status < 300) {
          // A resposta confirmada precisa estar durável antes de chegar ao navegador.
          // Persistência assíncrona antes de enviar a resposta HTTP. Se falhar, a intenção
          // permanece pending no disco e o cliente recebe erro sem liberar reenvio automático.
          void (async () => {
            try {
              await ledger?.complete(cacheKey, print, result);
              entry.result = result;
              entry.done = true;
              entry.expiresAt = cache.now() + cache.ttlMs;
              settle(result);
              json(body);
            } catch (error) {
              console.error('[CRM][send-ledger] Envio ocorreu, mas não foi possível confirmar o resultado no disco:', error);
              if (cache.entries.get(cacheKey) === entry) cache.entries.delete(cacheKey);
              entry.expiresAt = 0;
              settle(null);
              res.statusCode = 502;
              json({ error: 'O envio pode ter sido realizado, mas não foi possível confirmar seu registro. Confira a conversa no WhatsApp antes de tentar novamente.', code: SEND_UNCERTAIN, scope, key });
            }
          })();
          return res;
        } else {
          // Só erros 4xx são pré-condições recusadas antes do envio. 5xx permanece ambíguo:
          // o WhatsApp pode ter aceitado a mensagem antes da falha local.
          if ((result.status < 500 || res.locals.idempotencySafeToRetry === true) && ledger) {
            void ledger.release(cacheKey, print).then(() => {
              if (cache.entries.get(cacheKey) === entry) cache.entries.delete(cacheKey);
              entry.expiresAt = 0;
              settle(null);
              json(body);
            }).catch(error => {
              console.error('[CRM][send-ledger] Não foi possível liberar a intenção recusada:', error);
              if (cache.entries.get(cacheKey) === entry) cache.entries.delete(cacheKey);
              entry.expiresAt = 0;
              settle(null);
              res.statusCode = 503;
              res.set('Retry-After', '5');
              json({ error: 'A solicitação foi recusada, mas não foi possível atualizar o livro de envios. Confira o estado antes de tentar novamente.' });
            });
            return res;
          }
          if (cache.entries.get(cacheKey) === entry) cache.entries.delete(cacheKey);
          entry.expiresAt = 0;
          settle(null);
        }
      }
      return json(body);
    };
    // A rota respondeu sem passar por res.json (ex.: erro inesperado tratado pelo Express)
    // ou o navegador desistiu antes de 'finish': o resultado não é conclusivo. Mantemos a
    // intenção durável pendente para bloquear reenvio automático após a possível aceitação.
    res.once('finish', () => {
      if (entry.done || entry.expiresAt !== Infinity) return;
      // Sem resposta HTTP conclusiva, a intenção fica durável e ambígua.
      if (cache.entries.get(cacheKey) === entry) cache.entries.delete(cacheKey);
      entry.expiresAt = 0;
      settle(null);
    });
    next();
  };
}
