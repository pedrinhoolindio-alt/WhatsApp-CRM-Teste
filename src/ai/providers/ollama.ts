import type { AiCompletionRequest, AiProvider } from '../contracts.js';

type OllamaConfig = {
  baseUrl: string;
  model: string;
  timeoutMs: number;
};

type FetchLike = typeof fetch;

function requestSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export function createOllamaProvider(config: OllamaConfig, fetcher: FetchLike = fetch): AiProvider {
  return {
    name: 'ollama',
    model: config.model,
    async isAvailable(signal) {
      try {
        const response = await fetcher(new URL('/api/tags', config.baseUrl), {
          method: 'GET',
          signal: requestSignal(signal, Math.min(config.timeoutMs, 5000))
        });
        return response.ok;
      } catch {
        return false;
      }
    },
    async generate(request: AiCompletionRequest, signal) {
      const messages = [
        { role: 'system', content: request.systemInstruction },
        ...request.messages.map(message => ({ role: message.role, content: message.content }))
      ];
      const response = await fetcher(new URL('/api/chat', config.baseUrl), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: config.model,
          messages,
          stream: false,
          ...(request.json ? { format: 'json' } : {}),
          options: { temperature: request.temperature ?? 0.2, num_predict: request.maxOutputTokens ?? 300 }
        }),
        signal: requestSignal(signal, config.timeoutMs)
      });
      if (!response.ok) throw new Error('Ollama indisponível (HTTP ' + response.status + ').');
      const payload = await response.json() as { message?: { content?: unknown } };
      const text = typeof payload.message?.content === 'string' ? payload.message.content.trim() : '';
      if (!text) throw new Error('Ollama retornou uma sugestão vazia.');
      return text;
    }
  };
}
