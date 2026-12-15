/**
 * Catálogo da Central de Rastreamento e Atribuição.
 *
 * Este módulo descreve provedores e eventos aceitos pelo domínio. Não contém tokens,
 * credenciais ou chamadas externas; segredos e integrações são tratados por serviços
 * específicos no servidor.
 */
export const TRACKING_PROVIDERS = [
  { id: 'meta_pixel', platform: 'meta', label: 'Meta Pixel', credential: 'pixel_id', supportsBrowser: true, supportsServer: false },
  { id: 'meta_conversions_api', platform: 'meta', label: 'Meta Conversions API', credential: 'access_token', supportsBrowser: false, supportsServer: true },
  { id: 'meta_offline_conversions', platform: 'meta', label: 'Meta Offline Conversions', credential: 'access_token', supportsBrowser: false, supportsServer: true },
  { id: 'ga4', platform: 'google', label: 'Google Analytics 4', credential: 'measurement_id', supportsBrowser: true, supportsServer: true },
  { id: 'google_tag_manager', platform: 'google', label: 'Google Tag Manager', credential: 'container_id', supportsBrowser: true, supportsServer: false },
  { id: 'tiktok_pixel', platform: 'tiktok', label: 'TikTok Pixel', credential: 'pixel_code', supportsBrowser: true, supportsServer: false },
  { id: 'tiktok_events_api', platform: 'tiktok', label: 'TikTok Events API', credential: 'access_token', supportsBrowser: false, supportsServer: true },
  { id: 'linkedin_insight', platform: 'linkedin', label: 'LinkedIn Insight Tag', credential: 'partner_id', supportsBrowser: true, supportsServer: false },
] as const;

export type TrackingProviderId = typeof TRACKING_PROVIDERS[number]['id'];
export type TrackingPlatform = typeof TRACKING_PROVIDERS[number]['platform'];
export type TrackingEventName =
  | 'page_view' | 'view_content' | 'lead' | 'contact' | 'complete_registration'
  | 'add_to_cart' | 'initiate_checkout' | 'purchase' | 'qualified_lead'
  | 'schedule' | 'subscribe' | 'messaging_conversation_started';

export type TrackingEvent = {
  eventId: string;
  companyId: string;
  name: TrackingEventName;
  occurredAt: string;
  source: 'website' | 'crm' | 'messaging' | 'offline' | 'app';
  externalId?: string;
  campaignId?: string;
  adSetId?: string;
  adId?: string;
  contactId?: string;
  value?: number;
  currency?: string;
  consent: { analytics: boolean; marketing: boolean; capturedAt: string };
};

const EVENT_NAMES = new Set<TrackingEventName>([
  'page_view', 'view_content', 'lead', 'contact', 'complete_registration',
  'add_to_cart', 'initiate_checkout', 'purchase', 'qualified_lead',
  'schedule', 'subscribe', 'messaging_conversation_started'
]);

const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

export function trackingProvider(id: unknown) {
  return TRACKING_PROVIDERS.find(provider => provider.id === id) ?? null;
}

export function validateTrackingEvent(input: unknown, expectedCompanyId: string):
  | { ok: true; value: TrackingEvent }
  | { ok: false; error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'Evento inválido.' };
  const value = input as Record<string, unknown>;
  if (value.companyId !== expectedCompanyId) return { ok: false, error: 'Empresa do evento incompatível.' };
  if (typeof value.eventId !== 'string' || !SAFE_ID.test(value.eventId)) return { ok: false, error: 'Identificador do evento inválido.' };
  if (typeof value.name !== 'string' || !EVENT_NAMES.has(value.name as TrackingEventName)) return { ok: false, error: 'Tipo de evento não permitido.' };
  if (typeof value.occurredAt !== 'string' || !ISO_DATE.test(value.occurredAt) || Number.isNaN(Date.parse(value.occurredAt))) return { ok: false, error: 'Data do evento inválida.' };
  const sources = ['website', 'crm', 'messaging', 'offline', 'app'];
  if (typeof value.source !== 'string' || !sources.includes(value.source)) return { ok: false, error: 'Origem do evento inválida.' };
  if (!value.consent || typeof value.consent !== 'object' || Array.isArray(value.consent)) return { ok: false, error: 'Consentimento não informado.' };
  const consent = value.consent as Record<string, unknown>;
  if (typeof consent.analytics !== 'boolean' || typeof consent.marketing !== 'boolean'
    || typeof consent.capturedAt !== 'string' || !ISO_DATE.test(consent.capturedAt)) {
    return { ok: false, error: 'Registro de consentimento inválido.' };
  }
  if (value.value !== undefined && (typeof value.value !== 'number' || !Number.isFinite(value.value) || value.value < 0)) return { ok: false, error: 'Valor do evento inválido.' };
  if (value.currency !== undefined && (typeof value.currency !== 'string' || !/^[A-Z]{3}$/.test(value.currency))) return { ok: false, error: 'Moeda inválida.' };
  for (const key of ['externalId', 'campaignId', 'adSetId', 'adId', 'contactId']) {
    if (value[key] !== undefined && (typeof value[key] !== 'string' || !SAFE_ID.test(value[key] as string))) return { ok: false, error: `Campo ${key} inválido.` };
  }
  return {
    ok: true,
    value: {
      eventId: value.eventId, companyId: expectedCompanyId, name: value.name as TrackingEventName,
      occurredAt: value.occurredAt, source: value.source as TrackingEvent['source'],
      ...(value.externalId ? { externalId: value.externalId as string } : {}),
      ...(value.campaignId ? { campaignId: value.campaignId as string } : {}),
      ...(value.adSetId ? { adSetId: value.adSetId as string } : {}),
      ...(value.adId ? { adId: value.adId as string } : {}),
      ...(value.contactId ? { contactId: value.contactId as string } : {}),
      ...(value.value !== undefined ? { value: value.value as number } : {}),
      ...(value.currency ? { currency: value.currency as string } : {}),
      consent: { analytics: consent.analytics as boolean, marketing: consent.marketing as boolean, capturedAt: consent.capturedAt as string }
    }
  };
}

/** Destinos elegíveis respeitando a finalidade consentida. */
export function eligibleTrackingDestinations(event: TrackingEvent): TrackingProviderId[] {
  if (!event.consent.marketing) return [];
  return TRACKING_PROVIDERS.filter(provider => provider.supportsServer
    && (provider.platform !== 'google' || event.consent.analytics))
    .map(provider => provider.id);
}
