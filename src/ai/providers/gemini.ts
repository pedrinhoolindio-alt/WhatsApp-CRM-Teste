import type { AiCompletionRequest, AiProvider } from '../contracts.js';

type GeminiConfig = {
  enabled: boolean;
  apiKey: string | null;
  model: string;
  timeoutMs: number;
};

type FetchLike = typeof fetch;

export function createGeminiProvider(config: GeminiConfig, fetcher: FetchLike = fetch): AiProvider {
  return {
    name: 'gemini',
    model: config.model,
    async isAvailable() {
      return config.enabled && Boolean(config.apiKey);
    },
    async generate(request: AiCompletionRequest, signal) {
      if (!config.enabled || !config.apiKey) throw new Error('O provedor Gemini não está habilitado.');
      const endpoint = 'https://generativelanguage.googleapis.com/v1beta/models/'
        + encodeURIComponent(config.model) + ':generateContent';
      const timeout = AbortSignal.timeout(config.timeoutMs);
      const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const response = await fetcher(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': config.apiKey
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: request.systemInstruction }] },
          contents: request.messages.map(message => ({
            role: message.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: message.content }]
          })),
          generationConfig: {
            temperature: request.temperature ?? 0.2,
            maxOutputTokens: request.maxOutputTokens ?? 300,
            ...(request.json ? { responseMimeType: 'application/json' } : {})
          }
        }),
        signal: requestSignal
      });
      if (!response.ok) throw new Error('Gemini indisponível (HTTP ' + response.status + ').');
      const payload = await response.json() as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> } }>;
      };
      const text = payload.candidates?.[0]?.content?.parts
        ?.map(part => typeof part.text === 'string' ? part.text : '')
        .join('')
        .trim() || '';
      if (!text) throw new Error('Gemini retornou uma sugestão vazia.');
      return text;
    }
  };
}
