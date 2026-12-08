// F1.6: uma gravação que falha nunca pode parecer sucesso. Estas funções mantêm a memória
// igual ao que ficou no disco quando a gravação falha e impedem que detalhes internos
// (caminhos de arquivo, códigos do sistema) cheguem ao navegador.

/**
 * Executa a gravação; se falhar, desfaz a alteração em memória (recarregando do disco o
 * último estado gravado) e repassa o erro original para quem chamou.
 */
export function persistOrRevert(persist: () => void, revert: () => void, label: string) {
  try {
    persist();
  } catch (error) {
    try {
      revert();
    } catch (revertError) {
      console.error(`[CRM][${label}] Falha ao desfazer alteração em memória após erro de gravação:`, revertError);
    }
    throw error;
  }
}

/** Erros do sistema de arquivos/rede (com `code`) viram uma mensagem genérica. */
export function publicErrorMessage(error: unknown, fallback: string) {
  if (!(error instanceof Error)) return fallback;
  if (typeof (error as NodeJS.ErrnoException).code === 'string') return fallback;
  return error.message || fallback;
}
