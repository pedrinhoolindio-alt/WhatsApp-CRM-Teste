// F1.8 (ADR-002, seção 6): política de senha das contas de atendente. Os atendentes não usam
// TOTP (decisão do Pedro, 08/12), então a senha é o único fator e precisa ser forte:
// no mínimo 12 caracteres e fora de uma lista local de senhas comuns. Tudo local, sem
// consulta a serviço externo.

export const MIN_USER_PASSWORD_LENGTH = 12;
export const MAX_USER_PASSWORD_LENGTH = 256;

/**
 * Senhas comuns de 12 ou mais caracteres (as menores já caem pelo tamanho). Comparadas sem
 * diferenciar maiúsculas. A lista é pequena de propósito: os padrões abaixo pegam as variações.
 */
const COMMON_PASSWORDS = new Set([
  '123456789012', '1234567890123', '12345678901234', '123456789123', '123123123123', '111111111111',
  '000000000000', '987654321098', '121212121212', '112233445566', '123456654321', '147258369147',
  'qwertyuiop12', 'qwertyuiop123', 'qwertyuiopasdf', 'qwerty123456', 'qwertyqwerty', 'asdfghjkl123',
  '1q2w3e4r5t6y', '1qaz2wsx3edc', 'zaq12wsxcde3', 'password1234', 'password12345', 'passwordpassword',
  'password123!', 'p@ssw0rd1234', 'iloveyou1234', 'abcdefghijkl', 'abcdefgh1234', 'abc123abc123',
  'welcome12345', 'letmein12345', 'administrator', 'admin1234567', 'adminadmin123', 'changeme1234',
  'senha1234567', 'senha123456789', 'senhasenha12', 'minhasenha123', 'minhasenha1234', 'mudar1234567',
  'mudarsenha123', 'trocarsenha123', 'brasil123456', 'brasil2026!!', 'flamengo1234', 'corinthians123',
  'palmeiras123', 'saopaulo1234', 'fortaleza123', 'ceara1234567', 'atendimento123', 'atendente1234',
  'whatsapp1234', 'whatsapp12345', 'crm123456789', 'senac1234567', 'sesc12345678', 'fecomercio123',
  'teste1234567', 'teste123456789', 'testetesteteste', 'usuario12345', 'usuario123456', 'deusefiel123',
  'jesuscristo123', 'jesus1234567', 'amorzinho123', 'princesa1234'
]);

export class WeakPasswordError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WeakPasswordError';
  }
}

function isSequence(text: string): boolean {
  if (text.length < 4) return false;
  const codes = [...text].map(c => c.charCodeAt(0));
  const step = codes[1] - codes[0];
  if (Math.abs(step) !== 1) return false;
  return codes.every((code, i) => i === 0 || code - codes[i - 1] === step);
}

/** Repetição de um bloco curto: "abcabcabcabc", "121212121212". */
function isRepeatedBlock(text: string): boolean {
  for (let size = 1; size <= 4; size++) {
    if (text.length % size !== 0) continue;
    const block = text.slice(0, size);
    if (block.repeat(text.length / size) === text) return true;
  }
  return false;
}

/**
 * Confere a senha escolhida pelo atendente (ou a temporária). `context` traz e-mail e nome
 * para recusar senha que os contenha. Lança WeakPasswordError com texto para a tela.
 */
export function assertStrongPassword(password: unknown, context: { email?: string; name?: string } = {}): string {
  if (typeof password !== 'string') throw new WeakPasswordError('Informe uma senha.');
  if (password.length < MIN_USER_PASSWORD_LENGTH) throw new WeakPasswordError(`A senha precisa ter pelo menos ${MIN_USER_PASSWORD_LENGTH} caracteres.`);
  if (password.length > MAX_USER_PASSWORD_LENGTH) throw new WeakPasswordError(`A senha pode ter no máximo ${MAX_USER_PASSWORD_LENGTH} caracteres.`);
  if (password.trim() !== password) throw new WeakPasswordError('A senha não pode começar nem terminar com espaço.');
  const lower = password.toLowerCase();
  const compact = lower.replace(/[\s._\-!@#$%&*]/g, '');
  if (COMMON_PASSWORDS.has(lower) || COMMON_PASSWORDS.has(compact)) throw new WeakPasswordError('Essa senha é muito comum. Escolha outra.');
  if (isRepeatedBlock(compact) || isSequence(compact)) throw new WeakPasswordError('A senha não pode ser uma sequência ou repetição.');
  if (new Set(lower).size < 5) throw new WeakPasswordError('Use mais caracteres diferentes na senha.');
  const local = String(context.email ?? '').toLowerCase().split('@')[0].replace(/[^a-z0-9]/g, '');
  if (local.length >= 4 && compact.includes(local)) throw new WeakPasswordError('A senha não pode conter o seu e-mail.');
  for (const part of String(context.name ?? '').toLowerCase().split(/\s+/)) {
    if (part.length >= 4 && lower.includes(part)) throw new WeakPasswordError('A senha não pode conter o seu nome.');
  }
  return password;
}
