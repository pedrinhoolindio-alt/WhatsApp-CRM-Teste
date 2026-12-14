import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { decideMenuReply, matchMenuOption, menuText, normalizeMenu } from '../src/crm/service-menu.ts';
import { SENAC_CE_MENU, SENAC_CE_PRODUCTS, mergeSenacKnowledge } from '../src/crm/senac-ce-modelo.ts';
import { parseSdrOutput, cleanReply, askSdr, customerIntent, applyIntent, closeForHandoff, sdrMessages, matchCourses, sdrContext, sdrStateFor, updateSdrState, emptySdrState } from '../src/ai/sdr.ts';
import { createCopilotService, AiDisabledError } from '../src/ai/service.ts';
import { normalizeKnowledge } from '../src/crm/knowledge.ts';

const session = () => ({ startedAt: new Date().toISOString(), skipNext: false, replies: 0, fallbacks: 0, done: false, aiReplies: 0 });

describe('menu de atendimento', () => {
  test('normaliza: numera de novo, descarta opção vazia e não liga sem opções', () => {
    const menu = normalizeMenu({ enabled: true, options: [{ label: '' , reply: 'x' }, { label: 'Pós', reply: 'r' }, { label: 'Atendente', handoff: true }] });
    assert.deepEqual(menu.options.map(o => [o.key, o.label]), [['1', 'Pós'], ['2', 'Atendente']]);
    assert.equal(normalizeMenu({ enabled: true, options: [] }).enabled, false);
  });
  test('texto do menu lista as opções numeradas', () => {
    const text = menuText(SENAC_CE_MENU);
    assert.match(text, /\*1\* - Cursos de graduação/);
    assert.match(text, /\*7\* - Falar com um atendente/);
  });
  test('reconhece número, "opção 2", nome da opção e 0 para o menu', () => {
    assert.equal(matchMenuOption(SENAC_CE_MENU, '2')?.key, '2');
    assert.equal(matchMenuOption(SENAC_CE_MENU, ' 3. ')?.key, '3');
    assert.equal(matchMenuOption(SENAC_CE_MENU, 'Opção 4')?.key, '4');
    assert.equal(matchMenuOption(SENAC_CE_MENU, 'pos-graduacao')?.key, '2');
    assert.equal(matchMenuOption(SENAC_CE_MENU, '0'), 'menu');
    assert.equal(matchMenuOption(SENAC_CE_MENU, '99'), null);
  });
  test('opção responde com rodapé; atendente encerra o menu', () => {
    const s = session();
    const r1 = decideMenuReply(SENAC_CE_MENU, s, '1');
    assert.match(r1.send, /Análise e Desenvolvimento de Sistemas/);
    assert.equal(r1.done, false);
    const r7 = decideMenuReply(SENAC_CE_MENU, s, '7');
    assert.equal(r7.done, true);
    assert.equal(s.done, true);
    assert.equal(decideMenuReply(SENAC_CE_MENU, s, '1').send, null);
  });
  test('sem IA: texto livre recebe ajuda uma vez só', () => {
    const menu = { ...SENAC_CE_MENU, aiSdr: false };
    const s = session();
    assert.match(decideMenuReply(menu, s, 'quanto custa?').send, /responda só com o número/);
    assert.equal(decideMenuReply(menu, s, 'oi?').send, null);
  });
  test('com IA: texto livre vai para a IA, número continua no menu', () => {
    const s = session();
    assert.deepEqual(decideMenuReply(SENAC_CE_MENU, s, 'quero fazer ADS à noite'), { send: null, done: false, ai: true });
    assert.ok(decideMenuReply(SENAC_CE_MENU, s, '5').send);
  });
});

describe('modelo Faculdade Senac CE', () => {
  test('tem as 9 graduações e 2 pós, com fonte', () => {
    assert.equal(SENAC_CE_PRODUCTS.filter(p => p.type === 'Graduação').length, 9);
    assert.equal(SENAC_CE_PRODUCTS.filter(p => p.type === 'Pós-graduação').length, 2);
    for (const p of SENAC_CE_PRODUCTS) assert.match(p.details, /Fonte:/);
  });
  test('carregar atualiza pelo nome e não apaga o que já existe', () => {
    const base = normalizeKnowledge({ products: [{ id: 'meu', name: 'Curso próprio' }, { id: 'x', name: 'Marketing', price: 'velho' }], notes: 'nota minha' });
    const { base: merged, created, updated } = mergeSenacKnowledge(base);
    assert.equal(updated, 1);
    assert.equal(created, SENAC_CE_PRODUCTS.length - 1);
    assert.ok(merged.products.some(p => p.id === 'meu'));
    assert.equal(merged.products.find(p => p.name === 'Marketing').id, 'x');
    assert.match(merged.notes, /^nota minha/);
    assert.equal(mergeSenacKnowledge(merged).base.notes, merged.notes, 'notas não duplicam');
  });
});

describe('IA de pré-atendimento (SDR)', () => {
  test('lê o JSON do modelo, mesmo com texto em volta', () => {
    const d = parseSdrOutput('```json\n{"resposta":"Você fez o Enem?","passar_para_humano":false,"motivo":null,"ingresso":"indefinido","resumo":"ADS"}\n```');
    assert.deepEqual(d, { reply: 'Você fez o Enem?', handoff: false, motivo: null, ingresso: 'indefinido', resumo: 'ADS', categoria: 'indefinida', curso: '' });
  });
  test('saída fora do contrato vira null (servidor passa para humano)', () => {
    assert.equal(parseSdrOutput('texto com { chave solta'), null);
    assert.equal(parseSdrOutput('{"resposta":"","passar_para_humano":false}'), null);
    assert.equal(parseSdrOutput('{"resposta":"ok","passar_para_humano":true,"motivo":"inventado"}').motivo, 'sem_informacao');
  });
  test('histórico começa no cliente e junta mensagens seguidas', () => {
    const msgs = sdrMessages([{ fromMe: true, text: 'menu' }, { fromMe: false, text: 'oi' }, { fromMe: false, text: 'quero ADS' }, { fromMe: true, text: 'Fez Enem?' }]);
    assert.deepEqual(msgs, [{ role: 'user', content: 'oi\nquero ADS' }, { role: 'assistant', content: 'Fez Enem?' }]);
  });
  test('modo demonstração nunca responde ao cliente', async () => {
    const provider = { name: 'ollama', model: 'm', isAvailable: async () => true, generate: async () => '{}' };
    const service = createCopilotService({ config: { enabled: true, demoMode: true, mode: 'auto', gemini: { enabled: false } }, providers: { ollama: provider, gemini: provider } });
    await assert.rejects(() => service.sdr([{ role: 'user', content: 'oi' }]), AiDisabledError);
  });
  test('usa a base no prompt e devolve o texto do provedor', async () => {
    let seen;
    const provider = { name: 'ollama', model: 'm', isAvailable: async () => true, generate: async req => { seen = req; return '{"resposta":"Oi","passar_para_humano":false}'; } };
    const service = createCopilotService({ config: { enabled: true, demoMode: false, mode: 'ollama', gemini: { enabled: false } }, providers: { ollama: provider, gemini: provider }, knowledge: () => 'PRODUTO: ADS' });
    assert.match(await service.sdr([{ role: 'user', content: 'oi' }]), /Oi/);
    assert.match(seen.systemInstruction, /PRODUTO: ADS/);
    assert.match(seen.systemInstruction, /redação 400/);
  });
  test('"gestão" depois do menu Pós casa só com a pós (caso do Pedro)', () => {
    assert.deepEqual(matchCourses('gestão', SENAC_CE_PRODUCTS, 'pos').map(c => c.name), ['MBA em Gestão e Saúde Digital']);
    const ctx = sdrContext(sdrStateFor(undefined, 'Pós-graduação'), [{ fromMe: false, text: 'gestão' }], SENAC_CE_PRODUCTS);
    assert.equal(ctx.categoria, 'pos');
    assert.match(ctx.text, /combina com UM curso: MBA em Gestão e Saúde Digital/);
    assert.match(ctx.text, /Não fale de Enem nem de vestibular/);
  });
  test('palavra que existe nas duas categorias, sem menu: pede para escolher', () => {
    const ctx = sdrContext(emptySdrState(), [{ fromMe: false, text: 'quero fazer marketing' }], SENAC_CE_PRODUCTS);
    assert.match(ctx.text, /mais de um curso: Marketing \(Graduação\); Especialização em Marketing Digital/);
  });
  test('saúde pedida na graduação aponta a pós como outra categoria', () => {
    const ctx = sdrContext(sdrStateFor(undefined, 'Cursos de graduação'), [{ fromMe: false, text: 'tem curso de saúde?' }], SENAC_CE_PRODUCTS);
    assert.match(ctx.text, /não combina com nenhum curso de Graduação/);
  });
  test('siglas: ads, ia, rh', () => {
    assert.equal(matchCourses('ads', SENAC_CE_PRODUCTS, 'graduacao')[0].name, 'Análise e Desenvolvimento de Sistemas');
    assert.equal(matchCourses('ia', SENAC_CE_PRODUCTS, 'indefinida')[0].name, 'Inteligência Artificial');
    assert.equal(matchCourses('rh', SENAC_CE_PRODUCTS, 'graduacao')[0].name, 'Gestão de Recursos Humanos');
  });
  test('menu manda na categoria; trocar pós por graduação recomeça o curso; Descontos não troca', () => {
    let state = updateSdrState(sdrStateFor(undefined, 'Pós-graduação'), { categoria: 'graduacao', curso: 'MBA em Gestão e Saúde Digital', resumo: 'formado em ADM' });
    assert.equal(state.categoria, 'pos', 'IA não troca a categoria escolhida no menu');
    assert.equal(sdrStateFor(state, 'Descontos e bolsas').curso, 'MBA em Gestão e Saúde Digital');
    const grad = sdrStateFor(state, 'Cursos de graduação');
    assert.equal(grad.curso, '');
    assert.equal(sdrContext(grad, [{ fromMe: false, text: 'administração' }], SENAC_CE_PRODUCTS).categoria, 'graduacao');
  });
  test('quebra de linha crua dentro do JSON não derruba a leitura', () => {
    const d = parseSdrOutput('{"resposta":"São R$ 700,00 por parcela.\nVocê trabalha no comércio?","passar_para_humano":false}');
    assert.equal(d.reply, 'São R$ 700,00 por parcela. Você trabalha no comércio?');
  });
  test('"não temos informação" ou "não pode se matricular" forçam passar para humano', () => {
    assert.equal(parseSdrOutput('{"resposta":"Não temos informações sobre o FIES. Você concluiu o ensino médio?","passar_para_humano":false}').handoff, true);
    const d = parseSdrOutput('{"resposta":"Como está no 2º ano, ainda não pode se matricular.","passar_para_humano":false}');
    assert.equal(d.handoff, true);
    assert.equal(d.motivo, 'sem_informacao');
  });
  test('texto puro sem JSON vale como resposta', () => {
    const d = parseSdrOutput('O valor é de 6 parcelas de R$ 700,00 por semestre. Você trabalha no comércio?');
    assert.equal(d.reply, 'O valor é de 6 parcelas de R$ 700,00 por semestre. Você trabalha no comércio?');
    assert.equal(d.handoff, false);
    assert.equal(parseSdrOutput('{"resposta": "quebrado'), null);
  });
  test('"vou confirmar com um consultor" e "aguardar a conclusão do ensino médio" passam para humano sem pergunta no fim', () => {
    const d = parseSdrOutput('{"resposta":"Essa eu prefiro confirmar com um de nossos consultores. Qual o seu objetivo com a pós?","passar_para_humano":false}');
    assert.equal(d.handoff, true);
    assert.equal(d.reply, 'Essa eu prefiro confirmar com um de nossos consultores.');
    const e = parseSdrOutput('{"resposta":"Como você está no 2º ano, precisaremos aguardar a conclusão do ensino médio. Posso ajudar em algo mais?","passar_para_humano":false}');
    assert.equal(e.handoff, true);
    assert.match(e.reply, /aguardar a conclusão do ensino médio\. Um consultor/);
  });
  test('pedido de inscrição ou de atendente sempre passa para humano', () => {
    assert.equal(customerIntent('quero me inscrever'), 'fechamento');
    assert.equal(customerIntent('como entrar?'), null);
    assert.equal(customerIntent('quero falar com uma pessoa'), 'pedido_do_cliente');
    assert.equal(customerIntent('ainda tô no 2º ano'), 'sem_ensino_medio');
    assert.equal(customerIntent('não terminei o ensino médio'), 'sem_ensino_medio');
    assert.equal(customerIntent('terminei o ensino médio ano passado'), null);
    assert.equal(applyIntent({ reply: 'Pode se inscrever quando concluir. Posso ajudar em algo mais?', handoff: false, motivo: null, ingresso: 'indefinido', resumo: '', categoria: 'graduacao', curso: '' }, 'sem_ensino_medio').motivo, 'sem_informacao');
    const d = applyIntent({ reply: 'Link: x. Você fez o Enem?', handoff: false, motivo: null, ingresso: 'indefinido', resumo: '', categoria: 'graduacao', curso: '' }, 'fechamento');
    assert.equal(d.handoff, true);
    assert.equal(d.motivo, 'fechamento');
    assert.equal(d.reply, 'Link: x. Um consultor da nossa equipe continua com você em instantes.');
    assert.equal(closeForHandoff('Quer saber mais?'), 'Vou chamar um consultor da nossa equipe para continuar com você. Ele já vai ver tudo o que conversamos aqui.');
  });
  test('erro passageiro do provedor: espera e tenta de novo', async () => {
    let calls = 0;
    const service = { sdr: async () => { if (++calls === 1) throw new Error('429'); return '{"resposta":"Oi","passar_para_humano":false}'; } };
    assert.equal((await askSdr(service, [{ role: 'user', content: 'oi' }], '', 0)).decision.reply, 'Oi');
  });
  test('tira muletas do começo da resposta', () => {
    assert.equal(cleanReply('Entendo que o valor é importante, mas temos 50% de desconto.'), 'Temos 50% de desconto.');
    assert.equal(cleanReply('Entendi. Você trabalha no comércio?'), 'Você trabalha no comércio?');
    assert.equal(cleanReply('Que ótimo!'), 'Que ótimo!');
  });
  test('resposta fora do formato: tenta mais uma vez', async () => {
    let calls = 0;
    const service = { sdr: async () => (++calls === 1 ? '{"resposta": "quebrado' : '{"resposta":"Oi","passar_para_humano":false}') };
    const { decision } = await askSdr(service, [{ role: 'user', content: 'oi' }], '');
    assert.equal(calls, 2);
    assert.equal(decision.reply, 'Oi');
  });
  test('prompt manda citar o vestibular na graduação', async () => {
    const { SDR_SYSTEM_INSTRUCTION } = await import('../src/ai/sdr.ts');
    assert.match(SDR_SYSTEM_INSTRUCTION, /sempre as três/);
    assert.match(SDR_SYSTEM_INSTRUCTION, /Vestibular: prova de redação on-line/);
  });
});
