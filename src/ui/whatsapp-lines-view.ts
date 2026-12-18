// Textos da tela de números de WhatsApp (Configurações > WhatsApp), separados para teste.
export type LineStatus = 'connected' | 'qr' | 'connecting' | 'off' | 'disconnected';

/** Estado do número em palavras: a cor nunca é a única pista. */
export function lineStatusLabel(status: LineStatus): string {
  switch (status) {
    case 'connected': return 'Ligado e conectado';
    case 'qr': return 'Aguardando leitura do QR Code';
    case 'connecting': return 'Conectando...';
    case 'off': return 'Desligado';
    default: return 'Sem conexão';
  }
}

/** 5585999990001 -> +55 (85) 99999-0001. Outros formatos saem com + e os dígitos. */
export function formatLinePhone(digits: string): string {
  const d = (digits || '').replace(/\D/g, '');
  const br = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(d);
  if (br) return `+55 (${br[1]}) ${br[2]}-${br[3]}`;
  return d ? '+' + d : '';
}

/** Nome do número de uma conversa, só quando o CRM tem mais de um número. */
export function conversationLineName(lineId: string | undefined, lines: Array<{ id: string; name: string }>): string {
  if (lines.length < 2 || !lineId) return '';
  return lines.find(line => line.id === lineId)?.name ?? '';
}
