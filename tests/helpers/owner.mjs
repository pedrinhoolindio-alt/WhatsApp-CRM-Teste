// Credencial fictícia do proprietário, só para testes. O hash e o segredo TOTP são gerados
// na hora pelo mesmo código de `npm run owner:hash` e `npm run owner:totp`; nenhuma
// credencial real é usada.
import { hashOwnerPassword } from '../../src/owner-credentials.ts';
import { generateTotpSecret, parseTotpSecret, totpCodeForStep, totpStep } from '../../src/totp.ts';

export const TEST_OWNER = {
  email: 'proprietario@exemplo.test',
  name: 'Proprietário de Teste',
  password: 'senha-ficticia-de-teste-123',
  totpSecret: generateTotpSecret()
};
TEST_OWNER.hash = hashOwnerPassword(TEST_OWNER.password);
const totpKey = parseTotpSecret(TEST_OWNER.totpSecret);

// Em produção a verificação em duas etapas é obrigatória (PR #56), então o ambiente de
// teste do proprietário já leva o segredo.
export const OWNER_ENV = {
  CRM_OWNER_EMAIL: TEST_OWNER.email,
  CRM_OWNER_NAME: TEST_OWNER.name,
  CRM_OWNER_PASSWORD_HASH: TEST_OWNER.hash,
  CRM_OWNER_TOTP_SECRET: TEST_OWNER.totpSecret
};

export function totpCodeAt(step) {
  return totpCodeForStep(totpKey, step);
}

// Cada código vale uma vez por servidor. Guarda o último passo usado por servidor e, se a
// janela de ±1 passo já foi gasta, espera o próximo passo de 30 s.
const lastStepByServer = new Map();
export async function nextOwnerCode(base) {
  for (;;) {
    const now = totpStep(Date.now());
    const step = Math.max((lastStepByServer.get(base) ?? -Infinity) + 1, now - 1);
    if (step <= now + 1) {
      lastStepByServer.set(base, step);
      return totpCodeAt(step);
    }
    await new Promise(resolve => setTimeout(resolve, 1_000));
  }
}

/** Corpo de login completo e válido do proprietário (e-mail, senha e código novo). */
export async function ownerLoginBody(base, overrides = {}) {
  return { email: TEST_OWNER.email, password: TEST_OWNER.password, code: await nextOwnerCode(base), ...overrides };
}
