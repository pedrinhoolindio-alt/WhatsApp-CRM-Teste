// Resolução do destinatário (telefone -> JID PN ou LID). Extraída do server.ts na F1.4
// sem mudar comportamento; o socket chega por injeção e é lido uma vez por chamada.
import type { WhatsAppAccess } from '../crm/routes/contacts.js';

export function createRecipientResolver(whatsapp: WhatsAppAccess) {
  /**
   * WhatsApp passou a identificar muitos contatos por LID. Na linha 7 do Baileys,
   * o mapeamento PN -> LID é mantido no SignalRepository e deve ser preferido
   * quando estiver disponível; o número continua sendo mantido no cadastro do CRM.
   */
  async function resolveRecipientJidFromPhone(phone: string): Promise<string | null> {
    if (!whatsapp.socket() || !whatsapp.connected()) throw new Error('WhatsApp não está conectado.');
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 15) {
      throw new Error('Informe um telefone válido com código do país e DDD.');
    }

    const pnJid = digits + '@s.whatsapp.net';
    const matches = await whatsapp.socket()!.onWhatsApp(pnJid);
    const match = Array.isArray(matches)
      ? matches.find((entry: any) => entry?.exists && typeof entry?.jid === 'string')
      : undefined;

    if (!match?.jid) return null;

    const signalRepository = (whatsapp.socket() as any).signalRepository;
    const lidMapping = signalRepository?.lidMapping;
    if (typeof lidMapping?.getLIDForPN === 'function') {
      try {
        const lidJid = await lidMapping.getLIDForPN(match.jid || pnJid);
        if (typeof lidJid === 'string' && (lidJid.endsWith('@lid') || lidJid.endsWith('@hosted.lid'))) {
          console.log('[WhatsApp][jid-resolution]', {
            inputType: 'phone',
            resolvedType: 'lid',
            mappingAvailable: true
          });
          return lidJid;
        }
      } catch (error) {
        console.warn('[WhatsApp][jid-resolution] Não foi possível resolver LID; usando PN:', error instanceof Error ? error.message : String(error));
      }
    }

    console.log('[WhatsApp][jid-resolution]', {
      inputType: 'phone',
      resolvedType: 's.whatsapp.net',
      mappingAvailable: false
    });
    return match.jid;
  }

  return resolveRecipientJidFromPhone;
}
