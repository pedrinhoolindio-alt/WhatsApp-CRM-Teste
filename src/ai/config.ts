export type AiMode = 'auto' | 'ollama' | 'gemini';

export type AiConfig = {
  enabled: boolean;
  demoMode: boolean;
  mode: AiMode;
  ollama: {
    baseUrl: string;
    model: string;
    timeoutMs: number;
  };
  gemini: {
    enabled: boolean;
    apiKey: string | null;
    model: string;
    timeoutMs: number;
  };
  debounce: {
    waitMs: number;
    maxWaitMs: number;
  };
};

type Env = Record<string, string | undefined>;

function isTrue(value: string | undefined, fallback = false): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  return value.trim().toLowerCase() === 'true';
}

function boundedInteger(value: string | undefined, fallback: number, min: number, max: number): number {
  if (!value || !/^\d+$/.test(value.trim())) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

function safeHttpUrl(value: string | undefined, fallback: string): string {
  const url = new URL(value?.trim() || fallback);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('CRM_AI_OLLAMA_URL deve ser uma URL HTTP(S) sem credenciais, query ou fragmento.');
  }
  return url.toString().replace(/\/+$/, '');
}

export function readAiConfig(env: Env = process.env): AiConfig {
  const demoMode = isTrue(env.CRM_AI_DEMO_MODE);
  if (demoMode && env.NODE_ENV === 'production' && env.CRM_HOMOLOGATION_MODE !== 'true') {
    throw new Error('CRM_AI_DEMO_MODE em produção exige CRM_HOMOLOGATION_MODE=true.');
  }
  const rawMode = (env.CRM_AI_PROVIDER || 'auto').trim().toLowerCase();
  const mode: AiMode = rawMode === 'ollama' || rawMode === 'gemini' ? rawMode : 'auto';
  const apiKey = (env.GEMINI_API_KEY || '').trim() || null;
  const waitMs = boundedInteger(env.CRM_AI_DEBOUNCE_MS, 1200, 100, 10000);
  const maxWaitMs = boundedInteger(env.CRM_AI_DEBOUNCE_MAX_MS, Math.max(5000, waitMs), waitMs, 30000);

  return {
    enabled: isTrue(env.CRM_AI_ENABLED),
    demoMode,
    mode,
    ollama: {
      baseUrl: safeHttpUrl(env.CRM_AI_OLLAMA_URL, 'http://127.0.0.1:11434'),
      model: (env.CRM_AI_OLLAMA_MODEL || 'llama3.2:3b').trim() || 'llama3.2:3b',
      timeoutMs: boundedInteger(env.CRM_AI_OLLAMA_TIMEOUT_MS, 30000, 1000, 120000)
    },
    gemini: {
      enabled: isTrue(env.CRM_AI_GEMINI_ENABLED) && Boolean(apiKey),
      apiKey,
      model: (env.CRM_AI_GEMINI_MODEL || 'gemini-2.5-flash-lite').trim() || 'gemini-2.5-flash-lite',
      timeoutMs: boundedInteger(env.CRM_AI_GEMINI_TIMEOUT_MS, 30000, 1000, 120000)
    },
    debounce: { waitMs, maxWaitMs }
  };
}
