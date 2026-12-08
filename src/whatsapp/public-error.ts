// F1.8 (D5): o que o navegador recebe quando o WhatsApp falha. A mensagem crua do erro (Baileys,
// rede, sistema de arquivos) pode trazer caminhos, ids e detalhes internos; ela fica só no log
// do servidor, que já passa pelo filtro de logs seguros. Para a tela vai um texto fixo, exceto
// nos erros do próprio CRM escritos para o usuário (sessão em uso por outra instância).
import { SessionLockedError } from './session-lock.js';

export const WHATSAPP_PUBLIC_ERRORS = {
  restart: 'Falha ao reiniciar a conexão com o WhatsApp. Tente conectar novamente.',
  start: 'Não foi possível iniciar o WhatsApp. Tente novamente em instantes.',
  qr: 'Não foi possível gerar a imagem do QR Code. Tente conectar novamente.'
} as const;

export function publicWhatsAppError(error: unknown, fallback: string): string {
  if (error instanceof SessionLockedError) return error.message;
  return fallback;
}
