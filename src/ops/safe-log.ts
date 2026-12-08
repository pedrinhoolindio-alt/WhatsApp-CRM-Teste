// F1.7: logs seguros. Tudo o que o servidor escreve no console passa por redactLogText antes de
// sair, inclusive erros de bibliotecas (Baileys, Express) que trazem números e JIDs na mensagem
// ou no stack. Regra: nenhum número de telefone, JID, e-mail ou segredo longo nos logs.
// Conteúdo de mensagem não é registrado pelo código (os logs de chegada/envio só levam tipo,
// contagens e ids); o filtro é a segunda barreira, não a primeira.
import { format } from 'util';

const MAX_LINE = 4_000;

const SECRET_KEYS = '(?:bearer|authorization|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|passwd|senha|cookie|set-cookie)';

/** Troca dados pessoais e segredos por marcadores. */
export function redactLogText(text: string): string {
  return text
    // JIDs do WhatsApp: 5585...@s.whatsapp.net, 123:4@lid, grupos, listas.
    .replace(/[\w.+:-]*@(?:s\.whatsapp\.net|hosted\.lid|lid|g\.us|c\.us|broadcast|newsletter)\b/gi, '[jid]')
    // E-mails.
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]')
    // Autorização: "Bearer xxx", chave: "valor entre aspas" (com espaços e pontuação) e chave=valor.
    .replace(/\bbearer\s+[^\s"',;}]+/gi, 'Bearer [segredo]')
    // Authorization e Cookie: o valor inteiro até o fim da linha (esquema + credencial, vários cookies).
    .replace(/\b(authorization|proxy-authorization|cookie|set-cookie)(["']?\s*:\s*)(?!["'])[^\r\n"'}]+/gi, '$1$2[segredo]')
    .replace(new RegExp(`(${SECRET_KEYS}["']?\\s*[:=]\\s*)(["'])(?:\\\\.|(?!\\2).)*\\2`, 'gi'), '$1$2[segredo]$2')
    .replace(new RegExp(`(${SECRET_KEYS}["']?\\s*[:=]\\s*)(?!["'\\[])[^\\s"',;}]+`, 'gi'), '$1[segredo]')
    // Segredos longos (chaves, tokens em base64/hex): 32+ caracteres sem separadores.
    .replace(/(?<![\w/.])[A-Za-z0-9+/_]{32,}={0,2}(?![\w/])/g, '[segredo]')
    // Telefones e ids numéricos longos: 8+ dígitos, seguidos ou com separadores de telefone
    // (espaço, parênteses, ponto, hífen), com ou sem +código do país. Não pega datas ISO
    // (2026-12-08), horas, UUIDs nem hashes (dígitos colados em letras ficam de fora).
    .replace(/(?<![\w+])(?!\d{4}-\d{2}-\d{2}(?!\d))\+?\(?\d(?:[\s().-]{0,3}\d){7,}\)?(?![\w])/g, '[número]');
}

export function formatSafe(args: unknown[]): string {
  const text = redactLogText(format(...args));
  return text.length > MAX_LINE ? text.slice(0, MAX_LINE) + '… [cortado]' : text;
}

type ConsoleLike = Pick<Console, 'log' | 'info' | 'warn' | 'error' | 'debug'>;
type WritableLike = { write: (...args: any[]) => boolean };
const STREAM_INSTALLED = Symbol.for('crm.safeStream');

/**
 * Filtra também escritas diretas em process.stdout/stderr (bibliotecas que não usam console).
 * Cada pedaço escrito é filtrado por inteiro; o console já chega aqui filtrado (o filtro é
 * idempotente).
 */
export function installSafeStream(stream: WritableLike) {
  if ((stream as any)[STREAM_INSTALLED]) return;
  const original = stream.write.bind(stream);
  stream.write = (chunk: unknown, ...rest: unknown[]) => {
    if (typeof chunk === 'string') return original(redactLogText(chunk), ...rest);
    if (chunk instanceof Uint8Array) {
      // Com Buffer/Uint8Array o Node ignora o encoding (os bytes já estão definidos). Os bytes
      // são lidos como UTF-8, filtrados e escritos como texto UTF-8; o encoding do chamador não
      // é repassado porque passaria a valer para o texto filtrado (ex.: 'hex' o corromperia).
      // O callback continua sendo repassado.
      if (typeof rest[0] === 'string') rest.shift();
      return original(redactLogText(Buffer.from(chunk).toString('utf8')), 'utf8', ...rest);
    }
    return original(chunk, ...rest);
  };
  (stream as any)[STREAM_INSTALLED] = true;
}
const INSTALLED = Symbol.for('crm.safeConsole');

/** Passa log/info/warn/error/debug do console por formatSafe. Idempotente. */
export function installSafeConsole(target: ConsoleLike = console) {
  if ((target as any)[INSTALLED]) return;
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    const original = target[method].bind(target);
    target[method] = (...args: unknown[]) => original(formatSafe(args));
  }
  (target as any)[INSTALLED] = true;
}
