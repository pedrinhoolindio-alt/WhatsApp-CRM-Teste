// Gera sugestões do Copiloto para conversas FICTÍCIAS, para comparar o tom da IA.
// Usa o provedor configurado (Ollama/Gemini, mesmas variáveis do servidor) e a base de
// conhecimento em data/knowledge.json. Não lê conversas reais nem envia nada ao WhatsApp.
//
//   npm run copilot:exemplos                 → usa o código deste diretório
//   npm run copilot:exemplos -- --codigo=../outra-pasta   → usa o src/ai de outra cópia (ex.: versão anterior)
//   --saida=arquivo.md                       → grava o resultado em Markdown
//   --base=ficticia                          → usa uma base de exemplo (Gastronomia) em vez de data/knowledge.json
//   --base=vazia                             → roda sem base nenhuma
//   --pausa=5000                             → espera entre conversas, em ms (limite por minuto do Gemini)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = Object.fromEntries(process.argv.slice(2).map(arg => arg.replace(/^--/, '').split('=')));
const codeRoot = resolve(args.codigo || '.');
const dataDir = resolve(process.env.CRM_DATA_DIR || 'data');
if (existsSync('.env') && typeof process.loadEnvFile === 'function') process.loadEnvFile('.env');

const load = path => import(pathToFileURL(resolve(codeRoot, path)).href);
const { readAiConfig } = await load('src/ai/config.ts');
const { createOllamaProvider } = await load('src/ai/providers/ollama.ts');
const { createGeminiProvider } = await load('src/ai/providers/gemini.ts');
const { createCopilotService } = await load('src/ai/service.ts');
const { knowledgeForPrompt, normalizeKnowledge } = await load('src/crm/knowledge.ts');

const config = { ...readAiConfig(process.env), enabled: true, demoMode: false };
const knowledgeFile = resolve(dataDir, 'knowledge.json');
const BASE_FICTICIA = {
  notes: 'Instituição fictícia usada só para teste do Copiloto.',
  products: [{
    name: 'Gastronomia', type: 'Curso',
    description: 'Graduação tecnológica em Gastronomia, presencial.',
    price: 'R$ 899 por mês',
    conditions: 'Matrícula de R$ 99. Mensalidade no boleto ou cartão. 15% de desconto para pagamento até o dia 5.',
    details: '2 anos (4 semestres). Turno noite, segunda a quinta, 19h às 22h.',
    audience: 'Quem quer trabalhar em cozinha profissional ou abrir o próprio negócio de alimentação.',
    differentials: 'Aulas práticas em cozinha profissional desde o 1º semestre. Disciplina de gestão de negócios de alimentação. Feira gastronômica semestral aberta ao público.',
    objections: 'Caro: com o desconto até o dia 5 fica cerca de R$ 764; comparar com o custo de cursos livres avulsos. Sem tempo: turno noite, 4 dias por semana.'
  }]
};
const knowledge = normalizeKnowledge(
  args.base === 'ficticia' ? BASE_FICTICIA
    : args.base === 'vazia' ? {}
      : existsSync(knowledgeFile) ? JSON.parse(readFileSync(knowledgeFile, 'utf8')) : {}
);
const product = knowledge.products.find(item => item.active) ?? { name: 'Gastronomia', price: 'R$ 899 por mês' };
const curso = product.name;
const preco = product.price || 'o valor que está no site';

const u = content => ({ role: 'user', content });
const a = content => ({ role: 'assistant', content });

const CONVERSAS = [
  { titulo: '1. Primeiro contato', mensagens: [u('boa noite')] },
  { titulo: '2. Cliente acha caro', mensagens: [
    u(`Oi, queria saber do curso de ${curso}`),
    a('Oi! Que bom que chamou. Seria sua primeira graduação?'),
    u('sim, primeira'),
    u('quanto é?'),
    a(`A mensalidade de ${curso} é ${preco}.`),
    u('nossa, tá caro')
  ] },
  { titulo: '3. Conversa evolui depois da objeção (cliente respondeu a pergunta)', mensagens: [
    u(`Oi, queria saber do curso de ${curso}`),
    a('Oi! Que bom que chamou. Seria sua primeira graduação?'),
    u('sim, primeira'),
    u('quanto é?'),
    a(`A mensalidade de ${curso} é ${preco}.`),
    u('nossa, tá caro'),
    a('Faz sentido olhar com calma. Antes de falar de valor: o que você quer conquistar com essa formação?'),
    u('quero abrir meu próprio negócio, mas trabalho o dia todo')
  ] },
  { titulo: '4. "Vou pensar"', mensagens: [
    u(`Tenho interesse em ${curso}`),
    a('Show! Você pretende estudar em qual turno?'),
    u('noite'),
    a(`Temos turma à noite. A mensalidade é ${preco}. Quer que eu te explique como funciona a matrícula?`),
    u('vou pensar e te falo')
  ] },
  { titulo: '5. Outra faculdade mais barata', mensagens: [
    u(`quanto custa ${curso}?`),
    a(`A mensalidade é ${preco}.`),
    u('na outra faculdade é mais barato')
  ] }
];

// Guarda o motivo da última falha (só a mensagem, ex.: "HTTP 429"), que o serviço esconde de propósito.
let lastError = '';
const traced = provider => ({
  name: provider.name, model: provider.model,
  isAvailable: signal => provider.isAvailable(signal),
  async generate(request, signal) {
    try { return await provider.generate(request, signal); } catch (error) { lastError = `${provider.name}: ${error instanceof Error ? error.message : String(error)}`; throw error; }
  }
});
const pause = Number(args.pausa ?? 5000);
const sleep = ms => new Promise(done => setTimeout(done, ms));

const service = createCopilotService({
  config,
  providers: { ollama: traced(createOllamaProvider(config.ollama)), gemini: traced(createGeminiProvider(config.gemini)) },
  knowledge: () => knowledgeForPrompt(knowledge)
});

const quem = role => (role === 'user' ? 'Cliente' : 'Atendente');
const out = [`# Exemplos do Copiloto (código: ${codeRoot})`, '', `Curso usado: ${curso} · base com ${knowledge.products.length} produto(s)`, ''];
for (const conversa of CONVERSAS) {
  out.push(`## ${conversa.titulo}`, '', ...conversa.mensagens.map(m => `> **${quem(m.role)}:** ${m.content}  `), '');
  if (conversa !== CONVERSAS[0]) await sleep(pause); // evita o limite por minuto do Gemini gratuito
  lastError = '';
  try {
    const result = await service.suggest({ messages: conversa.mensagens });
    out.push(`_${result.provider} · ${result.model}_`, '', '```', result.text, '```', '');
  } catch (error) {
    out.push(`Erro: ${error instanceof Error ? error.message : String(error)}${lastError ? ` (motivo: ${lastError})` : ''}`, '');
  }
}
const markdown = out.join('\n');
if (args.saida) writeFileSync(resolve(args.saida), markdown, 'utf8');
console.log(markdown);
