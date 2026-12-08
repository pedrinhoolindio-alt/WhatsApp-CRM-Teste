// F1.6: uma gravação que falha nunca pode parecer sucesso. Estas funções mantêm a memória
// igual ao que ficou no disco quando a gravação falha e impedem que detalhes internos
// (caminhos de arquivo, códigos do sistema) cheguem ao navegador.

/**
 * A gravação falhou E não foi possível recarregar o último estado do disco: a memória pode
 * conter dados não confirmados. Quem recebe este erro não pode continuar servindo dados.
 */
export class StoreUnavailableError extends Error {
  constructor(readonly store: string, readonly writeError: unknown, readonly revertError: unknown) {
    super('Armazenamento local indisponível. O CRM será reiniciado; tente novamente em instantes.');
    this.name = 'StoreUnavailableError';
  }
}

/**
 * Executa a gravação; se falhar, desfaz a alteração em memória (recarregando do disco o
 * último estado gravado) e repassa o erro original para quem chamou.
 * Se desfazer também falhar, chama `onRevertFailure` (o servidor para de atender e encerra
 * para ser reiniciado) e lança `StoreUnavailableError`.
 */
export function persistOrRevert(persist: () => void, revert: () => void, label: string, onRevertFailure?: (error: StoreUnavailableError) => void) {
  try {
    persist();
  } catch (error) {
    try {
      revert();
    } catch (revertError) {
      const unavailable = new StoreUnavailableError(label, error, revertError);
      console.error(`[CRM][${label}] Gravação falhou e a memória não pôde ser recarregada do disco:`, { write: String(error), revert: String(revertError) });
      onRevertFailure?.(unavailable);
      throw unavailable;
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
