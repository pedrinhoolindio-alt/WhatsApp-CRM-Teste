import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isWhatsAppHomologationMode,
  canStartWhatsApp,
  canResumeWhatsAppSession
} from '../src/whatsapp/homologation.ts';

test('homologação bloqueia a inicialização manual do WhatsApp', () => {
  assert.equal(isWhatsAppHomologationMode({ CRM_HOMOLOGATION_MODE: 'true' }), true);
  assert.equal(canStartWhatsApp({ CRM_HOMOLOGATION_MODE: 'true' }), false);
});

test('homologação bloqueia a retomada automática mesmo com credenciais existentes', () => {
  const env = { CRM_HOMOLOGATION_MODE: 'true' };
  assert.equal(canResumeWhatsAppSession(env), false);
});

test('sem homologação explícita, a política não bloqueia os fluxos normais', () => {
  for (const env of [{}, { CRM_HOMOLOGATION_MODE: 'false' }, { CRM_HOMOLOGATION_MODE: 'TRUE' }]) {
    assert.equal(isWhatsAppHomologationMode(env), false);
    assert.equal(canStartWhatsApp(env), true);
    assert.equal(canResumeWhatsAppSession(env), true);
  }
});
