// Rota de download de anexos. Extraída do server.ts na F1.4; na F1.6 passou a conferir
// tamanho e hash do arquivo antes de entregar.
import express from 'express';
import { verifyMediaFile } from '../media-integrity.js';
import { currentUser, type CrmUser } from '../../auth.js';
import { actorOf } from '../access.js';
import type { StoredConversation, StoredMediaAttachment } from '../types.js';
import type { AuditLog } from '../../ops/audit-log.js';
import { auditDenied } from '../audited.js';

export type MediaRoutesDeps = {
  mediaDir: string;
  mediaFiles: Map<string, StoredMediaAttachment>;
  conversations: Map<string, StoredConversation>;
  canViewConversation: (user: CrmUser, conversation: StoredConversation) => boolean;
  /** F1.8 (PR 5): anexo de conversa fora do alcance gera uma linha `denied`. */
  audit?: AuditLog;
};

const SAFE_INLINE_MIMETYPES = new Set([
  'image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp', 'image/avif',
  'video/mp4', 'video/webm', 'video/quicktime', 'video/3gpp',
  'audio/mpeg', 'audio/mp3', 'audio/ogg', 'audio/opus', 'audio/wav', 'audio/webm', 'audio/mp4', 'audio/aac', 'audio/amr'
]);

const ACTIVE_CONTENT_MIMETYPES = new Set([
  'image/svg+xml', 'text/html', 'application/xhtml+xml', 'application/javascript', 'text/javascript', 'text/xml', 'application/xml'
]);

export function mediaRoutes({ mediaDir: MEDIA_DIR, mediaFiles, conversations, canViewConversation, audit }: MediaRoutesDeps) {
  const router = express.Router();

  router.get('/api/media/:id', async (req, res) => {
    const id = typeof req.params.id === 'string' ? req.params.id : '';
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      return res.status(400).json({ error: 'Identificador de anexo inválido.' });
    }

    const media = mediaFiles.get(id);
    if (!media) return res.status(404).json({ error: 'Anexo não encontrado.' });
    const actor = currentUser(req);
    // F1.8 (PR 4): anexo só para quem vê a conversa dele por completo; fora disso, 404.
    // O administrador geral também baixa anexo cuja conversa não existe mais.
    if (actorOf(actor).kind !== 'admin') {
      const owningConversation = [...conversations.values()].find(conversation => conversation.messages.some(message => message.attachment?.id === id));
      if (!owningConversation || !canViewConversation(actor, owningConversation)) {
        if (owningConversation) auditDenied(audit, actor, 'media.get', { type: 'media', id }, owningConversation.id);
        return res.status(404).json({ error: 'Anexo não encontrado.' });
      }
    }

    // F1.6: abre o arquivo uma vez (sem seguir link), confere tamanho e hash e envia exatamente
    // os bytes conferidos. Arquivo trocado, truncado ou corrompido não é entregue; o registro
    // continua no índice para recuperação.
    let check;
    try {
      check = await verifyMediaFile(MEDIA_DIR, media, true);
    } catch (error) {
      console.error('[CRM][media] Erro ao conferir anexo:', { id, detail: (error as Error)?.message });
      return res.status(500).json({ error: 'Não foi possível ler o anexo.' });
    }
    if (check.state === 'invalid_path') return res.status(400).json({ error: 'Caminho de anexo inválido.' });
    if (check.state === 'missing' || check.state === 'not_file') {
      return res.status(404).json({ error: 'Arquivo do anexo não está disponível no armazenamento.' });
    }
    if (check.state === 'size_mismatch' || check.state === 'hash_mismatch') {
      console.error('[CRM][media] Anexo não confere com o índice:', { id, reason: check.state });
      return res.status(409).json({ error: 'O arquivo deste anexo está danificado e não será entregue. Restaure-o do backup.' });
    }
    const bytes = check.bytes!;

    const normalizedMime = String(media.mimetype || '').split(';')[0].trim().toLowerCase();
    const isSafeInline = ['image', 'video', 'audio', 'sticker'].includes(media.kind) && SAFE_INLINE_MIMETYPES.has(normalizedMime);
    const disposition = isSafeInline ? 'inline' : 'attachment';
    const responseMime = ACTIVE_CONTENT_MIMETYPES.has(normalizedMime) ? 'application/octet-stream' : (media.mimetype || 'application/octet-stream');
    const safeFallbackName = media.originalName.replace(/["\\\\\r\n]/g, '_');
    res.setHeader('Content-Type', responseMime);
    res.setHeader('Content-Length', String(bytes.length));
    res.setHeader('Content-Disposition', `${disposition}; filename="${safeFallbackName}"; filename*=UTF-8''${encodeURIComponent(media.originalName)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(bytes);
  });

  return router;
}
