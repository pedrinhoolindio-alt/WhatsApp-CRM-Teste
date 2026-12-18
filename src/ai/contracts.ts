export type AiRole = 'user' | 'assistant';

export type AiMessage = {
  role: AiRole;
  content: string;
};

export type AiCompletionRequest = {
  systemInstruction: string;
  messages: AiMessage[];
  maxOutputTokens?: number;
  /** 0 a 1. Sem valor, o provedor usa 0.2 (respostas estáveis). */
  temperature?: number;
  /** Pede ao provedor saída em JSON (Gemini: responseMimeType; Ollama: format). */
  json?: boolean;
};

export interface AiProvider {
  readonly name: 'ollama' | 'gemini';
  readonly model: string;
  isAvailable(signal?: AbortSignal): Promise<boolean>;
  generate(request: AiCompletionRequest, signal?: AbortSignal): Promise<string>;
}

export type CopilotSuggestion = {
  text: string;
  provider: AiProvider['name'] | 'demo';
  model: string;
  createdAt: string;
};

export type CopilotInput = {
  messages: AiMessage[];
  /** Empresa da conversa: a sugestão usa a base de conhecimento dela. */
  companyId?: string;
};
