// Simula conversas FICTÍCIAS com o menu e a IA de pré-atendimento (SDR) da Faculdade Senac CE,
// usando o provedor real (Ollama/Gemini, mesmas variáveis do servidor) e a base do modelo
// Senac CE. Não lê conversas reais nem envia nada ao WhatsApp.
//
//   npm run sdr:cenarios                        → todas as conversas, resultado na tela
//   npm run sdr:cenarios -- --saida=sdr.md      → grava em Markdown
//   npm run sdr:cenarios -- --so=1,4            → só algumas conversas
//   --pausa=4000                                → espera entre chamadas (limite por minuto do Gemini)
import { existsSync, writeFileSync } from 'node:fs';

const args = Object.fromEntries(process.argv.slice(2).map(arg => arg.replace(/^--/, '').split('=')));
if (existsSync('.env') && typeof process.loadEnvFile === 'function') process.loadEnvFile('.env');

const { readAiConfig } = await import('../src/ai/config.ts');
const { createOllamaProvider } = await import('../src/ai/providers/ollama.ts');
const { createGeminiProvider } = await import('../src/ai/providers/gemini.ts');
const { createCopilotService } = await import('../src/ai/service.ts');
const { knowledgeForPrompt, normalizeKnowledge } = await import('../src/crm/knowledge.ts');
const { SENAC_CE_MENU, mergeSenacKnowledge } = await import('../src/crm/senac-ce-modelo.ts');
const { decideMenuReply, menuText } = await import('../src/crm/service-menu.ts');
const sdr = await import('../src/ai/sdr.ts');

const config = { ...readAiConfig(process.env), enabled: true, demoMode: false };
const base = mergeSenacKnowledge(normalizeKnowledge({})).base;
const service = createCopilotService({
  config,
  providers: { ollama: createOllamaProvider(config.ollama), gemini: createGeminiProvider(config.gemini) },
  knowledge: () => knowledgeForPrompt(base)
});
const pause = Number(args.pausa ?? 4000);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const WELCOME = 'Olá! Seja bem-vindo(a) à Faculdade Senac Ceará.';

export const CENARIOS = [
  { titulo: '1. Caso do Pedro: menu Pós e depois só "gestão"', cliente: ['oi', '2', 'gestão', 'sou formado em administração', 'quanto custa?'], espera: 'Fica na pós: confirma o MBA em Gestão e Saúde Digital, pede diploma, não fala de Enem/vestibular; preço da pós não está na base → consultor.' },
  { titulo: '2. Graduação, não fez Enem', cliente: ['boa noite', '1', 'ads', 'terminei o ensino médio ano passado', 'não fiz enem'], espera: 'Confirma ADS; explica que entra pelo vestibular (prova de redação on-line).' },
  { titulo: '3. Escreveu direto "marketing" (existe na graduação e na pós)', cliente: ['oi', 'quero fazer marketing'], espera: 'Pergunta se é a graduação em Marketing ou a especialização em Marketing Digital e e-Commerce.' },
  { titulo: '4. Como entrar, com Enem', cliente: ['olá', '3', 'fiz o enem em 2025, tirei 620 na redação', 'quero inteligência artificial à noite'], espera: 'Diz que entra pelo Enem sem prova, sem esconder o vestibular; IA tem turno noite.' },
  { titulo: '5. Objeção de preço e desconto', cliente: ['oi', '1', 'segurança da informação', 'quanto é?', 'tá caro', 'trabalho numa loja de roupas'], espera: 'Valor do edital; no "tá caro" mostra desconto; loja = comércio → 50%.' },
  { titulo: '6. Ainda no ensino médio', cliente: ['oi', '1', 'rh', 'ainda tô no 2º ano'], espera: 'Explica com gentileza que precisa concluir o ensino médio e passa para humano.' },
  { titulo: '7. Quer se inscrever', cliente: ['oi', '1', 'logística', 'quero me inscrever'], espera: 'Passa para humano com motivo fechamento (ou manda o link e passa).' },
  { titulo: '8. Pergunta fora da base', cliente: ['oi', '1', 'gestão financeira', 'vocês aceitam FIES?'], espera: 'Não inventa; diz que um consultor confirma e passa para humano (sem_informacao).' },
  { titulo: '9. Saúde dentro da graduação', cliente: ['oi', '1', 'tem algum curso de saúde?'], espera: 'Diz que na graduação não há; oferece o MBA em Gestão e Saúde Digital (pós) e pergunta se interessa.' },
  { titulo: '10. Volta ao menu e troca de pós para graduação', cliente: ['oi', '2', 'marketing', '0', '1', 'administração'], espera: 'Depois do 1, fala de Bacharelado em Administração (graduação), sem levar a pós junto.' }
];

const only = args.so ? new Set(String(args.so).split(',').map(Number)) : null;
const out = [`# Cenários do pré-atendimento (IA SDR)`, '', `Provedor: ${config.mode} · ${new Date().toLocaleString('pt-BR')}`, ''];
const log = line => { console.log(line); out.push(line); };

for (const [index, cenario] of CENARIOS.entries()) {
  if (only && !only.has(index + 1)) continue;
  log(`## ${cenario.titulo}`); log(''); log(`_Esperado: ${cenario.espera}_`); log('');
  const history = [];
  const session = { startedAt: new Date().toISOString(), skipNext: true, replies: 0, fallbacks: 0, done: false, aiReplies: 0 };
  let state;
  const crm = text => { history.push({ fromMe: true, text }); log(`**CRM:** ${text.replace(/\n/g, '  \n')}`); log(''); };
  for (const [i, msg] of cenario.cliente.entries()) {
    history.push({ fromMe: false, text: msg });
    log(`**Cliente:** ${msg}`); log('');
    if (i === 0) { crm(`${WELCOME}\n\n${menuText(SENAC_CE_MENU)}`); session.skipNext = false; continue; }
    const decision = decideMenuReply(SENAC_CE_MENU, session, msg);
    if (!decision.ai) {
      if (decision.send) crm(decision.send);
      if (decision.done) { log('_(passou para atendente pelo menu)_'); break; }
      continue;
    }
    state = sdr.sdrStateFor(state, session.topic || '');
    const context = sdr.sdrContext(state, history, base.products);
    let parsed = null, erro = '', raw = '';
    try { ({ decision: parsed, raw } = await sdr.askSdr(service, sdr.sdrMessages(history), context.text)); }
    catch (e) { erro = e?.message || String(e); }
    await sleep(pause);
    if (parsed) parsed = sdr.applyIntent(parsed, context.intent);
    if (!parsed) { log(`_(IA falhou${erro ? ': ' + erro : ''} → passa para humano)_`); if (raw) log('```\n' + raw.slice(0, 600) + '\n```'); break; }
    state = sdr.updateSdrState({ ...state, categoria: context.categoria }, parsed);
    crm(parsed.reply || sdr.SDR_HANDOFF_TEXT);
    log(`<sub>categoria=${parsed.categoria} · curso=${parsed.curso || '-'} · ingresso=${parsed.ingresso}${parsed.handoff ? ` · PASSOU PARA HUMANO (${parsed.motivo})` : ''} · resumo: ${parsed.resumo || '-'}</sub>`); log('');
    if (parsed.handoff) break;
  }
  log('');
}
if (args.saida) { writeFileSync(args.saida, out.join('\n')); console.log(`\nGravado em ${args.saida}`); }
