import type { AiMessage } from './contracts.js';

// Leitura determinística da conversa, feita antes de chamar a IA.
// Modelos pequenos (como o llama3.2:3b do Ollama local) erram menos quando recebem
// o momento da conversa já apontado: a objeção do cliente, o que o atendente já
// perguntou e como ele costuma abrir as mensagens. Só palavras-chave, sem IA.

export type ObjectionKind =
  | 'preco'
  | 'tempo'
  | 'adiar'
  | 'consultar-alguem'
  | 'concorrencia'
  | 'distancia'
  | 'valor-do-curso'
  | 'inseguranca';

export type ConversationStage =
  | 'primeiro contato'
  | 'entendendo interesse'
  | 'preço e condições'
  | 'horário e local'
  | 'objeção'
  | 'fechamento';

export type ConversationReading = {
  stage: ConversationStage;
  objection: ObjectionKind | null;
  lastCustomerMessage: string;
  customerTurns: number;
  attendantQuestions: string[];
  attendantOpeners: string[];
};

const fold = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const OBJECTIONS: Array<{ kind: ObjectionKind; patterns: RegExp[] }> = [
  { kind: 'preco', patterns: [
    // "cara" sozinho é gíria ("Cara, que legal"); só conta com um qualificador antes.
    /\bcaro\b/,
    /\b(muito|bem|meio|ta|esta|achei|ficou|e|sai|um pouco) (cara|salgad[oa]|puxad[oa])\b/,
    /\b(valor|preco|mensalidade|parcela)s? (ta |esta |e |ficou |sao )?(muito |bem |meio )?(alt[oa]s?|pesad[oa]s?|salgad[oa]s?|puxad[oa]s?)\b/,
    /\bnao (tenho|tenhu|to com|estou com) (condic|dinheiro|grana)/,
    /\b(fora do|nao cabe no) (meu )?orcamento\b/,
    /\bnao (da|consigo) (pra |para )?pagar\b/,
    /\b(mais barat[oa]|tem desconto|algum desconto)\b/
  ] },
  { kind: 'concorrencia', patterns: [
    /\b(outra|outras) (faculdade|instituicao|escola|universidade)s?\b/,
    /\b(la|na|no) (unopar|estacio|anhanguera|uninassau|unifor|unichristus|fametro|uninter|cruzeiro do sul)\b/,
    /\b(ead|online) (e|eh|sai) mais barato\b/,
    /\bvi (um|uma) (curso|faculdade) mais barat/
  ] },
  { kind: 'tempo', patterns: [
    /\bnao (tenho|tenhu|vou ter) tempo\b/,
    /\b(trabalho|trabalhando) (o dia todo|muito|de dia|a noite|em turno|de escala)\b/,
    /\b(rotina|vida) (corrida|puxada|apertada)\b/,
    /\bhorario nao (da|bate|encaixa)\b/
  ] },
  { kind: 'consultar-alguem', patterns: [
    /\b(falar|conversar|ver|decidir) com (meu|minha) (marido|esposa|mulher|namorad[oa]|pai|mae|pais|familia|chefe)\b/,
    /\b(meus pais|minha familia) (que )?(vao|vai) decidir\b/
  ] },
  { kind: 'adiar', patterns: [
    /\bvou (pensar|ver|analisar|avaliar)\b/,
    /\b(deixa|deixar) (pra|para) (depois|outro|o proximo|o ano)\b/,
    /\b(mais pra frente|mais para frente|proximo semestre|ano que vem|outra hora|depois eu (vejo|falo|retorno))\b/,
    /\bagora nao (da|posso|consigo)\b/
  ] },
  { kind: 'distancia', patterns: [
    /\b(muito |fica |e )longe\b/,
    /\b(distancia|transporte|onibus|deslocamento)\b/
  ] },
  { kind: 'valor-do-curso', patterns: [
    /\bvale a pena\b/,
    /\b(reconhecido|autorizado) (pelo )?mec\b/,
    /\b(mercado|emprego) (de trabalho )?(ta|esta) (ruim|dificil|saturado)\b/,
    /\b(o )?diploma (vale|serve)\b/
  ] },
  { kind: 'inseguranca', patterns: [
    /\bnao sei se (consigo|dou conta|vou conseguir|acompanho)\b/,
    /\b(faz|tem) (muito )?tempo (que )?(parei|nao estudo|sai da escola)\b/,
    /\b(tenho|to com|estou com) medo\b/
  ] }
];

const CLOSING = [
  /\b(quero|vou|bora|pode) (fazer|me )?(a )?(matricula|inscricao|matricular|inscrever)\b/,
  /\bcomo (eu )?(faco|faz) (a |pra |para )?(matricula|inscricao|me inscrever|me matricular)\b/,
  /\b(manda|me manda|envia|pode mandar) o (link|boleto|pix|contrato)\b/,
  /\bquais (sao )?os documentos\b/,
  /\bfechado\b|\bvamos fechar\b/
];
const PRICE = [/\b(quanto|valor|preco|mensalidade|parcela|custa|pagamento|bolsa|desconto|financiamento|fies|prouni)\b/];
const SCHEDULE = [/\b(horario|turno|noite|manha|tarde|sabado|endereco|onde fica|local|presencial|ead|online|duracao|quando comeca|inicio das aulas)\b/];
const INTEREST = [/\b(curso|graduacao|pos|tecnico|extensao|faculdade|quero estudar|tenho interesse)\b/];

const matches = (text: string, patterns: RegExp[]) => patterns.some(pattern => pattern.test(text));
// "boa noite" é cumprimento, não pergunta de turno.
const GREETINGS = /\b(bom dia|boa tarde|boa noite|ola|oi|oie|opa|tudo bem|tudo bom|e ai)\b[!,.?]*/g;

export function detectObjection(text: string): ObjectionKind | null {
  const folded = fold(text);
  for (const entry of OBJECTIONS) if (matches(folded, entry.patterns)) return entry.kind;
  return null;
}

function firstWords(text: string, count: number): string {
  return text.trim().split(/\s+/).slice(0, count).join(' ').replace(/[,.!?;:]+$/, '');
}

export function readConversation(messages: AiMessage[]): ConversationReading {
  const customer = messages.filter(message => message.role === 'user');
  const attendant = messages.filter(message => message.role === 'assistant');

  // O cliente costuma mandar várias mensagens curtas seguidas: lê o bloco final inteiro.
  const tail: string[] = [];
  for (let i = messages.length - 1; i >= 0 && messages[i].role === 'user'; i -= 1) tail.unshift(messages[i].content);
  const lastCustomerMessage = (tail.length ? tail : customer.slice(-1).map(message => message.content)).join(' ').trim();

  const objection = detectObjection(lastCustomerMessage);
  const folded = fold(lastCustomerMessage);
  const content = folded.replace(GREETINGS, ' ').trim();
  let stage: ConversationStage;
  if (objection) stage = 'objeção';
  else if (matches(content, CLOSING)) stage = 'fechamento';
  else if (matches(content, PRICE)) stage = 'preço e condições';
  else if (matches(content, SCHEDULE)) stage = 'horário e local';
  else if (customer.length <= 1 && attendant.length === 0) stage = matches(content, INTEREST) ? 'entendendo interesse' : 'primeiro contato';
  else stage = 'entendendo interesse';

  const attendantQuestions = attendant
    .flatMap(message => message.content.split(/(?<=[.!?])\s+/))
    .filter(sentence => sentence.trim().endsWith('?'))
    .map(sentence => sentence.trim().slice(0, 160))
    .slice(-5);

  const attendantOpeners = [...new Set(attendant.map(message => firstWords(message.content, 3)).filter(Boolean))].slice(-4);

  return { stage, objection, lastCustomerMessage: lastCustomerMessage.slice(0, 600), customerTurns: customer.length, attendantQuestions, attendantOpeners };
}

const OBJECTION_PLAYBOOK: Record<ObjectionKind, string> = {
  'preco': 'Objeção de PREÇO. Não peça desculpas pelo valor nem baixe o preço. Mostre o que o cliente ganha (diferenciais, empregabilidade, condições de pagamento, bolsas ou descontos QUE ESTEJAM NA BASE) e traga o valor para o dia a dia (por exemplo, quanto dá por mês ou por aula, só com números da base). Termine com UMA pergunta que revele o objetivo do cliente ou quanto ele consegue investir por mês.',
  'concorrencia': 'Objeção de CONCORRÊNCIA. Não fale mal da outra instituição. Mostre o que é diferente aqui (só diferenciais da base) e pergunte o que o cliente mais valoriza na escolha.',
  'tempo': 'Objeção de TEMPO/ROTINA. Mostre como o curso cabe na rotina (turno, formato, duração que estejam na base) e pergunte como é a rotina dele hoje.',
  'consultar-alguem': 'O cliente quer CONSULTAR ALGUÉM. Respeite e ofereça ajuda para essa conversa (um resumo com valores e condições da base, ou conversar junto). Pergunte o que essa pessoa costuma levar em conta.',
  'adiar': 'O cliente quer ADIAR ("vou pensar"). Descubra o que falta para decidir, com leveza e sem pressão. Se a base tiver prazo, turma ou condição com data, use; se não tiver, não invente urgência.',
  'distancia': 'Objeção de DISTÂNCIA. Use só o que a base diz sobre local, formato e horários, e pergunte de onde o cliente vem ou como ele se desloca.',
  'valor-do-curso': 'Dúvida se o curso VALE A PENA. Responda com fatos da base (reconhecimento, diferenciais, mercado) e pergunte onde o cliente quer chegar com a formação.',
  'inseguranca': 'INSEGURANÇA do cliente ("não sei se consigo"). Acolha com naturalidade, mostre o apoio que a base cita e pergunte o que mais preocupa.'
};

// Sem base não há diferencial para argumentar: o contorno vira descoberta.
const NO_BASE_OBJECTION = 'Há uma objeção, mas sem base cadastrada não existe diferencial para argumentar. Não descreva o curso. Valide em poucas palavras, sem concordar nem pedir desculpas, e faça UMA pergunta que descubra o motivo real (o que ele está comparando, quanto planeja investir, o que mais pesa).';

const STAGE_HINT: Record<ConversationStage, string> = {
  'primeiro contato': 'Cliente acabou de chegar. Responda ao cumprimento de forma breve e faça UMA pergunta aberta para entender o que ele procura. Não apresente curso, horário nem formato ainda.',
  'entendendo interesse': 'Ainda conhecendo o cliente. Responda o que ele disse e aprofunde com UMA pergunta sobre objetivo, momento de vida ou rotina.',
  'preço e condições': 'Cliente perguntou de valores. Responda com o valor exato da base (ou diga que vai confirmar, se não houver) junto com o que está incluso, e faça UMA pergunta que ajude a escolher a melhor condição.',
  'horário e local': 'Cliente perguntou de horário, local ou formato. Responda só com o que está na base e pergunte se isso encaixa na rotina dele.',
  'objeção': '',
  'fechamento': 'Cliente quer avançar. Seja objetivo: diga o próximo passo concreto da matrícula (só o que está na base) e não abra assunto novo.'
};

/** Bloco de contexto para o prompt. Nunca contém dados do cliente além da última mensagem. */
export function readingForPrompt(reading: ConversationReading, options: { hasKnowledge?: boolean } = {}): string {
  const lines = [
    'LEITURA DA CONVERSA (feita pelo CRM, use para decidir a resposta):',
    `- Momento atual: ${reading.stage}.`,
    `- Última fala do cliente: "${reading.lastCustomerMessage}"`
  ];
  const playbook = reading.objection
    ? (options.hasKnowledge ? OBJECTION_PLAYBOOK[reading.objection] : NO_BASE_OBJECTION)
    : STAGE_HINT[reading.stage];
  lines.push(`- O que fazer agora: ${playbook}`);
  if (reading.attendantQuestions.length) {
    lines.push(`- Perguntas que o atendente JÁ FEZ (não repita; use as respostas do cliente a elas): ${reading.attendantQuestions.map(q => `"${q}"`).join(' | ')}`);
  }
  if (reading.attendantOpeners.length) {
    lines.push(`- Começos que o atendente já usou (comece de outro jeito): ${reading.attendantOpeners.map(o => `"${o}"`).join(' | ')}`);
  }
  if (!options.hasKnowledge) {
    // Sem base, o Gemini preenchia com "laboratórios de ponta", "aulas das 19h às 22h"... (teste real de 14/12).
    lines.push('- ATENÇÃO: não há BASE DE CONHECIMENTO cadastrada. Não cite preço, horário, turno, formato, estrutura, laboratório, estágio, parceria, bolsa nem qualquer diferencial que o atendente não tenha escrito nesta conversa. Responda com o que já foi dito e faça uma pergunta; se o cliente pedir uma informação, diga que vai confirmar.');
  }
  return lines.join('\n');
}

// Muletas que deixam a conversa robótica. A instrução já proíbe; isto é a rede de segurança
// para modelos pequenos que insistem em abrir a mensagem com elas.
const LEADING_INTERJECTION = /^(?:(?:entendo|compreendo|entendi|compreendi|perfeito|certo|claro|com certeza|ótima pergunta|excelente pergunta|que bom)(?:\s+(?:perfeitamente|totalmente|completamente|sim))?\s*[!,.;:—–-]+\s*)+/i;
const LEADING_CRUTCH_SENTENCE = /^(?:eu\s+)?(?:entendo|compreendo|entendi|compreendi)\b[^.!?\n]*[.!?]+\s+/i;

export function removeCrutches(reply: string): string {
  let text = reply.trimStart();
  for (let i = 0; i < 3; i += 1) {
    const before = text;
    text = text.replace(LEADING_INTERJECTION, '');
    // Só tira a frase inteira ("Entendo que o valor pesa.") se sobrar mensagem depois dela.
    if (LEADING_CRUTCH_SENTENCE.test(text) && text.replace(LEADING_CRUTCH_SENTENCE, '').trim().length > 20) {
      text = text.replace(LEADING_CRUTCH_SENTENCE, '');
    }
    if (text === before) break;
  }
  text = text.trim();
  if (!text) return reply.trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Aplica removeCrutches só no bloco SUGESTÃO DE RESPOSTA (ou no texto todo, sem blocos). */
export function polishCopilotText(text: string): string {
  const marker = /SUGEST[ÃA]O DE RESPOSTA\s*:/i;
  const match = marker.exec(text);
  if (!match) return removeCrutches(text);
  const head = text.slice(0, match.index + match[0].length);
  const reply = text.slice(match.index + match[0].length);
  const leading = /^\s*/.exec(reply)?.[0] ?? '';
  return head + (leading.includes('\n') ? '\n' : ' ') + removeCrutches(reply);
}
