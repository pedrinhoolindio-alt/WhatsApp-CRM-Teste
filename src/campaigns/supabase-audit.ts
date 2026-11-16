import { createHash } from 'node:crypto';

type JsonRecord = Record<string, unknown>;

function getConfig() {
  const baseUrl = (process.env.SUPABASE_URL || '').trim().replace(/\/$/, '');
  const secretKey = (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!baseUrl || !secretKey) throw new Error('Supabase do CRM ainda não configurado. Defina SUPABASE_URL e SUPABASE_SECRET_KEY no servidor.');
  return { baseUrl, secretKey };
}

async function request<T>(table: string, query: Record<string, string>, init: RequestInit = {}): Promise<T> {
  const { baseUrl, secretKey } = getConfig();
  const params = new URLSearchParams(query);
  const headers = new Headers(init.headers);
  headers.set('apikey', secretKey);
  headers.set('Authorization', `Bearer ${secretKey}`);
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const response = await fetch(`${baseUrl}/rest/v1/${table}?${params.toString()}`, {
    ...init,
    headers
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 600);
    throw new Error(`Supabase ${table}: HTTP ${response.status} — ${detail}`);
  }
  const responseBody = await response.text();
  if (!responseBody) return [] as T;
  try {
    return JSON.parse(responseBody) as T;
  } catch {
    throw new Error(`Supabase ${table}: resposta JSON inválida.`);
  }
}

function normalizePhone(value: string): string {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length === 10 || digits.length === 11 ? '55' + digits : digits;
}

export function isSupabaseAuditConfigured(): boolean {
  return Boolean((process.env.SUPABASE_URL || '').trim() &&
    (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim());
}

export async function getRecipientDossier(phoneValue: string) {
  const phone = normalizePhone(phoneValue);
  if (phone.length < 10 || phone.length > 15) throw new Error('Telefone inválido. Informe DDI + DDD + número.');

  const [contacts, recipients, consents, optOuts] = await Promise.all([
    request<JsonRecord[]>('crm_contacts', { phone: `eq.${phone}`, select: '*', limit: '1' }),
    request<JsonRecord[]>('crm_campaign_recipients', { phone: `eq.${phone}`, select: '*', order: 'created_at.desc', limit: '500' }),
    request<JsonRecord[]>('crm_consents', { phone: `eq.${phone}`, select: '*', order: 'created_at.desc', limit: '100' }),
    request<JsonRecord[]>('crm_opt_outs', { phone: `eq.${phone}`, select: '*', order: 'requested_at.desc', limit: '20' })
  ]);

  const recipientIds = recipients.map(row => String(row.id || '')).filter(Boolean);
  const campaignIds = [...new Set(recipients.map(row => String(row.campaign_id || '')).filter(Boolean))];
  const senderIds = [...new Set(recipients.map(row => String(row.sender_id || '')).filter(Boolean))];

  const [events, documents, campaigns, senders] = await Promise.all([
    recipientIds.length
      ? request<JsonRecord[]>('crm_message_events', {
          recipient_id: `in.(${recipientIds.join(',')})`, select: '*', order: 'occurred_at.asc', limit: '5000'
        })
      : Promise.resolve([]),
    recipientIds.length
      ? request<JsonRecord[]>('crm_evidence_documents', {
          recipient_id: `in.(${recipientIds.join(',')})`, select: '*', order: 'generated_at.desc', limit: '1000'
        })
      : Promise.resolve([]),
    campaignIds.length
      ? request<JsonRecord[]>('crm_campaigns', { id: `in.(${campaignIds.join(',')})`, select: 'id,name,status,created_at,started_at,completed_at' })
      : Promise.resolve([]),
    senderIds.length
      ? request<JsonRecord[]>('crm_whatsapp_senders', { id: `in.(${senderIds.join(',')})`, select: 'id,phone,label,provider' })
      : Promise.resolve([])
  ]);

  const campaignById = new Map(campaigns.map(row => [String(row.id), row]));
  const senderById = new Map(senders.map(row => [String(row.id), row]));
  const eventsByRecipient = new Map<string, JsonRecord[]>();
  for (const event of events) {
    const id = String(event.recipient_id || '');
    const list = eventsByRecipient.get(id) || [];
    list.push(event);
    eventsByRecipient.set(id, list);
  }
  const documentsByRecipient = new Map<string, JsonRecord[]>();
  for (const document of documents) {
    const id = String(document.recipient_id || '');
    const list = documentsByRecipient.get(id) || [];
    list.push(document);
    documentsByRecipient.set(id, list);
  }

  return {
    generatedAt: new Date().toISOString(),
    phone,
    contact: contacts[0] || null,
    consents,
    optOuts,
    records: recipients.map(recipient => ({
      ...recipient,
      campaign: campaignById.get(String(recipient.campaign_id)) || null,
      sender: senderById.get(String(recipient.sender_id)) || null,
      events: eventsByRecipient.get(String(recipient.id)) || [],
      documents: documentsByRecipient.get(String(recipient.id)) || []
    }))
  };
}

export async function appendAuditEvent(input: {
  actorId?: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  requestId?: string | null;
  before?: JsonRecord | null;
  after?: JsonRecord | null;
}) {
  const payload = {
    actor_id: input.actorId || null,
    action: input.action.slice(0, 120),
    target_type: input.targetType.slice(0, 80),
    target_id: input.targetId || null,
    request_id: input.requestId || null,
    before_json: input.before || null,
    after_json: input.after || null
  };
  const eventSha256 = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  await request<unknown>('crm_audit_events', { select: 'id' }, {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ ...payload, event_sha256: eventSha256 })
  });
}

export async function appendMessageEvent(input: {
  campaignId?: string | null;
  recipientId?: string | null;
  senderId?: string | null;
  phone: string;
  whatsappMessageId?: string | null;
  eventType: string;
  occurredAt?: string;
  source?: string;
  providerStatus?: string | null;
  payload?: JsonRecord;
  recordedBy?: string | null;
}) {
  const phone = normalizePhone(input.phone);
  const eventPayload = input.payload || {};
  const payloadSha256 = createHash('sha256').update(JSON.stringify(eventPayload)).digest('hex');
  await request<unknown>('crm_message_events', { select: 'id' }, {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      campaign_id: input.campaignId || null,
      recipient_id: input.recipientId || null,
      sender_id: input.senderId || null,
      phone,
      whatsapp_message_id: input.whatsappMessageId || null,
      event_type: input.eventType,
      occurred_at: input.occurredAt || new Date().toISOString(),
      source: input.source || 'crm',
      provider_status: input.providerStatus || null,
      event_payload: eventPayload,
      payload_sha256: payloadSha256,
      recorded_by: input.recordedBy || null
    })
  });
}
