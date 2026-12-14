export type AiRole = 'user' | 'assistant';

export type AiMessage = {
  role: AiRole;
  content: string;
};

export type AiCompletionRequest = {
  systemInstruction: string;
  messages: AiMessage[];
  maxOutputTokens?: number;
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
};
