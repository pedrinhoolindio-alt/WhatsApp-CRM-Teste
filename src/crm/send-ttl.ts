// Contrato de prazos entre o navegador (send-keys.ts) e o livro durável (durable-send-ledger.ts).
// O livro guarda o resultado de um envio concluído por SEND_LEDGER_COMPLETED_TTL_MS. O navegador
// só reaproveita uma chave por SEND_KEY_TTL_MS, que é menor: assim uma nova tentativa nunca usa
// uma chave que o servidor já esqueceu (o que reenviaria a mensagem achando que é a mesma).
// Chaves marcadas como incertas (409 de resultado incerto) não expiram no navegador: só saem
// depois da conferência do atendente.
// Este arquivo é importado pelo servidor e pelo navegador: sem dependências de Node.
export const SEND_LEDGER_COMPLETED_TTL_MS = 24 * 60 * 60_000;
export const SEND_KEY_TTL_MS = 23 * 60 * 60_000;
/** Teto de chaves guardadas por aba (as incertas não contam e nunca são descartadas por ele). */
export const SEND_KEY_MAX_ENTRIES = 200;
