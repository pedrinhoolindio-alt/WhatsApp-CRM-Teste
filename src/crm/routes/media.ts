// Rota de download de anexos. Extraída do server.ts na F1.4 sem mudar comportamento.
import express from 'express';
import fs from 'fs';
import path from 'path';
import { currentUser, type CrmUser } from '../../auth.js';
import type { StoredConversation, StoredMediaAttachment } from '../types.js';

export type MediaRoutesDeps = {
  mediaDir: string;
  mediaFiles: Map<string, StoredMediaAttachment>;
  conversations: Map<string, StoredConversation>;
  canViewConversation: (user: CrmUser, conversation: StoredConversation) => boolean;
};

export function mediaRoutes({ mediaDir: MEDIA_DIR, mediaFiles, conversations, canViewConversation }: MediaRoutesDeps) {
  const router = express.Router();

  router.get('/api/media/:id', (req, res) => {
    const id = typeof req.params.id === 'string' ? req.params.id : '';
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      return res.status(400).json({ error: 'Identificador de anexo inválido.' });
    }

    const media = mediaFiles.get(id);
    if (!media) return res.status(404).json({ error: 'Anexo não encontrado.' });
    const actor = currentUser(req);
    if (actor.role === 'agent') {
      const owningConversation = [...conversations.values()].find(conversation => conversation.messages.some(message => message.attachment?.id === id));
      if (!owningConversation || !canViewConversation(actor, owningConversation)) return res.status(403).json({ error: 'Você não tem acesso a este anexo.' });
    }

    const mediaRoot = path.resolve(MEDIA_DIR);
    const filePath = path.resolve(MEDIA_DIR, media.storageName);
    if (!filePath.startsWith(mediaRoot + path.sep)) {
      return res.status(400).json({ error: 'Caminho de anexo inválido.' });
    }

    if (!fs.existsSync(filePath) || !fs.lstatSync(filePath).isFile()) {
      return res.status(404).json({ error: 'Arquivo do anexo não está disponível no armazenamento.' });
    }

    const disposition = ['image', 'video', 'audio', 'sticker'].includes(media.kind) ? 'inline' : 'attachment';
    const safeFallbackName = media.originalName.replace(/["\\\\\r\n]/g, '_');
    res.setHeader('Content-Type', media.mimetype);
    res.setHeader('Content-Length', String(fs.statSync(filePath).size));
    res.setHeader('Content-Disposition', `${disposition}; filename="${safeFallbackName}"; filename*=UTF-8''${encodeURIComponent(media.originalName)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');

    const stream = fs.createReadStream(filePath);
    stream.on('error', error => {
      console.error('[CRM][media] Erro ao ler anexo:', { id, detail: error.message });
      if (!res.headersSent) res.status(500).json({ error: 'Não foi possível ler o anexo.' });
      else res.destroy(error);
    });
    stream.pipe(res);
  });

  return router;
}
