// Rotas HTTP da camada Multi-App do CRM:
// - /api/apps/webhook/:appId (servidor ↔ servidor, autenticado via X-Quasar-Crm-Key, recebe pagamento aprovado e avisa no WhatsApp)
// - /api/apps, /api/apps/:appId/client, /api/apps/:appId/pix, /api/apps/:appId/link, /api/apps/:appId/reminders/run (autenticadas no CRM)
import express from 'express';
import { currentUser } from '../auth.js';
import type { AppRegistry } from './registry.js';
import { formatPixMessage } from './flow-engine.js';
import { formatOwnerAlertMessage, formatPaymentApprovedMessage, type AppReminderScheduler } from './reminder-scheduler.js';
import { AppConnectorError, type AppOwnerAlertPayload, type AppPaymentWebhookPayload, type AppWebhookPayload, type PlanCode } from './types.js';

export type AppRoutesDeps = {
  registry: AppRegistry;
  scheduler: AppReminderScheduler;
  autoFlowEnabled: () => boolean;
  remindersEnabled: () => boolean;
  ownerPhone?: () => string;
  sendToPhone: (input: { phone: string; text: string }) => Promise<boolean>;
};

export function appRoutes({ registry, scheduler, autoFlowEnabled, remindersEnabled, ownerPhone = () => '', sendToPhone }: AppRoutesDeps) {
  const router = express.Router();

  // Webhook servidor ↔ servidor (isento de cookie de login, validado por chave secreta em tempo constante)
  // Suporta `pagamento_aprovado` (avisa o cliente) e `aviso_dono` (avisa SOMENTE o Pedro, nunca o cliente).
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
      return res.json({ ok: true, whatsapp_enviado: enviado });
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
