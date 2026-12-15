import test from 'node:test';
import assert from 'node:assert/strict';
import { TRACKING_PROVIDERS, trackingProvider, validateTrackingEvent, eligibleTrackingDestinations } from '../src/tracking/catalog.ts';

const validEvent = (overrides = {}) => ({
  eventId: 'evt-123', companyId: 'c-0123456789', name: 'lead',
  occurredAt: '2026-12-14T18:00:00.000Z', source: 'crm',
  consent: { analytics: true, marketing: true, capturedAt: '2026-12-14T17:59:00.000Z' },
  ...overrides
});

test('catálogo contém provedores de browser e server sem credenciais', () => {
  assert.ok(trackingProvider('meta_pixel')?.supportsBrowser);
  assert.ok(trackingProvider('meta_conversions_api')?.supportsServer);
  assert.ok(trackingProvider('ga4')?.supportsServer);
  assert.ok(trackingProvider('tiktok_events_api')?.supportsServer);
  assert.ok(trackingProvider('linkedin_insight')?.supportsBrowser);
  assert.equal(trackingProvider('unknown'), null);
  assert.equal(TRACKING_PROVIDERS.some(provider => 'accessToken' in provider || 'secret' in provider), false);
});

test('valida evento e fixa o companyId esperado pelo servidor', () => {
  const result = validateTrackingEvent(validEvent(), 'c-0123456789');
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.value.companyId, 'c-0123456789');
  assert.equal(validateTrackingEvent(validEvent({ companyId: 'c-aaaaaaaaaa' }), 'c-0123456789').ok, false);
});

test('recusa evento sem consentimento válido ou com dados malformados', () => {
  assert.equal(validateTrackingEvent(validEvent({ consent: undefined }), 'c-0123456789').ok, false);
  assert.equal(validateTrackingEvent(validEvent({ name: 'arbitrary_event' }), 'c-0123456789').ok, false);
  assert.equal(validateTrackingEvent(validEvent({ value: -1 }), 'c-0123456789').ok, false);
  assert.equal(validateTrackingEvent(validEvent({ currency: 'BR' }), 'c-0123456789').ok, false);
});

test('não encaminha eventos sem consentimento de marketing e respeita analytics no GA4', () => {
  const noMarketing = validateTrackingEvent(validEvent({ consent: { analytics: true, marketing: false, capturedAt: '2026-12-14T17:59:00.000Z' } }), 'c-0123456789');
  assert.equal(noMarketing.ok, true);
  if (noMarketing.ok) assert.deepEqual(eligibleTrackingDestinations(noMarketing.value), []);
  const marketingOnly = validateTrackingEvent(validEvent({ consent: { analytics: false, marketing: true, capturedAt: '2026-12-14T17:59:00.000Z' } }), 'c-0123456789');
  assert.equal(marketingOnly.ok, true);
  if (marketingOnly.ok) {
    const destinations = eligibleTrackingDestinations(marketingOnly.value);
    assert.ok(destinations.includes('meta_conversions_api'));
    assert.ok(destinations.includes('tiktok_events_api'));
    assert.ok(!destinations.includes('ga4'));
  }
});
