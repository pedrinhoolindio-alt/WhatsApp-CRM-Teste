import test from 'node:test';
import assert from 'node:assert/strict';
import { validateMarketingAsset, validateSocialPost, validateMarketingCampaign, campaignActivationAllowed, MARKETING_CAPABILITIES } from '../src/marketing/contracts.ts';

const stamp = '2026-12-20T12:00:00.000Z';
const asset = (overrides = {}) => ({
  id: 'asset-1', companyId: 'c-0123456789', kind: 'image', originalName: 'campanha.webp',
  mimeType: 'image/webp', sizeBytes: 300000, storageKey: 'c-0123456789/asset-1',
  checksumSha256: 'a'.repeat(64), width: 1080, height: 1350, createdAt: stamp, createdBy: 'user-1', ...overrides
});
const post = (overrides = {}) => ({
  id: 'post-1', companyId: 'c-0123456789', caption: 'Conheça nossa novidade!',
  channels: ['instagram', 'facebook', 'tiktok'], placements: ['feed', 'reel'],
  assetIds: ['asset-1'], createdAt: stamp, createdBy: 'user-1', ...overrides
});
const campaign = (overrides = {}) => ({
  id: 'campaign-1', companyId: 'c-0123456789', name: 'Campanha de verão',
  platforms: ['meta', 'tiktok'], objective: 'leads', status: 'active',
  budget: { type: 'daily', amountMinor: 5000, currency: 'BRL' }, startsAt: stamp,
  creativeAssetIds: ['asset-1'], targeting: { countries: ['BR'], minimumAge: 18, maximumAge: 65 },
  createdAt: stamp, createdBy: 'user-1', ...overrides
});

test('valida arquivos de imagem/vídeo e bloqueia armazenamento fora da empresa', () => {
  assert.equal(validateMarketingAsset(asset(), 'c-0123456789').ok, true);
  assert.equal(validateMarketingAsset(asset({ mimeType: 'application/pdf' }), 'c-0123456789').ok, false);
  assert.equal(validateMarketingAsset(asset({ storageKey: 'c-other/asset-1' }), 'c-0123456789').ok, false);
  assert.equal(validateMarketingAsset(asset(), 'c-aaaaaaaaaa').ok, false);
});

test('aceita posts multicanal com upload e impede publicação sem mídia ou canal', () => {
  const result = validateSocialPost(post(), 'c-0123456789');
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.value.channels, ['instagram', 'facebook', 'tiktok']);
    assert.equal(result.value.status, 'draft');
  }
  assert.equal(validateSocialPost(post({ assetIds: [] }), 'c-0123456789').ok, false);
  assert.equal(validateSocialPost(post({ channels: [] }), 'c-0123456789').ok, false);
  assert.equal(validateSocialPost(post(), 'c-aaaaaaaaaa').ok, false);
});

test('valida campanha com orçamento, objetivo, período e público', () => {
  const result = validateMarketingCampaign(campaign(), 'c-0123456789');
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.value.status, 'draft');
  assert.equal(validateMarketingCampaign(campaign({ budget: { type: 'daily', amountMinor: 0, currency: 'BRL' } }), 'c-0123456789').ok, false);
  assert.equal(validateMarketingCampaign(campaign({ targeting: { minimumAge: 17 } }), 'c-0123456789').ok, false);
  assert.equal(validateMarketingCampaign(campaign(), 'c-aaaaaaaaaa').ok, false);
});

test('campanhas nunca são ativadas automaticamente e canais ficam catalogados', () => {
  const valid = validateMarketingCampaign(campaign(), 'c-0123456789');
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.value.status, 'draft');
    assert.equal(campaignActivationAllowed(valid.value, true), false);
    assert.equal(campaignActivationAllowed({ ...valid.value, status: 'paused' }, false), false);
    assert.equal(campaignActivationAllowed({ ...valid.value, status: 'paused' }, true), true);
  }
  assert.equal(MARKETING_CAPABILITIES.instagram.organicPublishing, 'official_api');
  assert.equal(MARKETING_CAPABILITIES.tiktok.organicPublishing, 'official_api');
});
