// Rotas HTTP da camada Multi-App do CRM:
// - /api/apps/webhook/:appId (servidor ↔ servidor, autenticado via X-Quasar-Crm-Key, recebe pagamento aprovado e avisa no WhatsApp)
// - /api/apps, /api/apps/:appId/client, /api/apps/:appId/pix, /api/apps/:appId/link, /api/apps/:appId/reminders/run (autenticadas no CRM)
import express from 'express';
import { currentUser, originKey } from '../auth.js';
import type { AuditLog } from '../ops/audit-log.js';
import { auditDenied } from '../crm/audited.js';
import type { AppRegistry } from './registry.js';
import { formatPixMessage } from './flow-engine.js';
import { formatPaymentApprovedMessage, type AppReminderScheduler } from './reminder-scheduler.js';
import { AppConnectorError, type AppPaymentWebhookPayload, type PlanCode } from './types.js';

export type AppRoutesDeps = {
  registry: AppRegistry;
  scheduler: AppReminderScheduler;
  autoFlowEnabled: () => boolean;
  remindersEnabled: () => boolean;
  sendToPhone: (input: { phone: string; text: string }) => Promise<boolean>;
  audit?: AuditLog;
  now?: () => number;
};

const WEBHOOK_FAILURE_WINDOW_MS = 15 * 60 * 1000;
const WEBHOOK_MAX_LOCK_MS = 15 * 60 * 1000;
const WEBHOOK_FREE_FAILURES = 5;
const MAX_TRACKED_WEBHOOK_ORIGINS = 10_000;

type WebhookOriginCounter = { failures: number; lastFailure: number; lockedUntil: number };

export function appRoutes({ registry, scheduler, autoFlowEnabled, remindersEnabled, sendToPhone, audit, now = () => Date.now() }: AppRoutesDeps) {
  const router = express.Router();
  const webhookFailuresByOrigin = new Map<string, WebhookOriginCounter>();

  function webhookRetryAfterSeconds(key: string, at: number): number {
    const counter = webhookFailuresByOrigin.get(key);
    if (!counter || counter.lockedUntil <= at) return 0;
    return Math.ceil((counter.lockedUntil - at) / 1000);
  }

  function registerWebhookFailure(key: string, at: number): void {
    const prev = webhookFailuresByOrigin.get(key);
    const expired = prev ? (at - prev.lastFailure > WEBHOOK_FAILURE_WINDOW_MS && prev.lockedUntil <= at) : true;
    const counter: WebhookOriginCounter = prev && !expired ? prev : { failures: 0, lastFailure: 0, lockedUntil: 0 };
    counter.failures += 1;
    counter.lastFailure = at;
    if (counter.failures >= WEBHOOK_FREE_FAILURES) {
      counter.lockedUntil = at + Math.min(WEBHOOK_MAX_LOCK_MS, 30_000 * 2 ** Math.min(10, counter.failures - WEBHOOK_FREE_FAILURES));
    }
    webhookFailuresByOrigin.delete(key);
    webhookFailuresByOrigin.set(key, counter);
    if (webhookFailuresByOrigin.size > MAX_TRACKED_WEBHOOK_ORIGINS) {
      for (const [oldKey, oldCounter] of webhookFailuresByOrigin) {
        if (webhookFailuresByOrigin.size <= MAX_TRACKED_WEBHOOK_ORIGINS) break;
        if (oldKey !== key && oldCounter.lockedUntil <= at) webhookFailuresByOrigin.delete(oldKey);
      }
      for (const oldKey of webhookFailuresByOrigin.keys()) {
        if (webhookFailuresByOrigin.size <= MAX_TRACKED_WEBHOOK_ORIGINS) break;
        if (oldKey !== key) webhookFailuresByOrigin.delete(oldKey);
      }
    }
  }

  function requireAdmin(req: express.Request, res: express.Response, route: string): boolean {
    const actor = currentUser(req);
    if (actor && actor.role === 'admin') return true;
    if (actor) {
      const targetId = typeof req.params.appId === 'string' && req.params.appId ? req.params.appId : 'apps';
      auditDenied(audit, actor, route, { type: 'settings', id: targetId });
    }
    res.status(403).json({ error: 'Apenas o administrador geral pode acessar integrações de apps.' });
    return false;
  }

  // Webhook servidor ↔ servidor (isento de cookie de login, validado por chave secreta em tempo constante + rate limit por origem)
  router.post('/api/apps/webhook/:appId', async (req, res) => {
    const at = now();
    const key = originKey(req.ip || req.socket?.remoteAddress);
    const wait = webhookRetryAfterSeconds(key, at);
    if (wait > 0) {
      res.setHeader('Retry-After', String(wait));
      return res.status(429).json({ error: `Muitas tentativas inválidas. Tente novamente em ${wait} segundos.` });
    }

    const connector = registry.get(req.params.appId);
    if (!connector || !connector.isConfigured()) {
      return res.status(404).json({ error: 'App não configurado.' });
    }
    const receivedKey = String(req.headers['x-quasar-crm-key'] ?? '');
    if (!connector.verifyWebhookKey(receivedKey)) {
      registerWebhookFailure(key, at);
      return res.status(401).json({ error: 'Chave de integração inválida.' });
    }
    webhookFailuresByOrigin.delete(key);

    const body = (req.body ?? {}) as Partial<AppPaymentWebhookPayload>;
    if (body.evento !== 'pagamento_aprovado' || !body.pagamento_id || !body.tipo) {
      return res.status(400).json({ error: 'Payload de webhook inválido.' });
    }
    const dedupeKey = `webhook:${connector.id}:${body.pagamento_id}`;
    if (scheduler.hasSent(dedupeKey)) {
      return res.json({ ok: true, repetido: true });
    }
    let enviado = false;
    if (body.fone) {
      const text = formatPaymentApprovedMessage(connector.name, body as AppPaymentWebhookPayload);
      enviado = await sendToPhone({ phone: body.fone, text });
    }
    if (enviado || !body.fone) {
      scheduler.markSent(dedupeKey);
    }
    return res.json({ ok: true, whatsapp_enviado: enviado });
  });

  router.get('/api/apps', (req, res) => {
    if (!requireAdmin(req, res, 'GET /api/apps')) return;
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
    if (!requireAdmin(req, res, 'GET /api/apps/:appId/client')) return;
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
    if (!requireAdmin(req, res, 'POST /api/apps/:appId/pix')) return;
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
    if (!requireAdmin(req, res, 'POST /api/apps/:appId/link')) return;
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
    if (!requireAdmin(req, res, 'POST /api/apps/:appId/reminders/run')) return;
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
