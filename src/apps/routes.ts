// Rotas HTTP da camada Multi-App do CRM:
// - /api/apps/webhook/:appId (servidor ↔ servidor, autenticado via X-Quasar-Crm-Key: pagamento_aprovado, aviso_dono, alerta_uso_indevido)
// - /api/apps/:appId/inbox/* (servidor ↔ servidor autenticado via X-Quasar-Crm-Key: caixa de entrada unificada, texto/mídia, handoff do robô, etiquetas, funil e agendamento)
// - /api/apps, /api/apps/:appId/client, /api/apps/:appId/pix, /api/apps/:appId/link, /api/apps/:appId/reminders/run (autenticadas no CRM)
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { currentUser } from '../auth.js';
import type { StoredConversation, StoredMediaAttachment } from '../crm/types.js';
import type { AppRegistry } from './registry.js';
import { formatPixMessage } from './flow-engine.js';
import { VALID_FUNNEL_STAGES, type AppInboxManager } from './inbox-manager.js';
import {
  formatAbuseAlertForOwner,
  formatAbuseAlertForReseller,
  formatOwnerAlertMessage,
  formatPaymentApprovedMessage,
  type AppReminderScheduler
} from './reminder-scheduler.js';
import {
  AppConnectorError,
  type AppAbuseAlertPayload,
  type AppOwnerAlertPayload,
  type AppPaymentWebhookPayload,
  type AppWebhookPayload,
  type PlanCode
} from './types.js';

export type InboxMediaUpload = {
  kind: 'image' | 'video' | 'audio' | 'document';
  mimetype: string;
  fileName: string;
  dataBase64: string;
};

export type InboxBridge = {
  isConnected: () => boolean;
  listConversations: () => StoredConversation[];
  getConversation: (id: string) => StoredConversation | undefined;
  getMedia: (mediaId: string) => { attachment: StoredMediaAttachment; filePath: string } | null;
  sendMessage: (input: {
    conversationId?: string;
    phone?: string;
    text?: string;
    media?: InboxMediaUpload;
  }) => Promise<{ ok: boolean; conversationId?: string; error?: string }>;
};

export type AppRoutesDeps = {
  registry: AppRegistry;
  scheduler: AppReminderScheduler;
  inboxManager?: AppInboxManager;
  inboxBridge?: InboxBridge;
  autoFlowEnabled: () => boolean;
  remindersEnabled: () => boolean;
  ownerPhone?: () => string;
  sendToPhone: (input: { phone: string; text: string }) => Promise<boolean>;
};

export function appRoutes({
  registry,
  scheduler,
  inboxManager,
  inboxBridge,
  autoFlowEnabled,
  remindersEnabled,
  ownerPhone = () => '',
  sendToPhone
}: AppRoutesDeps) {
  const router = express.Router();

  // Webhook servidor ↔ servidor (isento de cookie de login, validado por chave secreta em tempo constante)
  // Suporta `pagamento_aprovado` (cliente), `aviso_dono` (somente Pedro) e `alerta_uso_indevido` (Pedro + revendedor).
  router.post('/api/apps/webhook/:appId', async (req, res) => {
    const connector = registry.get(req.params.appId);
    if (!connector || !connector.isConfigured()) {
      return res.status(404).json({ error: 'App não configurado.' });
    }
    const receivedKey = String(req.headers['x-quasar-crm-key'] ?? '');
    if (!connector.verifyWebhookKey(receivedKey)) {
      return res.status(401).json({ error: 'Chave de integração inválida.' });
    }
    const body = (req.body ?? {}) as Partial<AppWebhookPayload>;

    if (body.evento === 'alerta_uso_indevido') {
      const abuse = body as Partial<AppAbuseAlertPayload>;
      if (!abuse.motivo || !abuse.alerta_id) {
        return res.status(400).json({ error: 'Payload de alerta_uso_indevido inválido.' });
      }
      const dedupeKey = `webhook:${connector.id}:alerta_uso_indevido:${abuse.motivo}:${abuse.alerta_id}`;
      if (scheduler.hasSent(dedupeKey)) {
        return res.json({ ok: true, repetido: true, whatsapp_enviado: true });
      }
      const destinoDono = ownerPhone().replace(/\D/g, '');
      let ownerSent = false;
      let partnerSent = false;
      if (destinoDono) {
        ownerSent = await sendToPhone({
          phone: destinoDono,
          text: formatAbuseAlertForOwner(connector.name, abuse as AppAbuseAlertPayload)
        });
      }
      const partnerPhone = String(abuse.fone ?? '').replace(/\D/g, '');
      if (partnerPhone && partnerPhone !== destinoDono) {
        partnerSent = await sendToPhone({
          phone: partnerPhone,
          text: formatAbuseAlertForReseller(connector.name, abuse as AppAbuseAlertPayload)
        });
      }
      if (ownerSent || partnerSent) scheduler.markSent(dedupeKey);
      return res.json({ ok: true, whatsapp_enviado: ownerSent || partnerSent, dono_avisado: ownerSent, parceiro_avisado: partnerSent });
    }

    if ((body.evento !== 'pagamento_aprovado' && body.evento !== 'aviso_dono') || !body.pagamento_id) {
      return res.status(400).json({ error: 'Payload de webhook inválido.' });
    }
    const motivo = body.evento === 'aviso_dono' ? String((body as Partial<AppOwnerAlertPayload>).motivo ?? '') : '';
    if (body.evento === 'pagamento_aprovado' && !(body as Partial<AppPaymentWebhookPayload>).tipo) {
      return res.status(400).json({ error: 'Payload de pagamento sem tipo.' });
    }
    if (body.evento === 'aviso_dono' && !motivo) {
      return res.status(400).json({ error: 'Payload de aviso_dono sem motivo.' });
    }

    const dedupeKey = `webhook:${connector.id}:${body.evento}:${motivo}:${body.pagamento_id}`;
    if (scheduler.hasSent(dedupeKey)) {
      return res.json({ ok: true, repetido: true, whatsapp_enviado: true });
    }

    let enviado = false;
    if (body.evento === 'aviso_dono') {
      // Nunca envia aviso_dono ao cliente — roteia exclusivamente para QUASAR_OWNER_PHONE.
      const destinoDono = ownerPhone().replace(/\D/g, '');
      if (destinoDono) {
        const text = formatOwnerAlertMessage(connector.name, body as AppOwnerAlertPayload);
        enviado = await sendToPhone({ phone: destinoDono, text });
      }
      if (enviado) scheduler.markSent(dedupeKey);
      // O Studio só repete o aviso se ouvir que não deu. Sem telefone do dono ou com o WhatsApp fora, ok precisa ser false.
      return res.json({ ok: enviado, whatsapp_enviado: enviado });
    }

    const pag = body as AppPaymentWebhookPayload;
    if (pag.fone) {
      const text = formatPaymentApprovedMessage(connector.name, pag);
      enviado = await sendToPhone({ phone: pag.fone, text });
    }
    if (enviado || !pag.fone) {
      scheduler.markSent(dedupeKey);
    }
    return res.json({ ok: true, whatsapp_enviado: enviado });
  });

  // ---------- Caixa de entrada unificada WhatsApp para o App (servidor ↔ servidor via X-Quasar-Crm-Key) ----------
  const authorizeInbox = (req: express.Request, res: express.Response) => {
    const connector = registry.get(String(req.params.appId ?? ''));
    if (!connector || !connector.isConfigured()) {
      res.status(404).json({ error: 'App não configurado.' });
      return null;
    }
    const receivedKey = String(req.headers['x-quasar-crm-key'] ?? '');
    if (!connector.verifyWebhookKey(receivedKey)) {
      res.status(401).json({ error: 'Chave de integração inválida.' });
      return null;
    }
    if (!inboxBridge || !inboxManager) {
      res.status(503).json({ error: 'Caixa de entrada do WhatsApp indisponível.' });
      return null;
    }
    return { connector, bridge: inboxBridge, manager: inboxManager };
  };

  router.get('/api/apps/:appId/inbox/conversations', (req, res) => {
    const ctx = authorizeInbox(req, res);
    if (!ctx) return;
    const conversations = ctx.bridge.listConversations().map((c) => {
      const bot = ctx.manager.getBotState(c.id);
      const meta = ctx.manager.getMeta(c.id);
      return {
        id: c.id,
        name: c.name,
        phone: c.phone,
        lastMessage: c.lastMessage,
        time: c.time,
        unread: c.unread,
        messageCount: c.messages.length,
        botPaused: bot.paused,
        botUpdatedBy: bot.updatedBy,
        tags: meta.tags,
        funnelStage: meta.funnelStage
      };
    });
    return res.json({
      connected: ctx.bridge.isConnected(),
      funnelStages: VALID_FUNNEL_STAGES,
      conversations
    });
  });

  router.get('/api/apps/:appId/inbox/conversations/:id/messages', (req, res) => {
    const ctx = authorizeInbox(req, res);
    if (!ctx) return;
    const conv = ctx.bridge.getConversation(req.params.id);
    if (!conv) return res.status(404).json({ error: 'Conversa não encontrada.' });
    return res.json({
      connected: ctx.bridge.isConnected(),
      conversation: {
        id: conv.id,
        name: conv.name,
        phone: conv.phone,
        unread: conv.unread
      },
      bot: ctx.manager.getBotState(conv.id),
      meta: ctx.manager.getMeta(conv.id),
      messages: conv.messages.slice(-120)
    });
  });

  router.get('/api/apps/:appId/inbox/media/:mediaId', (req, res) => {
    const ctx = authorizeInbox(req, res);
    if (!ctx) return;
    const media = ctx.bridge.getMedia(req.params.mediaId);
    if (!media) return res.status(404).json({ error: 'Mídia não encontrada.' });
    try {
      const stat = fs.statSync(media.filePath);
      if (stat.size > 12 * 1024 * 1024) {
        return res.status(413).json({ error: 'Mídia grande demais para visualização inline (acima de 12 MB).' });
      }
      const dataBase64 = fs.readFileSync(media.filePath).toString('base64');
      return res.json({
        id: media.attachment.id,
        kind: media.attachment.kind,
        mimetype: media.attachment.mimetype,
        originalName: path.basename(media.attachment.originalName || media.attachment.id),
        dataBase64
      });
    } catch {
      return res.status(404).json({ error: 'Arquivo de mídia indisponível.' });
    }
  });

  router.post('/api/apps/:appId/inbox/send', express.json({ limit: '16mb' }), async (req, res) => {
    const ctx = authorizeInbox(req, res);
    if (!ctx) return;
    const body = (req.body ?? {}) as {
      conversationId?: string;
      phone?: string;
      text?: string;
      media?: InboxMediaUpload;
      pauseBot?: boolean;
      actor?: string;
    };
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text && !body.media?.dataBase64) {
      return res.status(400).json({ error: 'Informe o texto ou selecione uma mídia para enviar.' });
    }
    const result = await ctx.bridge.sendMessage({
      conversationId: body.conversationId,
      phone: body.phone,
      text: text || undefined,
      media: body.media
    });
    if (!result.ok) {
      return res.status(502).json({ error: result.error || 'Não foi possível enviar no WhatsApp agora.' });
    }
    const targetConvId = result.conversationId || body.conversationId;
    if (body.pauseBot !== false && targetConvId) {
      ctx.manager.setBotPaused(targetConvId, true, body.actor || 'Pedro', 'Atendimento humano no painel');
    }
    return res.json({ ok: true, conversationId: targetConvId, botPaused: targetConvId ? ctx.manager.isBotPaused(targetConvId) : false });
  });

  router.post('/api/apps/:appId/inbox/conversations/:id/bot', (req, res) => {
    const ctx = authorizeInbox(req, res);
    if (!ctx) return;
    const paused = (req.body as { paused?: boolean } | undefined)?.paused === true;
    const actor = String((req.body as { actor?: string } | undefined)?.actor || 'Pedro');
    const state = ctx.manager.setBotPaused(req.params.id, paused, actor, paused ? 'Pausado no painel' : 'Reativado no painel');
    return res.json({ ok: true, bot: state });
  });

  router.put('/api/apps/:appId/inbox/conversations/:id/meta', (req, res) => {
    const ctx = authorizeInbox(req, res);
    if (!ctx) return;
    const body = (req.body ?? {}) as { tags?: unknown; funnelStage?: string };
    const meta = ctx.manager.setMeta(req.params.id, { tags: body.tags, funnelStage: body.funnelStage });
    return res.json({ ok: true, meta });
  });

  router.get('/api/apps/:appId/inbox/scheduled', (req, res) => {
    const ctx = authorizeInbox(req, res);
    if (!ctx) return;
    const conversationId = typeof req.query.conversationId === 'string' ? req.query.conversationId : undefined;
    return res.json({ scheduled: ctx.manager.listScheduled(conversationId) });
  });

  router.post('/api/apps/:appId/inbox/scheduled', (req, res) => {
    const ctx = authorizeInbox(req, res);
    if (!ctx) return;
    const body = (req.body ?? {}) as { conversationId?: string; phone?: string; text?: string; sendAt?: string; actor?: string };
    try {
      const item = ctx.manager.scheduleMessage({
        conversationId: body.conversationId,
        phone: String(body.phone ?? ''),
        text: String(body.text ?? ''),
        sendAt: String(body.sendAt ?? ''),
        createdBy: String(body.actor || 'Pedro')
      });
      return res.status(201).json({ ok: true, item });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Dados de agendamento inválidos.' });
    }
  });

  router.delete('/api/apps/:appId/inbox/scheduled/:id', (req, res) => {
    const ctx = authorizeInbox(req, res);
    if (!ctx) return;
    const ok = ctx.manager.cancelScheduled(req.params.id);
    if (!ok) return res.status(404).json({ error: 'Agendamento não encontrado ou já enviado.' });
    return res.json({ ok: true });
  });

  // ---------- Rotas internas autenticadas do CRM ----------
  router.get('/api/apps', (_req, res) => {
    const apps = registry.list().map((c) => ({
      id: c.id,
      name: c.name,
      configured: c.isConfigured(),
      triggers: c.triggers,
      autoFlowEnabled: autoFlowEnabled(),
      remindersEnabled: remindersEnabled()
    }));
    res.json({ apps });
  });

  router.get('/api/apps/:appId/client', async (req, res) => {
    const connector = registry.get(req.params.appId);
    if (!connector || !connector.isConfigured()) {
      return res.status(404).json({ error: 'App não configurado.' });
    }
    const phone = typeof req.query.phone === 'string' ? req.query.phone.trim() : '';
    const email = typeof req.query.email === 'string' ? req.query.email.trim() : '';
    if (!phone && !email) {
      return res.status(400).json({ error: 'Informe phone ou email.' });
    }
    try {
      const data = await connector.lookupClient({ phone: phone || undefined, email: email || undefined });
      return res.json(data);
    } catch (err) {
      if (err instanceof AppConnectorError) return res.status(err.status).json({ error: err.message, motivo: err.motivo });
      return res.status(502).json({ error: 'Falha ao consultar o app.' });
    }
  });

  router.post('/api/apps/:appId/pix', async (req, res) => {
    const connector = registry.get(req.params.appId);
    if (!connector || !connector.isConfigured()) {
      return res.status(404).json({ error: 'App não configurado.' });
    }
    const { clientId, type, plan, months, credits, sendWhatsApp, phone } = (req.body ?? {}) as {
      clientId?: string;
      type?: 'plano' | 'creditos';
      plan?: PlanCode;
      months?: number;
      credits?: number;
      sendWhatsApp?: boolean;
      phone?: string;
    };
    if (!clientId || (type !== 'plano' && type !== 'creditos')) {
      return res.status(400).json({ error: 'Informe clientId e type (plano ou creditos).' });
    }
    try {
      const pix = await connector.createPix({ clientId, type, plan, months, credits });
      let whatsappEnviado = false;
      if (sendWhatsApp && phone) {
        whatsappEnviado = await sendToPhone({ phone, text: formatPixMessage(connector.name, pix) });
      }
      return res.json({ pix, whatsappEnviado });
    } catch (err) {
      if (err instanceof AppConnectorError) return res.status(err.status).json({ error: err.message, motivo: err.motivo });
      return res.status(502).json({ error: 'Falha ao gerar cobrança PIX.' });
    }
  });

  router.post('/api/apps/:appId/link', async (req, res) => {
    const connector = registry.get(req.params.appId);
    if (!connector || !connector.isConfigured()) {
      return res.status(404).json({ error: 'App não configurado.' });
    }
    const { clientId, sendWhatsApp, phone } = (req.body ?? {}) as {
      clientId?: string;
      sendWhatsApp?: boolean;
      phone?: string;
    };
    if (!clientId) return res.status(400).json({ error: 'Informe clientId.' });
    try {
      const data = await connector.generateAccessLink(clientId);
      let whatsappEnviado = false;
      if (sendWhatsApp && phone) {
        whatsappEnviado = await sendToPhone({
          phone,
          text: `🔗 Seu link de acesso ao *${connector.name}* está pronto (vale por 7 dias e só uma vez):\n${data.link_acesso}`
        });
      }
      return res.json({ ...data, whatsappEnviado });
    } catch (err) {
      if (err instanceof AppConnectorError) return res.status(err.status).json({ error: err.message, motivo: err.motivo });
      return res.status(502).json({ error: 'Falha ao gerar link.' });
    }
  });

  router.post('/api/apps/:appId/reminders/run', async (req, res) => {
    const actor = currentUser(req);
    if (actor.role !== 'admin') {
      return res.status(403).json({ error: 'Apenas o administrador geral pode executar disparos.' });
    }
    const connector = registry.get(req.params.appId);
    if (!connector || !connector.isConfigured()) {
      return res.status(404).json({ error: 'App não configurado.' });
    }
    try {
      const result = await scheduler.runOnce(connector.id);
      return res.json(result);
    } catch (err) {
      if (err instanceof AppConnectorError) return res.status(err.status).json({ error: err.message, motivo: err.motivo });
      return res.status(502).json({ error: 'Falha ao executar disparos.' });
    }
  });

  return router;
}
