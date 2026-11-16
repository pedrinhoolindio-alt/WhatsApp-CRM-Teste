import { Firestore, FieldValue, type DocumentReference, type DocumentData } from '@google-cloud/firestore';
import { createHash, randomUUID } from 'node:crypto';

type RecipientInput = {
  phone: string;
  name?: string;
  variables?: Record<string, string | number | boolean | null>;
  consent: boolean;
  consentAt: string;
  consentSource?: string;
};
type CampaignStatus = 'queued' | 'active' | 'paused' | 'completed' | 'cancelled';
type DeliveryStatus = 'pending' | 'processing' | 'sent' | 'delivered' | 'read' | 'failed' | 'unknown' | 'cancelled_optout';

const projectId = process.env.FIRESTORE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT;
const db = projectId ? new Firestore({ projectId }) : null;
const campaigns = () => db!.collection('crmCampaigns');
const recipients = () => db!.collection('crmCampaignRecipients');
const optOuts = () => db!.collection('crmCampaignOptOuts');
const conversions = () => db!.collection('crmCampaignConversions');
const messageIndex = () => db!.collection('crmCampaignMessageIndex');
const pendingStatuses = () => db!.collection('crmCampaignPendingStatuses');
const workerLock = () => db!.collection('crmCampaignSystem').doc('dispatchWorker');

const DAILY_LIMIT = Math.max(1, Number(process.env.CAMPAIGN_DAILY_LIMIT || 25));
const SEND_INTERVAL_MS = Math.min(4 * 60_000, Math.max(60_000, Number(process.env.CAMPAIGN_SEND_INTERVAL_MS || 90_000)));
const MAX_CONSECUTIVE_ERRORS = 3;
const PROCESSING_STALE_MS = 5 * 60_000;
let workerBusy = false;
let workerTimer: NodeJS.Timeout | null = null;
let lastRecoveryAt = 0;

function requireDb(): Firestore {
  if (!db) throw new Error('Campanhas indisponíveis: configure FIRESTORE_PROJECT_ID e as permissões do Firestore.');
  return db;
}
function normalizePhone(value: string): string {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length === 10 || digits.length === 11 ? '55' + digits : digits;
}
function validPhone(phone: string): boolean {
  return phone.length >= 10 && phone.length <= 15;
}
function phoneDocId(phone: string): string {
  return createHash('sha256').update(phone).digest('hex');
}
function isOptOut(text: string): boolean {
  const normalized = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLocaleUpperCase('pt-BR');
  return /^(SAIR|PARAR|STOP|CANCELAR|REMOVER)(?:\b|[.! ,\s])/.test(normalized)
    || /^(NAO QUERO|NAO ME ENVIE|NAO QUERO RECEBER)(?:\b|[.! ,\s])/.test(normalized);
}
function fortalezaWindowOpen(now = new Date()): boolean {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Fortaleza', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const day = values.weekday;
  const minutes = Number(values.hour) * 60 + Number(values.minute);
  return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(day) && minutes >= 510 && minutes < 1110;
}
function renderTemplate(template: string, recipient: RecipientInput): string {
  const variables = Object.fromEntries(
    Object.entries(recipient.variables || {}).map(([key, value]) => [key, value === null || value === undefined ? '' : String(value)])
  );
  const values: Record<string, string> = {
    nome: recipient.name || '',
    telefone: recipient.phone,
    ...variables
  };
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, key: string) => {
    const value = values[key];
    return value === undefined || value === null ? '' : String(value);
  }).trim();
}
function campaignRecipientId(campaignId: string, phone: string): string {
  return createHash('sha256').update(campaignId + ':' + phone).digest('hex');
}
function currentDayKey(): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Fortaleza', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return parts.replaceAll('-', '');
}

export class CampaignEngine {
  private activeDispatchPhones = new Set<string>();

  isAvailable(): boolean { return Boolean(db); }

  async createCampaign(input: { name: string; message: string; recipients: RecipientInput[]; cost?: number }) {
    requireDb();
    const name = String(input.name || '').trim().slice(0, 120);
    const message = String(input.message || '').trim();
    if (!name || !message) throw new Error('Informe o nome da campanha e a mensagem.');
    if (message.length > 4000) throw new Error('A mensagem ultrapassa 4.000 caracteres.');
    const campaignCost = Number(input.cost || 0);
    if (!Number.isFinite(campaignCost) || campaignCost < 0) throw new Error('Informe um custo de campanha válido.');
    if (!Array.isArray(input.recipients) || input.recipients.length === 0) throw new Error('Adicione pelo menos um destinatário.');
    if (input.recipients.length > 5000) throw new Error('Cada campanha aceita no máximo 5.000 destinatários por lote.');

    const id = randomUUID();
    const now = new Date().toISOString();
    let accepted = 0;
    let skippedNoConsent = 0;
    let skippedInvalid = 0;
    let skippedOptOut = 0;
    const seenPhones = new Set<string>();
    const candidates: Array<{ raw: RecipientInput; phone: string }> = [];

    for (const raw of input.recipients) {
      const phone = normalizePhone(raw.phone);
      if (raw.consent !== true || !raw.consentAt || !Number.isFinite(Date.parse(raw.consentAt))) { skippedNoConsent++; continue; }
      if (!validPhone(phone)) { skippedInvalid++; continue; }
      if (seenPhones.has(phone)) continue;
      seenPhones.add(phone);
      candidates.push({ raw, phone });
    }

    const batchLimit = 400;
    let batch = db!.batch();
    let batchCount = 1;
    batch.set(campaigns().doc(id), {
      id, name, message, status: 'queued' satisfies CampaignStatus,
      createdAt: now, updatedAt: now, totalRecipients: 0,
      sentCount: 0, errorCount: 0, responseCount: 0, conversionCount: 0, revenue: 0, campaignCost,
      consecutiveErrors: 0
    });

    for (let offset = 0; offset < candidates.length; offset += batchLimit) {
      const chunk = candidates.slice(offset, offset + batchLimit);
      const optOutSnapshots = await db!.getAll(...chunk.map(item => optOuts().doc(phoneDocId(item.phone))));
      for (let index = 0; index < chunk.length; index++) {
        const { raw, phone } = chunk[index];
        if (optOutSnapshots[index]?.exists) { skippedOptOut++; continue; }
        const recipientId = campaignRecipientId(id, phone);
        batch.set(recipients().doc(recipientId), {
          id: recipientId, campaignId: id, phone, name: String(raw.name || '').slice(0, 120),
          variables: raw.variables && typeof raw.variables === 'object' ? raw.variables : {},
          consent: true, consentAt: raw.consentAt, consentSource: String(raw.consentSource || 'crm').slice(0, 80),
          status: 'pending' satisfies DeliveryStatus, attempts: 0,
          createdAt: now, scheduledFor: now
        });
        accepted++;
        batchCount++;
        if (batchCount >= batchLimit) {
          await batch.commit();
          batch = db!.batch();
          batchCount = 0;
        }
      }
    }
    if (batchCount) await batch.commit();
    await campaigns().doc(id).update({
      totalRecipients: accepted,
      status: accepted ? 'active' : 'completed',
      skippedNoConsent, skippedInvalid, skippedOptOut,
      updatedAt: new Date().toISOString()
    });
    return { id, name, status: accepted ? 'active' : 'completed', accepted, skippedNoConsent, skippedInvalid, skippedOptOut };
  }

  async setCampaignStatus(id: string, status: 'paused' | 'active' | 'cancelled') {
    requireDb();
    const ref = campaigns().doc(id);
    const snap = await ref.get();
    if (!snap.exists) throw new Error('Campanha não encontrada.');
    if (['completed', 'cancelled'].includes(String(snap.data()?.status))) throw new Error('A campanha já foi concluída ou cancelada.');
    await ref.update({ status, pauseReason: null, updatedAt: new Date().toISOString() });
    if (status === 'cancelled') {
      const pending = await recipients().where('campaignId', '==', id).limit(5000).get();
      const batch = db!.batch();
      let updates = 0;
      for (const doc of pending.docs) if (doc.data().status === 'pending') { batch.update(doc.ref, { status: 'cancelled', updatedAt: new Date().toISOString() }); updates++; }
      if (updates) await batch.commit();
    }
    return { id, status };
  }

  async addConversion(campaignId: string, input: { phone: string; amount: number; product?: string; outcome?: string; notes?: string }) {
    requireDb();
    const phone = normalizePhone(input.phone);
    const amount = Number(input.amount);
    if (!validPhone(phone) || !Number.isFinite(amount) || amount < 0) throw new Error('Informe telefone válido e valor de conversão não negativo.');
    const match = await recipients().where('campaignId', '==', campaignId).limit(5000).get();
    if (!match.docs.some(doc => doc.data().phone === phone)) throw new Error('Este contato não pertence à campanha informada.');
    const id = randomUUID();
    const record = {
      id, campaignId, phone, amount,
      product: String(input.product || '').slice(0, 160),
      outcome: String(input.outcome || 'converted').slice(0, 40),
      notes: String(input.notes || '').slice(0, 1000),
      createdAt: new Date().toISOString()
    };
    await conversions().doc(id).create(record);
    await campaigns().doc(campaignId).update({
      conversionCount: (await conversions().where('campaignId', '==', campaignId).get()).size,
      revenue: (await conversions().where('campaignId', '==', campaignId).get()).docs.reduce((sum, doc) => sum + Number(doc.data().amount || 0), 0),
      updatedAt: new Date().toISOString()
    });
    return record;
  }

  async report(campaignId: string) {
    requireDb();
    const campaignSnap = await campaigns().doc(campaignId).get();
    if (!campaignSnap.exists) throw new Error('Campanha não encontrada.');
    const [recipientSnap, conversionSnap] = await Promise.all([
      recipients().where('campaignId', '==', campaignId).get(),
      conversions().where('campaignId', '==', campaignId).get()
    ]);
    const rows = recipientSnap.docs.map(doc => doc.data());
    const count = (status: string) => rows.filter(row => row.status === status).length;
    const sent = rows.filter(row => ['sent', 'delivered', 'read'].includes(row.status)).length;
    const delivered = rows.filter(row => ['delivered', 'read'].includes(row.status)).length;
    const read = count('read');
    const responded = rows.filter(row => Boolean(row.respondedAt)).length;
    const revenue = conversionSnap.docs.reduce((sum, doc) => sum + Number(doc.data().amount || 0), 0);
    return {
      campaign: campaignSnap.data(),
      kpis: {
        total: rows.length, pending: count('pending'), processing: count('processing'),
        sent, delivered, read, failed: count('failed'),
        unknown: count('unknown'), responded, optedOut: rows.filter(row => row.status === 'cancelled_optout').length,
        deliveryRate: sent ? delivered / sent : 0,
        readRate: delivered ? read / delivered : 0,
        responseRate: delivered ? responded / delivered : 0,
        conversions: conversionSnap.size, revenue,
        averageTicket: conversionSnap.size ? revenue / conversionSnap.size : 0,
        campaignCost: Number(campaignSnap.data()?.campaignCost || 0),
        costPerConversion: conversionSnap.size ? Number(campaignSnap.data()?.campaignCost || 0) / conversionSnap.size : null,
        roi: Number(campaignSnap.data()?.campaignCost || 0) > 0 ? (revenue - Number(campaignSnap.data()?.campaignCost || 0)) / Number(campaignSnap.data()?.campaignCost || 0) : null
      },
      recipients: rows.map(row => ({
        phone: row.phone, name: row.name, status: row.status,
        sentAt: row.sentAt || null, deliveredAt: row.deliveredAt || null,
        readAt: row.readAt || null, respondedAt: row.respondedAt || null,
        replyText: row.replyText || null, error: row.error || null
      })),
      conversions: conversionSnap.docs.map(doc => doc.data())
    };
  }

  async recordInbound(phoneValue: string, text: string) {
    if (!db) return;
    const phone = normalizePhone(phoneValue);
    if (!validPhone(phone)) return;
    const now = new Date().toISOString();
    if (isOptOut(text)) {
      await optOuts().doc(phoneDocId(phone)).set({ phone, createdAt: now, source: 'whatsapp_inbound', keyword: text.slice(0, 40) }, { merge: true });
      const pending = await recipients().where('phone', '==', phone).limit(5000).get();
      const batch = db.batch();
      let updates = 0;
      for (const doc of pending.docs) if (['pending', 'processing'].includes(String(doc.data().status))) { batch.update(doc.ref, { status: 'cancelled_optout', updatedAt: now, error: 'Contato solicitou descadastramento.' }); updates++; }
      if (updates) await batch.commit();
      return;
    }
    const recent = await recipients().where('phone', '==', phone).limit(100).get();
    const candidates = recent.docs.map(doc => ({ ref: doc.ref, data: doc.data() }))
      .filter(item => ['sent', 'delivered', 'read'].includes(item.data.status) && !item.data.respondedAt && item.data.sentAt && Date.now() - Date.parse(item.data.sentAt) <= 30 * 86400_000)
      .sort((a, b) => Date.parse(b.data.sentAt) - Date.parse(a.data.sentAt));
    const latest = candidates[0];
    if (!latest) return;
    await latest.ref.update({ respondedAt: now, replyText: String(text || '').slice(0, 1000), updatedAt: now });
    await campaigns().doc(latest.data.campaignId).update({ responseCount: FieldValue.increment(1), updatedAt: now });
  }

  async updateDeliveryStatus(messageId: string, status: 'sent' | 'delivered' | 'read' | 'failed' | 'unknown', phoneValue?: string) {
    if (!db || !messageId) return;
    const messageKey = phoneDocId(messageId);
    const index = await messageIndex().doc(messageKey).get();
    if (!index.exists) {
      const activePhone = phoneValue ? normalizePhone(phoneValue) : '';
      if (!activePhone || !this.activeDispatchPhones.has(activePhone)) return;
      const pendingRef = pendingStatuses().doc(messageKey);
      await pendingRef.set({ messageId, status, updatedAt: new Date().toISOString() }, { merge: true });
      const indexAfterWrite = await messageIndex().doc(messageKey).get();
      if (!indexAfterWrite.exists) return;
      await this.updateDeliveryStatus(messageId, status);
      await pendingRef.delete().catch(() => undefined);
      return;
    }
    const data = index.data()!;
    const recipientRef = recipients().doc(data.recipientId);
    const currentSnap = await recipientRef.get();
    if (!currentSnap.exists) return;
    const currentStatus = String(currentSnap.data()?.status || 'pending');
    const rank: Record<string, number> = { pending: 0, processing: 1, sent: 2, delivered: 3, read: 4, failed: 2, unknown: 2 };
    if ((rank[status] ?? 0) < (rank[currentStatus] ?? 0)) return;
    const now = new Date().toISOString();
    const update: Record<string, unknown> = { status, updatedAt: now };
    if (status === 'delivered') update.deliveredAt = now;
    if (status === 'read') { update.readAt = now; update.deliveredAt = currentSnap.data()?.deliveredAt || now; }
    await recipientRef.update(update);
  }

  private async recoverStaleProcessing() {
    const staleBefore = Date.now() - PROCESSING_STALE_MS;
    const stale = await recipients().where('status', '==', 'processing').limit(100).get();
    const docs = stale.docs.filter(doc => {
      const startedAt = Date.parse(doc.data().processingStartedAt || '');
      return !Number.isFinite(startedAt) || startedAt < staleBefore;
    });
    for (let i = 0; i < docs.length; i += 400) {
      const batch = db!.batch();
      for (const doc of docs.slice(i, i + 400)) {
        batch.update(doc.ref, {
          status: 'unknown',
          error: 'Processamento interrompido antes da confirmação. Revisão manual necessária para evitar envio duplicado.',
          updatedAt: new Date().toISOString()
        });
      }
      await batch.commit();
    }
  }

  private async acquireAndClaim() {
    const firestore = requireDb();
    const lockRef = workerLock();
    const now = Date.now();
    const owner = randomUUID();
    return firestore.runTransaction(async tx => {
      const lockSnap = await tx.get(lockRef);
      const lock = lockSnap.data();
      if (lock?.owner && Number(lock.leaseUntil || 0) > now) return null;
      const pendingQuery = recipients().where('status', '==', 'pending').limit(100);
      const pendingSnap = await tx.get(pendingQuery);
      const docs = pendingSnap.docs.sort((a, b) => String(a.data().createdAt).localeCompare(String(b.data().createdAt)));
      const optedOutRefs: DocumentReference[] = [];
      let chosen: { ref: DocumentReference; id: string; data: DocumentData; campaign: DocumentData } | null = null;
      for (const candidate of docs) {
        const data = candidate.data();
        if (Date.parse(data.scheduledFor || data.createdAt) > now) continue;
        const [campaignSnap, optOutSnap] = await Promise.all([
          tx.get(campaigns().doc(data.campaignId)),
          tx.get(optOuts().doc(phoneDocId(data.phone)))
        ]);
        if (!campaignSnap.exists || campaignSnap.data()?.status !== 'active') continue;
        if (optOutSnap.exists || data.consent !== true || !data.consentAt) {
          optedOutRefs.push(candidate.ref);
          continue;
        }
        chosen = { ref: candidate.ref, id: candidate.id, data, campaign: campaignSnap.data()! };
        break;
      }
      if (!chosen) {
        for (const ref of optedOutRefs) tx.update(ref, { status: 'cancelled_optout', updatedAt: new Date().toISOString() });
        return null;
      }
      const dayRef = firestore.collection('crmCampaignDailyCounters').doc(currentDayKey());
      const daySnap = await tx.get(dayRef);
      for (const ref of optedOutRefs) tx.update(ref, { status: 'cancelled_optout', updatedAt: new Date().toISOString() });
      const count = Number(daySnap.data()?.attemptCount || 0);
      if (count >= DAILY_LIMIT) {
        tx.update(campaigns().doc(chosen.data.campaignId), { status: 'paused', pauseReason: 'daily_limit_reached', updatedAt: new Date().toISOString() });
        return null;
      }
      tx.set(dayRef, { attemptCount: FieldValue.increment(1), updatedAt: new Date().toISOString() }, { merge: true });
      tx.set(lockRef, { owner, leaseUntil: now + 10 * 60_000, updatedAt: new Date().toISOString() }, { merge: true });
      tx.update(chosen.ref, { status: 'processing', processingStartedAt: new Date().toISOString(), attempts: Number(chosen.data.attempts || 0) + 1 });
      return { owner, recipientId: chosen.id, data: chosen.data, campaign: chosen.campaign };
    });
  }

  private async releaseLease(owner: string) {
    const ref = workerLock();
    await db!.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (snap.data()?.owner === owner) tx.set(ref, { owner: null, leaseUntil: 0, updatedAt: new Date().toISOString() }, { merge: true });
    });
  }

  async processOne(isConnected: () => boolean, sendText: (phone: string, text: string) => Promise<{ messageId: string; jid: string }>) {
    if (!db || workerBusy || !isConnected() || !fortalezaWindowOpen()) return;
    workerBusy = true;
    let leaseOwner = '';
    if (Date.now() - lastRecoveryAt >= 60_000) {
      await this.recoverStaleProcessing();
      lastRecoveryAt = Date.now();
    }
    try {
      const claimed = await this.acquireAndClaim();
      if (!claimed) return;
      leaseOwner = claimed.owner;
      const phone = claimed.data.phone as string;
      const message = renderTemplate(String(claimed.campaign.message || ''), {
        phone, name: String(claimed.data.name || ''), variables: claimed.data.variables || {}, consent: true,
        consentAt: String(claimed.data.consentAt || ''), consentSource: String(claimed.data.consentSource || '')
      });
      if (!message) {
        await recipients().doc(claimed.recipientId).update({ status: 'failed', error: 'Mensagem ficou vazia após substituir variáveis.', updatedAt: new Date().toISOString() });
        return;
      }
      const [freshCampaign, freshOptOut] = await Promise.all([
        campaigns().doc(claimed.data.campaignId).get(),
        optOuts().doc(phoneDocId(phone)).get()
      ]);
      if (!freshCampaign.exists || freshCampaign.data()?.status !== 'active') {
        const nextStatus = freshCampaign.data()?.status === 'cancelled' ? 'cancelled' : 'pending';
        await recipients().doc(claimed.recipientId).update({ status: nextStatus, updatedAt: new Date().toISOString() });
        return;
      }
      if (freshOptOut.exists) {
        await recipients().doc(claimed.recipientId).update({ status: 'cancelled_optout', updatedAt: new Date().toISOString() });
        return;
      }
      this.activeDispatchPhones.add(phone);
      try {
        // Última verificação antes de chamar o WhatsApp: respeita opt-out recebido durante a preparação.
        const optOutBeforeSend = await optOuts().doc(phoneDocId(phone)).get();
        if (optOutBeforeSend.exists) {
          await recipients().doc(claimed.recipientId).update({ status: 'cancelled_optout', error: 'Contato solicitou descadastramento.', updatedAt: new Date().toISOString() });
          return;
        }
        const result = await sendText(phone, message);
        const now = new Date().toISOString();
        await recipients().doc(claimed.recipientId).update({
          status: 'sent', sentAt: now, whatsappMessageId: result.messageId,
          jid: result.jid, updatedAt: now, error: null
        });
        await messageIndex().doc(phoneDocId(result.messageId)).set({
          messageId: result.messageId, recipientId: claimed.recipientId,
          campaignId: claimed.data.campaignId, phone
        });
        const pendingStatusRef = pendingStatuses().doc(phoneDocId(result.messageId));
        const pendingStatusSnap = await pendingStatusRef.get();
        if (pendingStatusSnap.exists) {
          const pendingStatus = String(pendingStatusSnap.data()?.status || 'sent') as 'sent' | 'delivered' | 'read' | 'failed' | 'unknown';
          await this.updateDeliveryStatus(result.messageId, pendingStatus);
          await pendingStatusRef.delete().catch(() => undefined);
        }
        await campaigns().doc(claimed.data.campaignId).update({ consecutiveErrors: 0, updatedAt: now });
        const remaining = await recipients().where('campaignId', '==', claimed.data.campaignId).limit(5000).get();
        if (!remaining.docs.some(doc => ['pending', 'processing'].includes(String(doc.data().status)))) {
          await campaigns().doc(claimed.data.campaignId).update({ status: 'completed', completedAt: now, updatedAt: now });
        }
        await new Promise(resolve => setTimeout(resolve, SEND_INTERVAL_MS));
      } catch (error) {
        const now = new Date().toISOString();
        const reason = error instanceof Error ? error.message : String(error);
        await recipients().doc(claimed.recipientId).update({ status: 'unknown', error: reason.slice(0, 500), updatedAt: now });
        const campaignRef = campaigns().doc(claimed.data.campaignId);
        const snap = await campaignRef.get();
        const consecutiveErrors = Number(snap.data()?.consecutiveErrors || 0) + 1;
        await campaignRef.update({
          consecutiveErrors,
          ...(consecutiveErrors >= MAX_CONSECUTIVE_ERRORS ? { status: 'paused', pauseReason: 'repeated_send_errors' } : {}),
          updatedAt: now
        });
      } finally {
        this.activeDispatchPhones.delete(phone);
      }
    } catch (error) {
      console.error('[Campaigns] Falha no worker:', error instanceof Error ? error.message : error);
    } finally {
      if (leaseOwner) await this.releaseLease(leaseOwner).catch(error => console.error('[Campaigns] Falha ao liberar lock:', error));
      workerBusy = false;
    }
  }

  startWorker(isConnected: () => boolean, sendText: (phone: string, text: string) => Promise<{ messageId: string; jid: string }>) {
    if (!db || workerTimer) return;
    workerTimer = setInterval(() => { void this.processOne(isConnected, sendText); }, 10_000);
    workerTimer.unref();
    console.log('[Campaigns] Worker iniciado com persistência Firestore.');
  }
}

export const campaignEngine = new CampaignEngine();
