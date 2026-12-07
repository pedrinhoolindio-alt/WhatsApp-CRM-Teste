// Validação da configuração Microsoft 365. Não há rede nem tenant: o módulo só lê variáveis.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readMicrosoft365Config, describeMicrosoft365Config, selectedStorageBackend } from '../src/integrations/microsoft365/config.ts';

// Valores fictícios, só de formato. Nenhum pertence a um tenant real.
const FAKE = {
  M365_TENANT_ID: '00000000-0000-0000-0000-000000000001',
  M365_CLIENT_ID: '00000000-0000-0000-0000-000000000002',
  M365_SHAREPOINT_SITE_ID: 'exemplo.sharepoint.com,00000000-0000-0000-0000-000000000003,00000000-0000-0000-0000-000000000004',
  M365_REDIRECT_URI: 'https://crm.exemplo.invalid/auth/callback'
};
const SECRET = 'segredo-ficticio-que-nunca-pode-aparecer';

describe('configuração Microsoft 365', () => {
  test('sem variáveis: desabilitado (o sistema atual segue igual)', () => {
    assert.deepEqual(readMicrosoft365Config({}), { status: 'disabled' });
    assert.equal(describeMicrosoft365Config({ status: 'disabled' }), 'Microsoft 365: não configurado.');
  });
  test('configuração parcial é inválida e lista os problemas', () => {
    const result = readMicrosoft365Config({ M365_TENANT_ID: 'nao-e-guid' });
    assert.equal(result.status, 'invalid');
    assert.ok(result.problems.length >= 4);
  });
  test('certificado completo: pronto, mas o resumo diz que a conexão não foi verificada', () => {
    const result = readMicrosoft365Config({ ...FAKE, M365_AUTH_MODE: 'certificate', M365_CLIENT_CERT_PATH: '/run/secrets/crm.pem' });
    assert.equal(result.status, 'ready');
    const text = describeMicrosoft365Config(result);
    assert.match(text, /Conexão ainda não verificada/);
    assert.doesNotMatch(text, /run\/secrets/);
  });
  test('client_secret sem segredo é inválido; com segredo, o segredo nunca aparece', () => {
    assert.equal(readMicrosoft365Config({ ...FAKE, M365_AUTH_MODE: 'client_secret' }).status, 'invalid');
    const result = readMicrosoft365Config({ ...FAKE, M365_AUTH_MODE: 'client_secret', M365_CLIENT_SECRET: SECRET });
    assert.equal(result.status, 'ready');
    assert.equal(JSON.stringify(result).includes(SECRET), false);
    assert.equal(describeMicrosoft365Config(result).includes(SECRET), false);
  });
  test('segredo sobrando em outro modo é recusado (menor exposição)', () => {
    const result = readMicrosoft365Config({ ...FAKE, M365_AUTH_MODE: 'managed_identity', M365_CLIENT_SECRET: SECRET });
    assert.equal(result.status, 'invalid');
    assert.equal(JSON.stringify(result).includes(SECRET), false);
  });
  test('redirect http só é aceito em localhost', () => {
    const base = { ...FAKE, M365_AUTH_MODE: 'managed_identity' };
    assert.equal(readMicrosoft365Config({ ...base, M365_REDIRECT_URI: 'http://crm.exemplo.invalid/cb' }).status, 'invalid');
    assert.equal(readMicrosoft365Config({ ...base, M365_REDIRECT_URI: 'http://localhost:3000/cb' }).status, 'ready');
  });
  test('backend de armazenamento: mesma validação de src/storage/config.ts (legacy | planilhas)', () => {
    assert.equal(selectedStorageBackend({}), 'legacy');
    assert.equal(selectedStorageBackend({
      CRM_STORAGE_BACKEND: 'planilhas', CRM_ORGANIZATION_ID: 'senac-ce',
      CRM_POWER_AUTOMATE_URL: 'https://fluxo.exemplo.invalid/x?sig=ficticia'
    }), 'planilhas');
    // "microsoft365" foi substituído por "planilhas" (ADR-001) e agora é recusado.
    assert.throws(() => selectedStorageBackend({ CRM_STORAGE_BACKEND: 'microsoft365' }));
    assert.throws(() => selectedStorageBackend({ CRM_STORAGE_BACKEND: 'excel' }));
  });
});
