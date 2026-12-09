import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readAiConfig } from '../src/ai/config.ts';
import { createOllamaProvider } from '../src/ai/providers/ollama.ts';
import { createGeminiProvider } from '../src/ai/providers/gemini.ts';
import { createCopilotService, AiDisabledError, AiUnavailableError } from '../src/ai/service.ts';
import { createConversationDebouncer } from '../src/ai/debounce.ts';

const okJson = value => new Response(JSON.stringify(value), {
  status: 200,
  headers: { 'content-type': 'application/json' }
});

describe('configuração do Copiloto', () => {
  test('vem desativado por padrão, com Ollama local prioritário e Gemini desligado', () => {
    const config = readAiConfig({});
    assert.equal(config.enabled, false);
    assert.equal(config.mode, 'auto');
    assert.equal(config.ollama.baseUrl, 'http://127.0.0.1:11434');
    assert.equal(config.ollama.model, 'llama3.2:3b');
    assert.equal(config.gemini.enabled, false);
    assert.equal(config.gemini.apiKey, null);
    assert.deepEqual(config.debounce, { waitMs: 1200, maxWaitMs: 5000 });
  });

  test('Gemini exige opt-in explícito e chave; provider inválido volta para auto', () => {
    const withoutKey = readAiConfig({ CRM_AI_GEMINI_ENABLED: 'true' });
    assert.equal(withoutKey.gemini.enabled, false);
    const withKey = readAiConfig({
      CRM_AI_GEMINI_ENABLED: 'true',
      GEMINI_API_KEY: 'test-key',
      CRM_AI_PROVIDER: 'invalid'
    });
    assert.equal(withKey.gemini.enabled, true);
    assert.equal(withKey.mode, 'auto');
  });

  test('recusa URL Ollama com protocolo inseguro ou credenciais embutidas', () => {
    assert.throws(() => readAiConfig({ CRM_AI_OLLAMA_URL: 'ftp://localhost:11434' }));
    assert.throws(() => readAiConfig({ CRM_AI_OLLAMA_URL: 'http://user:pass@localhost:11434' }));
  });
});

describe('adaptador Ollama', () => {
  test('consulta disponibilidade e envia contexto sem streaming', async () => {
    const calls = [];
    const fetcher = async (url, options) => {
      calls.push({ url: String(url), options });
      return calls.length === 1
        ? okJson({ models: [{ name: 'llama3.2:3b' }] })
        : okJson({ message: { content: 'Olá! Posso ajudar com essa informação.' } });
    };
    const provider = createOllamaProvider({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'llama3.2:3b',
      timeoutMs: 1000
    }, fetcher);
    assert.equal(await provider.isAvailable(), true);
    const suggestion = await provider.generate({
      systemInstruction: 'Sugira, não envie.',
      messages: [{ role: 'user', content: 'Quero saber sobre o curso.' }]
    });
    assert.equal(suggestion, 'Olá! Posso ajudar com essa informação.');
    assert.equal(calls[1].url, 'http://127.0.0.1:11434/api/chat');
    const body = JSON.parse(calls[1].options.body);
    assert.equal(body.stream, false);
    assert.equal(body.messages[0].role, 'system');
    assert.equal(body.messages[1].content, 'Quero saber sobre o curso.');
  });
});

describe('adaptador Gemini', () => {
  test('usa chave no header, não na URL, e converte o papel assistant para model', async () => {
    let call;
    const provider = createGeminiProvider({
      enabled: true,
      apiKey: 'secret-test-key',
      model: 'gemini-2.5-flash-lite',
      timeoutMs: 1000
    }, async (url, options) => {
      call = { url: String(url), options };
      return okJson({ candidates: [{ content: { parts: [{ text: 'Resposta sugerida.' }] } }] });
    });
    assert.equal(await provider.isAvailable(), true);
    const result = await provider.generate({
      systemInstruction: 'Sugira, não envie.',
      messages: [
        { role: 'user', content: 'Bom dia.' },
        { role: 'assistant', content: 'Olá, como posso ajudar?' }
      ]
    });
    assert.equal(result, 'Resposta sugerida.');
    assert.equal(call.url.includes('secret-test-key'), false);
    assert.equal(call.options.headers['x-goog-api-key'], 'secret-test-key');
    const body = JSON.parse(call.options.body);
    assert.deepEqual(body.contents.map(item => item.role), ['user', 'model']);
  });

  test('Gemini não fica disponível sem opt-in explícito', async () => {
    const provider = createGeminiProvider({
      enabled: false,
      apiKey: 'secret-test-key',
      model: 'gemini-2.5-flash-lite',
      timeoutMs: 1000
    }, async () => { throw new Error('não deveria chamar'); });
    assert.equal(await provider.isAvailable(), false);
    await assert.rejects(() => provider.generate({
      systemInstruction: 'x',
      messages: [{ role: 'user', content: 'x' }]
    }), /não está habilitado/);
  });
});

describe('serviço do Copiloto', () => {
  const messages = [{ role: 'user', content: 'Tenho interesse em um curso.' }];
  const fakeProvider = (name, available, text) => ({
    name,
    model: 'test-model',
    isAvailable: async () => available,
    generate: async () => text
  });

  test('modo automático prioriza Ollama e usa Gemini só como fallback habilitado', async () => {
    const config = readAiConfig({
      CRM_AI_ENABLED: 'true',
      CRM_AI_GEMINI_ENABLED: 'true',
      GEMINI_API_KEY: 'test-key'
    });
    const service = createCopilotService({
      config,
      providers: {
        ollama: fakeProvider('ollama', false, ''),
        gemini: fakeProvider('gemini', true, 'Sugestão de atendimento.')
      },
      now: () => new Date('2026-12-09T12:00:00.000Z')
    });
    const result = await service.suggest({ messages });
    assert.equal(result.provider, 'gemini');
    assert.equal(result.text, 'Sugestão de atendimento.');
    assert.equal(result.createdAt, '2026-12-09T12:00:00.000Z');
  });

  test('não tenta Gemini quando a opção de nuvem está desligada', async () => {
    const config = readAiConfig({ CRM_AI_ENABLED: 'true' });
    const gemini = fakeProvider('gemini', true, 'não usar');
    const service = createCopilotService({
      config,
      providers: { ollama: fakeProvider('ollama', false, ''), gemini }
    });
    await assert.rejects(() => service.suggest({ messages }), AiUnavailableError);
  });

  test('Copiloto desligado não chama nenhum provedor', async () => {
    const config = readAiConfig({});
    const service = createCopilotService({
      config,
      providers: {
        ollama: fakeProvider('ollama', true, 'não usar'),
        gemini: fakeProvider('gemini', true, 'não usar')
      }
    });
    await assert.rejects(() => service.suggest({ messages }), AiDisabledError);
  });

  test('limita contexto a 20 mensagens e 4.000 caracteres por mensagem', async () => {
    const config = readAiConfig({ CRM_AI_ENABLED: 'true', CRM_AI_PROVIDER: 'ollama' });
    let request;
    const provider = {
      name: 'ollama',
      model: 'test',
      isAvailable: async () => true,
      generate: async value => { request = value; return 'ok'; }
    };
    const service = createCopilotService({ config, providers: { ollama: provider, gemini: fakeProvider('gemini', false, '') } });
    await service.suggest({ messages: Array.from({ length: 25 }, (_, i) => ({ role: 'user', content: String(i).repeat(5000) })) });
    assert.equal(request.messages.length, 20);
    assert.equal(request.messages[0].content.length, 4000);
  });
});

describe('agrupamento de mensagens', () => {
  test('agrupa fragmentos da mesma conversa e mantém conversas separadas', async () => {
    const batches = [];
    const debouncer = createConversationDebouncer({
      waitMs: 15,
      maxWaitMs: 60,
      onFlush: (id, messages) => batches.push({ id, messages })
    });
    debouncer.push('conv-a', { role: 'user', content: 'Primeiro fragmento' });
    debouncer.push('conv-a', { role: 'user', content: 'Segundo fragmento' });
    debouncer.push('conv-b', { role: 'user', content: 'Outra conversa' });
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(batches.length, 2);
    assert.deepEqual(batches.find(batch => batch.id === 'conv-a').messages.map(item => item.content), [
      'Primeiro fragmento', 'Segundo fragmento'
    ]);
    assert.equal(batches.find(batch => batch.id === 'conv-b').messages.length, 1);
    debouncer.dispose();
  });

  test('flush manual encerra o lote e cancelamento descarta o lote', () => {
    const batches = [];
    const debouncer = createConversationDebouncer({
      waitMs: 1000,
      maxWaitMs: 2000,
      onFlush: (id, messages) => batches.push({ id, messages })
    });
    debouncer.push('conv-a', { role: 'user', content: 'vai agrupar' });
    debouncer.flush('conv-a');
    assert.equal(batches.length, 1);
    debouncer.push('conv-b', { role: 'user', content: 'descartar' });
    debouncer.cancel('conv-b');
    assert.equal(debouncer.pendingCount(), 0);
    debouncer.dispose();
  });
});
