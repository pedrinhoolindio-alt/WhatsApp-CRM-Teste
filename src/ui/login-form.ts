// F1.8 (ADR-002, PR 3): regras da tela de login, separadas do App.tsx para serem testadas.
//
// A tela é a mesma para o administrador geral e para as contas de usuário. O código do app
// autenticador só existe para o administrador geral (TOTP obrigatório em produção, conferido no
// servidor); as contas de usuário não têm TOTP (decisão do Pedro). Por isso o campo do código
// aparece quando o servidor tem TOTP, mas NUNCA é obrigatório na tela: quem exige o código do
// administrador é o servidor, e um atendente entra só com e-mail e senha.

export type CodeMode = 'on' | 'off' | 'unknown';

export type CodeField = { show: boolean; required: false; pattern: string; label: string };

export function loginCodeField(mode: CodeMode): CodeField {
  return {
    show: mode !== 'off',
    required: false,
    pattern: '([0-9]{6})?',
    label: mode === 'on'
      ? 'Código do app autenticador (só para o administrador)'
      : 'Código do app autenticador (se estiver ativado)'
  };
}

/** Corpo do POST /api/auth/login: o código só vai quando foi preenchido. */
export function loginRequestBody(input: { email: string; password: string; code: string }): { email: string; password: string; code?: string } {
  const code = input.code.trim();
  return code ? { email: input.email, password: input.password, code } : { email: input.email, password: input.password };
}
