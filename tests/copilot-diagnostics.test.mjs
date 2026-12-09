import test from 'node:test';
import assert from 'node:assert/strict';
import { runCopilotDiagnostics } from '../scripts/copilot-diagnostics.mjs';

const baseEnv = {
  CRM_AI_ENABLED: 'false',
  CRM_AI_PROVIDER: 'ollama',
  CRM_AI_OLLAMA_URL: 'http://127.0.0.1:11434',
  CRM_AI_OLLAMA_MODEL: 'llama3.2:3b'
};

test('diagnóstico consulta apenas tags e nunca habilita geração', async () => {
  const calls = [];
  const report = await runCopilotDiagnostics({
    env: { ...baseEnv, CRM_AI_ENABLED: 'true' },
    fetcher: async (url, options) => {
      calls.push({ url: String(url), options });
      return { ok: true, json: async () => ({ models: [{ name: 'llama3.2:3b' }] }) };
    }
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/api\/tags$/);
  assert.equal(calls[0].options.method, 'GET');
  assert.equal(report.ollama.reachable, true);
  assert.equal(report.ollama.modelInstalled, true);
  assert.equal(report.safeToPilot, true);
  assert.equal(report.generationPerformed, false);
});

test('mantém Copiloto desabilitado por padrão mesmo com Ollama disponível', async () => {
  const report = await runCopilotDiagnostics({
    env: baseEnv,
    fetcher: async () => ({ ok: true, json: async () => ({ models: [{ name: 'llama3.2:3b' }] }) })
  });
  assert.equal(report.copilotEnabled, false);
  assert.equal(report.safeToPilot, false);
  assert.equal(report.geminiEnabled, false);
});

test('bloqueia URL remota sem opt-in explícito e não faz requisição', async () => {
  let calls = 0;
  const report = await runCopilotDiagnostics({
    env: { ...baseEnv, CRM_AI_OLLAMA_URL: 'https://ollama.example.com' },
    fetcher: async () => { calls += 1; throw new Error('não deveria chamar'); }
  });
  assert.equal(calls, 0);
  assert.equal(report.ollama.reachable, false);
  assert.match(report.ollama.error, /bloqueado/);
});

test('identifica modelo ausente sem tentar gerar texto', async () => {
  const report = await runCopilotDiagnostics({
    env: { ...baseEnv, CRM_AI_ENABLED: 'true' },
    fetcher: async () => ({ ok: true, json: async () => ({ models: [{ name: 'qwen2.5:3b' }] }) })
  });
  assert.equal(report.ollama.reachable, true);
  assert.equal(report.ollama.modelInstalled, false);
  assert.equal(report.safeToPilot, false);
});

test('não expõe detalhes ou credenciais quando o Ollama está indisponível', async () => {
  const report = await runCopilotDiagnostics({
    env: { ...baseEnv, CRM_AI_OLLAMA_URL: 'http://127.0.0.1:11434' },
    fetcher: async () => { throw new Error('secret token and internal stack'); }
  });
  assert.equal(report.ollama.reachable, false);
  assert.equal(report.ollama.error, 'Não foi possível conectar ao Ollama local.');
  assert.equal(JSON.stringify(report).includes('secret token'), false);
});
