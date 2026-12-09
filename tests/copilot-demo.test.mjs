import test from 'node:test';
import assert from 'node:assert/strict';
import { readAiConfig } from '../src/ai/config.ts';
import { createCopilotService, AiDisabledError } from '../src/ai/service.ts';

const provider = name => ({
  name,
  model: 'must-not-run',
  isAvailable: async () => { throw new Error('provedor não deve ser consultado'); },
  generate: async () => { throw new Error('provedor não deve gerar'); }
});

test('modo demo fica desligado por padrão e exige habilitação explícita do Copiloto', () => {
  const defaults = readAiConfig({});
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.demoMode, false);

  const demoOnly = readAiConfig({ CRM_AI_DEMO_MODE: 'true' });
  assert.equal(demoOnly.enabled, false);
  assert.equal(demoOnly.demoMode, true);
});

test('impede ativação do modo demo em produção sem modo de homologação explícito', () => {
  assert.throws(
    () => readAiConfig({ NODE_ENV: 'production', CRM_AI_ENABLED: 'true', CRM_AI_DEMO_MODE: 'true' }),
    /exige CRM_HOMOLOGATION_MODE=true/
  );
});

test('permite modo demo em produção somente com homologação explícita', () => {
  const config = readAiConfig({
    NODE_ENV: 'production',
    CRM_HOMOLOGATION_MODE: 'true',
    CRM_AI_ENABLED: 'true',
    CRM_AI_DEMO_MODE: 'true',
    CRM_AI_GEMINI_ENABLED: 'false'
  });
  assert.equal(config.enabled, true);
  assert.equal(config.demoMode, true);
  assert.equal(config.gemini.enabled, false);
});

test('modo demo retorna texto fixo sem consultar Ollama ou Gemini e sem usar o histórico', async () => {
  const config = readAiConfig({
    CRM_AI_ENABLED: 'true',
    CRM_AI_DEMO_MODE: 'true',
    CRM_AI_GEMINI_ENABLED: 'false'
  });
  let nowCalls = 0;
  const service = createCopilotService({
    config,
    providers: { ollama: provider('ollama'), gemini: provider('gemini') },
    now: () => { nowCalls += 1; return new Date('2026-12-09T12:00:00.000Z'); }
  });

  const result = await service.suggest({ messages: [{ role: 'user', content: 'conteúdo privado que não deve ser usado' }] });
  assert.equal(result.provider, 'demo');
  assert.equal(result.model, 'resposta-fixa');
  assert.match(result.text, /Obrigado por entrar em contato/);
  assert.equal(result.text.includes('conteúdo privado'), false);
  assert.equal(result.createdAt, '2026-12-09T12:00:00.000Z');
  assert.equal(nowCalls, 1);
});

test('modo demo continua subordinado ao interruptor geral do Copiloto', async () => {
  const config = readAiConfig({ CRM_AI_DEMO_MODE: 'true' });
  const service = createCopilotService({
    config,
    providers: { ollama: provider('ollama'), gemini: provider('gemini') }
  });
  await assert.rejects(
    () => service.suggest({ messages: [{ role: 'user', content: 'Olá' }] }),
    AiDisabledError
  );
});

test('modo demo respeita cancelamento e não consulta provedor', async () => {
  const config = readAiConfig({ CRM_AI_ENABLED: 'true', CRM_AI_DEMO_MODE: 'true' });
  const service = createCopilotService({
    config,
    providers: { ollama: provider('ollama'), gemini: provider('gemini') }
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => service.suggest({ messages: [{ role: 'user', content: 'Olá' }] }, controller.signal),
    /cancelada/
  );
});
