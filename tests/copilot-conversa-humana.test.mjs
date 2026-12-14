import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { detectObjection, readConversation, readingForPrompt, removeCrutches, polishCopilotText } from '../src/ai/conversation-reading.ts';
import { createCopilotService } from '../src/ai/service.ts';
import { COPILOT_SYSTEM_INSTRUCTION } from '../src/ai/prompt.ts';

const u = content => ({ role: 'user', content });
const a = content => ({ role: 'assistant', content });

describe('leitura da conversa: objeções', () => {
  const casos = [
    ['Achei muito caro', 'preco'],
    ['a mensalidade tá pesada pra mim', 'preco'],
    ['não tenho condições agora', 'preco'],
    ['Tem desconto?', 'preco'],
    ['vi uma outra faculdade mais em conta', 'concorrencia'],
    ['Trabalho o dia todo, não tenho tempo', 'tempo'],
    ['vou ver com meu marido', 'consultar-alguem'],
    ['Vou pensar e te falo', 'adiar'],
    ['quem sabe ano que vem', 'adiar'],
    ['fica muito longe da minha casa', 'distancia'],
    ['será que vale a pena?', 'valor-do-curso'],
    ['faz tempo que parei de estudar, não sei se consigo', 'inseguranca']
  ];
  for (const [frase, esperado] of casos) {
    test(`"${frase}" → ${esperado}`, () => assert.equal(detectObjection(frase), esperado));
  }
  test('perguntas neutras não viram objeção', () => {
    for (const frase of ['Qual o valor do curso?', 'Bom dia, tenho interesse em Gastronomia', 'É à noite?', 'Cara, que legal']) {
      assert.equal(detectObjection(frase), null, frase);
    }
  });
});

describe('leitura da conversa: momento e histórico', () => {
  test('primeiro contato e interesse', () => {
    assert.equal(readConversation([u('Oi')]).stage, 'primeiro contato');
    assert.equal(readConversation([u('Oi, tenho interesse no curso de Enfermagem')]).stage, 'entendendo interesse');
  });

  test('"boa noite" é cumprimento, não pergunta de turno', () => {
    assert.equal(readConversation([u('boa noite')]).stage, 'primeiro contato');
    assert.equal(readConversation([u('Boa tarde!')]).stage, 'primeiro contato');
    assert.equal(readConversation([u('Oi'), a('Oi! Qual curso?'), u('boa noite, as aulas são à noite?')]).stage, 'horário e local');
  });

  test('sem base de conhecimento, proíbe citar horário, estrutura e diferenciais', () => {
    const leitura = readConversation([u('achei caro')]);
    assert.match(readingForPrompt(leitura), /não há BASE DE CONHECIMENTO/);
    assert.match(readingForPrompt(leitura), /laboratório, estágio, parceria/);
    assert.doesNotMatch(readingForPrompt(leitura, { hasKnowledge: true }), /não há BASE/);
    assert.match(readingForPrompt(leitura), /Não descreva o curso/, 'sem base, objeção vira pergunta de descoberta');
    assert.match(readingForPrompt(leitura, { hasKnowledge: true }), /Objeção de PREÇO/);
  });

  test('preço, horário, fechamento e objeção pela última fala do cliente', () => {
    const base = [u('Oi'), a('Olá! Qual curso você procura?')];
    assert.equal(readConversation([...base, u('Quanto custa Gastronomia?')]).stage, 'preço e condições');
    assert.equal(readConversation([...base, u('É presencial? Que horário?')]).stage, 'horário e local');
    assert.equal(readConversation([...base, u('Como faço a matrícula?')]).stage, 'fechamento');
    const objecao = readConversation([...base, u('Quanto custa?'), a('R$ 899 por mês.'), u('Nossa'), u('tá caro demais')]);
    assert.equal(objecao.stage, 'objeção');
    assert.equal(objecao.objection, 'preco');
    assert.equal(objecao.lastCustomerMessage, 'Nossa tá caro demais', 'junta as mensagens seguidas do cliente');
  });

  test('guarda perguntas e começos do atendente para não repetir', () => {
    const leitura = readConversation([
      u('Oi'),
      a('Entendo! Qual curso você procura? Já fez alguma graduação?'),
      u('Enfermagem, nunca fiz'),
      a('Entendo, ótima escolha. Você trabalha hoje?'),
      u('trabalho de dia')
    ]);
    assert.deepEqual(leitura.attendantQuestions, ['Qual curso você procura?', 'Já fez alguma graduação?', 'Você trabalha hoje?']);
    assert.deepEqual(leitura.attendantOpeners, ['Entendo! Qual curso', 'Entendo, ótima escolha']);
    const bloco = readingForPrompt(leitura);
    assert.match(bloco, /JÁ FEZ/);
    assert.match(bloco, /"Você trabalha hoje\?"/);
    assert.match(bloco, /comece de outro jeito/);
  });

  test('objeção de preço leva a instrução de valor + uma pergunta, sem inventar desconto', () => {
    const bloco = readingForPrompt(readConversation([u('achei caro')]), { hasKnowledge: true });
    assert.match(bloco, /Objeção de PREÇO/);
    assert.match(bloco, /QUE ESTEJAM NA BASE/);
    assert.match(bloco, /UMA pergunta/);
  });
});

describe('muletas de robô', () => {
  test('tira a interjeição do começo e ajusta a maiúscula', () => {
    assert.equal(removeCrutches('Entendo! O curso tem aulas à noite.'), 'O curso tem aulas à noite.');
    assert.equal(removeCrutches('Compreendo perfeitamente, o valor é R$ 899.'), 'O valor é R$ 899.');
    assert.equal(removeCrutches('Ótima pergunta! São 4 anos.'), 'São 4 anos.');
  });
  test('tira a frase de muleta inteira quando sobra mensagem', () => {
    assert.equal(
      removeCrutches('Entendo sua preocupação com o valor. Hoje dá R$ 30 por dia de aula. O que você quer alcançar com a formação?'),
      'Hoje dá R$ 30 por dia de aula. O que você quer alcançar com a formação?'
    );
  });
  test('não apaga a mensagem inteira nem mexe no meio do texto', () => {
    assert.equal(removeCrutches('Entendo.'), 'Entendo.');
    assert.equal(removeCrutches('O valor é R$ 899, entendo que pesa.'), 'O valor é R$ 899, entendo que pesa.');
  });
  test('só a SUGESTÃO DE RESPOSTA é polida', () => {
    const texto = 'TEMPERATURA: MORNA - achou caro\nRESUMO: Entendo que o cliente quer.\nSUGESTÃO DE RESPOSTA:\nEntendo! Com a bolsa fica R$ 600. Você pretende estudar à noite?';
    assert.equal(
      polishCopilotText(texto),
      'TEMPERATURA: MORNA - achou caro\nRESUMO: Entendo que o cliente quer.\nSUGESTÃO DE RESPOSTA:\nCom a bolsa fica R$ 600. Você pretende estudar à noite?'
    );
  });
});

describe('serviço do Copiloto', () => {
  test('envia a leitura da conversa no prompt, com temperatura mais solta, e polê a resposta', async () => {
    let seen;
    const provider = name => ({
      name, model: 'teste',
      isAvailable: async () => true,
      generate: async request => { seen = request; return 'SUGESTÃO DE RESPOSTA: Compreendo. Dá para parcelar em 12x. Quanto fica confortável por mês para você?'; }
    });
    const service = createCopilotService({
      config: { enabled: true, demoMode: false, mode: 'ollama', gemini: { enabled: false } },
      providers: { ollama: provider('ollama'), gemini: provider('gemini') },
      knowledge: () => 'PRODUTO: Gastronomia\nPreço: R$ 899'
    });
    const result = await service.suggest({ messages: [u('Quanto é Gastronomia?'), a('R$ 899 por mês.'), u('muito caro')] });
    assert.ok(seen.systemInstruction.startsWith(COPILOT_SYSTEM_INSTRUCTION));
    assert.ok(seen.systemInstruction.indexOf('BASE DE CONHECIMENTO') < seen.systemInstruction.indexOf('LEITURA DA CONVERSA'));
    assert.match(seen.systemInstruction, /Momento atual: objeção/);
    assert.doesNotMatch(seen.systemInstruction, /não há BASE/, 'com base cadastrada não aparece o aviso de base vazia');
    assert.equal(seen.temperature, 0.5);
    assert.equal(result.text, 'SUGESTÃO DE RESPOSTA: Dá para parcelar em 12x. Quanto fica confortável por mês para você?');
  });

  test('instrução proíbe muletas, pede uma pergunta só e mantém os cinco blocos da tela', () => {
    for (const trecho of ['"entendo"', '"compreendo"', 'UMA pergunta só', 'Nunca pergunte de novo', 'TEMPERATURA:', 'ETAPA:', 'RESUMO:', 'COMO CONDUZIR:', 'SUGESTÃO DE RESPOSTA:', 'não invente cursos, preços', 'elogio genérico']) {
      assert.ok(COPILOT_SYSTEM_INSTRUCTION.includes(trecho), trecho);
    }
  });
});
