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


export type CampaignDraftInput = {
  name: string;
  message: string;
  consentColumn: string;
  nameColumn?: string;
  phoneColumn: string;
  createdBy: string;
  schedule?: string | null;
  intervalSeconds?: number;
  dailyLimit?: number;
  attachmentNames?: string[];
  recipients: Array<{ phone: string; name?: string; variables?: Record<string, unknown>; consent: boolean }>;
};

export async function createSupabaseCampaignDraft(input: CampaignDraftInput) {
  const name = String(input.name || '').trim().slice(0, 160);
  const message = String(input.message || '').trim();
  if (!name || !message) throw new Error('Informe o nome e a mensagem da campanha.');
  if (!Array.isArray(input.recipients) || !input.recipients.length) throw new Error('A campanha precisa ter destinatários válidos.');
  if (input.recipients.length > 5000) throw new Error('O limite é de 5.000 destinatários por campanha.');
  const seen = new Set<string>();
  const clean = input.recipients.flatMap(row => {
    const phone = normalizePhone(row.phone);
    if (!row.consent || phone.length < 10 || phone.length > 15 || seen.has(phone)) return [];
    seen.add(phone);
    return [{ phone, name: String(row.name || '').trim().slice(0, 160), variables: row.variables || {} }];
  });
  if (!clean.length) throw new Error('Nenhum destinatário passou pela validação de telefone e consentimento.');
  const now = new Date().toISOString();
  const campaignRows = await request<JsonRecord[]>('crm_campaigns', { select: 'id,name,status,created_at,total_recipients' }, {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      name,
      message_template: message,
      status: 'draft',
      created_by: input.createdBy,
      total_recipients: clean.length,
      metadata: {
        schedule: input.schedule || null,
        interval_seconds: Math.max(60, Number(input.intervalSeconds) || 90),
        daily_limit: Math.max(1, Number(input.dailyLimit) || 25),
        import_mapping: { name: input.nameColumn || null, phone: input.phoneColumn, consent: input.consentColumn },
        imported_count: input.recipients.length,
        unique_valid_count: clean.length,
        attachment_names: (input.attachmentNames || []).slice(0, 20)
      }
    })
  });
  const campaign = campaignRows[0];
  if (!campaign?.id) throw new Error('O Supabase não retornou o identificador da campanha.');
  try {
    const contactByPhone = new Map<string, string>();
    for (let offset = 0; offset < clean.length; offset += 500) {
      const phoneBatch = clean.slice(offset, offset + 500);
      const phoneFilter = `in.(${phoneBatch.map(row => row.phone).join(',')})`;
      const existing = await request<JsonRecord[]>('crm_contacts', { phone: phoneFilter, select: 'id,phone' });
      for (const row of existing) contactByPhone.set(String(row.phone), String(row.id));
      const missing = phoneBatch.filter(row => !contactByPhone.has(row.phone));
      if (missing.length) {
        await request<unknown>('crm_contacts', { select: 'id' }, {
          method: 'POST',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify(missing.map(row => ({
            phone: row.phone,
            display_name: row.name || null,
            crm_name: row.name || null,
            source: 'campaign_import'
          })))
        });
        const inserted = await request<JsonRecord[]>('crm_contacts', { phone: phoneFilter, select: 'id,phone' });
        for (const row of inserted) contactByPhone.set(String(row.phone), String(row.id));
      }
    }
    const consentRows = clean.map(row => ({
      contact_id: contactByPhone.get(row.phone) || null,
      phone: row.phone,
      status: 'granted',
      method: 'csv_column_assertion',
      source: 'campaign_import',
      evidence_reference: `campaign:${campaign.id}:column:${input.consentColumn.slice(0, 100)}`,
      consent_text: `A planilha importada indicou consentimento na coluna "${input.consentColumn.slice(0, 100)}". Esta referência registra a origem declarada, não substitui o comprovante original.`,
      granted_at: now,
      recorded_by: input.createdBy
    }));
    await request<unknown>('crm_consents', { select: 'id' }, {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify(consentRows)
    });
    const recipients = clean.map(row => ({
      campaign_id: campaign.id,
      contact_id: contactByPhone.get(row.phone) || null,
      phone: row.phone,
      recipient_name: row.name || null,
      consent_status_snapshot: 'granted',
      consent_recorded_at: now,
      message_body_snapshot: message,
      media_snapshot: [],
      status: 'pending',
      metadata: { variables: row.variables, consent_source: 'csv_column_assertion' }
    }));
    for (let offset = 0; offset < recipients.length; offset += 500) {
      await request<unknown>('crm_campaign_recipients', { select: 'id' }, {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify(recipients.slice(offset, offset + 500))
      });
    }
    await appendAuditEvent({
      actorId: input.createdBy,
      action: 'campaign_draft_created',
      targetType: 'campaign',
      targetId: String(campaign.id),
      after: { recipients: clean.length, status: 'draft' }
    });
    return { ...campaign, total_recipients: clean.length, status: 'draft' };
  } catch (error) {
    await request<unknown>('crm_campaigns', { id: `eq.${campaign.id}` }, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ status: 'failed', metadata: { setup_error: 'campaign_recipient_persistence_failed' } })
    }).catch(() => undefined);
    throw error;
  }
}

export async function listSupabaseCampaigns() {
  return request<JsonRecord[]>('crm_campaigns', {
    select: 'id,name,status,total_recipients,sent_count,delivered_count,read_count,response_count,failed_count,created_at,started_at,completed_at,metadata',
    order: 'created_at.desc',
    limit: '200'
  });
}
