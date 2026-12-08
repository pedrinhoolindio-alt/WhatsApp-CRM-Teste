// F1.7: logs seguros. Tudo o que o servidor escreve no console passa por redactLogText antes de
// sair, inclusive erros de bibliotecas (Baileys, Express) que trazem números e JIDs na mensagem
// ou no stack. Regra: nenhum número de telefone, JID, e-mail ou segredo longo nos logs.
// Conteúdo de mensagem não é registrado pelo código (os logs de chegada/envio só levam tipo,
// contagens e ids); o filtro é a segunda barreira, não a primeira.
import { format } from 'util';

const MAX_LINE = 4_000;

/** Troca dados pessoais e segredos por marcadores. */
export function redactLogText(text: string): string {
  return text
    // JIDs do WhatsApp: 5585...@s.whatsapp.net, 123:4@lid, grupos, listas.
    .replace(/[\w.+:-]*@(?:s\.whatsapp\.net|hosted\.lid|lid|g\.us|c\.us|broadcast|newsletter)\b/gi, '[jid]')
    // E-mails.
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]')
    // Cabeçalhos/valores de autorização.
    .replace(/\bbearer\s+[^\s"',}]+/gi, 'Bearer [segredo]')
    .replace(/(bearer|authorization|token|secret|password|senha|cookie)(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1$2[segredo]')
    // Segredos longos (chaves, tokens em base64/hex): 32+ caracteres sem separadores.
    .replace(/(?<![\w/.])[A-Za-z0-9+/_]{32,}={0,2}(?![\w/])/g, '[segredo]')
    // Números de telefone e ids numéricos longos: 8+ dígitos seguidos...
    .replace(/\d{8,}/g, '[número]')
    // ...ou telefone formatado: (85) 99999-0001, 85 99999-0001. Datas e horas não casam.
    .replace(/\(?\b\d{2,3}\)?[\s-]\d{4,5}-?\d{4}\b/g, '[número]');
}

export function formatSafe(args: unknown[]): string {
  const text = redactLogText(format(...args));
  return text.length > MAX_LINE ? text.slice(0, MAX_LINE) + '… [cortado]' : text;
}

type ConsoleLike = Pick<Console, 'log' | 'info' | 'warn' | 'error' | 'debug'>;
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
