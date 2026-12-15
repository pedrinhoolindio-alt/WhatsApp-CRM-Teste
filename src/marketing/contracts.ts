/**
 * Contratos de domínio da Central de Marketing.
 *
 * São modelos internos, independentes dos formatos de cada plataforma. O servidor deverá
 * sempre obter companyId da sessão/escopo autenticado, nunca confiar no companyId enviado
 * pelo navegador. Uploads devem ir para storage privado e ser entregues por URL assinada.
 */
export const SOCIAL_CHANNELS = ['instagram', 'facebook', 'tiktok'] as const;
export type SocialChannel = typeof SOCIAL_CHANNELS[number];
export type MediaKind = 'image' | 'video';
export type MediaPlacement = 'feed' | 'story' | 'reel' | 'short_video' | 'carousel';

export type MarketingAsset = {
  id: string;
  companyId: string;
  kind: MediaKind;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
  checksumSha256: string;
  width?: number;
  height?: number;
  durationMs?: number;
  createdAt: string;
  createdBy: string;
};

export type SocialPostStatus = 'draft' | 'scheduled' | 'publishing' | 'published' | 'partial' | 'failed' | 'cancelled';
export type SocialPost = {
  id: string;
  companyId: string;
  caption: string;
  channels: SocialChannel[];
  placements: MediaPlacement[];
  assetIds: string[];
  scheduledAt?: string;
  status: SocialPostStatus;
  createdAt: string;
  createdBy: string;
};

export type CampaignObjective =
  | 'awareness' | 'traffic' | 'engagement' | 'leads' | 'sales' | 'app_promotion';
export type CampaignStatus = 'draft' | 'pending_approval' | 'paused' | 'active' | 'completed' | 'rejected' | 'error';
export type BudgetType = 'daily' | 'lifetime';
export type MarketingCampaign = {
  id: string;
  companyId: string;
  name: string;
  platforms: Array<'meta' | 'tiktok'>;
  objective: CampaignObjective;
  status: CampaignStatus;
  budget: { type: BudgetType; amountMinor: number; currency: string };
  startsAt: string;
  endsAt?: string;
  destinationUrl?: string;
  creativeAssetIds: string[];
  targeting: {
    countries?: string[];
    regions?: string[];
    cities?: string[];
    minimumAge?: number;
    maximumAge?: number;
    interests?: string[];
  };
  createdAt: string;
  createdBy: string;
  approvedAt?: string;
  approvedBy?: string;
};

export type CampaignInsight = {
  companyId: string;
  campaignId: string;
  platform: 'meta' | 'tiktok';
  periodStart: string;
  periodEnd: string;
  spendMinor: number;
  impressions: number;
  reach?: number;
  clicks: number;
  landingPageViews?: number;
  messagingConversations?: number;
  leads?: number;
  purchases?: number;
  purchaseValueMinor?: number;
  currency: string;
  fetchedAt: string;
};

const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const CURRENCY = /^[A-Z]{3}$/;
const MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'video/mp4', 'video/quicktime', 'video/webm']);
const OBJECTIVES = new Set<CampaignObjective>(['awareness', 'traffic', 'engagement', 'leads', 'sales', 'app_promotion']);

export function validateMarketingAsset(input: unknown, companyId: string):
  | { ok: true; value: MarketingAsset }
  | { ok: false; error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'Arquivo inválido.' };
  const v = input as Record<string, unknown>;
  if (v.companyId !== companyId) return { ok: false, error: 'Empresa do arquivo incompatível.' };
  if (typeof v.id !== 'string' || !ID.test(v.id) || typeof v.storageKey !== 'string' || !v.storageKey.startsWith(companyId + '/')) return { ok: false, error: 'Referência de armazenamento inválida.' };
  if (typeof v.originalName !== 'string' || !v.originalName.trim() || v.originalName.length > 240) return { ok: false, error: 'Nome do arquivo inválido.' };
  if (typeof v.mimeType !== 'string' || !MIME.has(v.mimeType)) return { ok: false, error: 'Formato de mídia não permitido.' };
  const kind = v.mimeType.startsWith('image/') ? 'image' : 'video';
  if (v.kind !== kind) return { ok: false, error: 'Tipo de mídia incompatível.' };
  if (!Number.isSafeInteger(v.sizeBytes) || (v.sizeBytes as number) <= 0 || (v.sizeBytes as number) > 1024 * 1024 * 1024) return { ok: false, error: 'Tamanho de arquivo inválido.' };
  if (typeof v.checksumSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(v.checksumSha256)) return { ok: false, error: 'Hash do arquivo inválido.' };
  if (typeof v.createdAt !== 'string' || !ISO.test(v.createdAt) || Number.isNaN(Date.parse(v.createdAt))) return { ok: false, error: 'Data inválida.' };
  if (typeof v.createdBy !== 'string' || !ID.test(v.createdBy)) return { ok: false, error: 'Autor inválido.' };
  for (const key of ['width', 'height', 'durationMs']) if (v[key] !== undefined && (!Number.isSafeInteger(v[key]) || (v[key] as number) <= 0)) return { ok: false, error: `Campo ${key} inválido.` };
  return { ok: true, value: v as unknown as MarketingAsset };
}

export function validateSocialPost(input: unknown, companyId: string):
  | { ok: true; value: SocialPost }
  | { ok: false; error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'Publicação inválida.' };
  const v = input as Record<string, unknown>;
  if (v.companyId !== companyId) return { ok: false, error: 'Empresa da publicação incompatível.' };
  if (typeof v.id !== 'string' || !ID.test(v.id) || typeof v.caption !== 'string' || v.caption.length > 2200) return { ok: false, error: 'Identificação ou legenda inválida.' };
  if (!Array.isArray(v.channels) || !v.channels.length || v.channels.some(channel => !SOCIAL_CHANNELS.includes(channel))) return { ok: false, error: 'Selecione canais válidos.' };
  if (!Array.isArray(v.placements) || !v.placements.length || v.placements.some(p => !['feed', 'story', 'reel', 'short_video', 'carousel'].includes(p))) return { ok: false, error: 'Formato de publicação inválido.' };
  if (!Array.isArray(v.assetIds) || !v.assetIds.length || v.assetIds.length > 10 || v.assetIds.some(id => typeof id !== 'string' || !ID.test(id))) return { ok: false, error: 'Selecione de 1 a 10 arquivos.' };
  if (v.scheduledAt !== undefined && (typeof v.scheduledAt !== 'string' || !ISO.test(v.scheduledAt) || Date.parse(v.scheduledAt) <= Date.now())) return { ok: false, error: 'Agendamento deve ser uma data futura em UTC.' };
  if (typeof v.createdAt !== 'string' || !ISO.test(v.createdAt) || typeof v.createdBy !== 'string' || !ID.test(v.createdBy)) return { ok: false, error: 'Dados de criação inválidos.' };
  const status: SocialPostStatus = v.scheduledAt ? 'scheduled' : 'draft';
  return { ok: true, value: { id: v.id, companyId, caption: v.caption, channels: [...new Set(v.channels as SocialChannel[])], placements: [...new Set(v.placements as MediaPlacement[])], assetIds: [...v.assetIds as string[]], ...(v.scheduledAt ? { scheduledAt: v.scheduledAt as string } : {}), status, createdAt: v.createdAt as string, createdBy: v.createdBy } };
}

export function validateMarketingCampaign(input: unknown, companyId: string):
  | { ok: true; value: MarketingCampaign }
  | { ok: false; error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'Campanha inválida.' };
  const v = input as Record<string, any>;
  if (v.companyId !== companyId) return { ok: false, error: 'Empresa da campanha incompatível.' };
  if (typeof v.id !== 'string' || !ID.test(v.id) || typeof v.name !== 'string' || !v.name.trim() || v.name.length > 160) return { ok: false, error: 'Nome ou identificador inválido.' };
  if (!Array.isArray(v.platforms) || !v.platforms.length || v.platforms.some((p: unknown) => !['meta', 'tiktok'].includes(String(p)))) return { ok: false, error: 'Plataforma de anúncios inválida.' };
  if (!OBJECTIVES.has(v.objective)) return { ok: false, error: 'Objetivo de campanha inválido.' };
  if (!v.budget || !['daily', 'lifetime'].includes(v.budget.type) || !Number.isSafeInteger(v.budget.amountMinor) || v.budget.amountMinor < 100 || typeof v.budget.currency !== 'string' || !CURRENCY.test(v.budget.currency)) return { ok: false, error: 'Orçamento inválido. Informe ao menos 1 unidade monetária.' };
  if (typeof v.startsAt !== 'string' || !ISO.test(v.startsAt) || Number.isNaN(Date.parse(v.startsAt))) return { ok: false, error: 'Início da campanha inválido.' };
  if (v.endsAt !== undefined && (typeof v.endsAt !== 'string' || !ISO.test(v.endsAt) || Date.parse(v.endsAt) <= Date.parse(v.startsAt))) return { ok: false, error: 'Fim deve ser posterior ao início.' };
  if (!Array.isArray(v.creativeAssetIds) || !v.creativeAssetIds.length || v.creativeAssetIds.some((id: unknown) => typeof id !== 'string' || !ID.test(id))) return { ok: false, error: 'A campanha precisa de ao menos um criativo.' };
  if (!v.targeting || typeof v.targeting !== 'object' || Array.isArray(v.targeting)) return { ok: false, error: 'Público-alvo inválido.' };
  const min = v.targeting.minimumAge, max = v.targeting.maximumAge;
  if ((min !== undefined && (!Number.isInteger(min) || min < 18 || min > 65)) || (max !== undefined && (!Number.isInteger(max) || max < 18 || max > 65)) || (min !== undefined && max !== undefined && min > max)) return { ok: false, error: 'Faixa etária inválida.' };
  if (typeof v.createdAt !== 'string' || !ISO.test(v.createdAt) || typeof v.createdBy !== 'string' || !ID.test(v.createdBy)) return { ok: false, error: 'Dados de criação inválidos.' };
  // A campanha nasce como rascunho. Ativação exige revisão e confirmação explícita posterior.
  return { ok: true, value: { ...v, companyId, platforms: [...new Set(v.platforms)], status: 'draft' } as MarketingCampaign };
}

export function campaignActivationAllowed(campaign: MarketingCampaign, explicitConfirmation: boolean): boolean {
  return campaign.status === 'paused' && explicitConfirmation;
}

export const MARKETING_CAPABILITIES = {
  instagram: { photo: true, video: true, carousel: true, story: true, reel: true, organicPublishing: 'official_api' },
  facebook: { photo: true, video: true, carousel: true, story: true, reel: true, organicPublishing: 'official_api' },
  tiktok: { photo: true, video: true, carousel: false, story: false, reel: true, organicPublishing: 'official_api' },
  paidAds: { meta: true, tiktok: true, campaignInsights: true, createPausedByDefault: true }
} as const;
