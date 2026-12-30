// Testes integrados da camada Multi-App (Quasar Studio + CRM WhatsApp + Mercado Pago):
// - Fluxo completo de teste grátis de 3 dias + 1 vídeo narrado + validação OTP por e-mail
// - Isolamento rigoroso de clientes pertencentes a revendedores (nunca cobra nem oferece PIX do dono)
// - Fluxo de assinatura de planos (P1 R$ 29,90 / P2 R$ 49,90 / P3 R$ 69,90) e créditos de revenda (P1 R$ 10 / P2 R$ 15 / P3 R$ 25, sempre lidos do Studio)
// - Webhook servidor ↔ servidor com autenticação X-Quasar-Crm-Key e idempotência
// - Agendador de disparos automáticos com deduplicação
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import http from 'node:http';
import { AppRegistry } from '../src/apps/registry.js';
import { createQuasarStudioConnector } from '../src/apps/quasar-studio.js';
import { AppFlowEngine } from '../src/apps/flow-engine.js';
import { AppInboxManager } from '../src/apps/inbox-manager.js';
import { AppReminderScheduler, classifyReminderStage, classifyResellerCreditAlerts } from '../src/apps/reminder-scheduler.js';
import { appRoutes } from '../src/apps/routes.js';

function tempFile(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-apps-test-'));
  return path.join(dir, name);
}

function makeMockQuasarFetch(handlers) {
  return async (url, init) => {
    const fn = String(url).includes('/mercado-pago') ? 'mercado-pago' : 'clientes';
    const body = JSON.parse(String(init?.body ?? '{}'));
    const key = init?.headers?.['X-Quasar-Crm-Key'] ?? init?.headers?.['x-quasar-crm-key'];
    const result = await handlers({ fn, body, key });
    const status = result.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      async json() { return result.data ?? {}; }
    };
  };
}

test('fluxo completo de teste grátis (3 dias + 1 vídeo narrado) com validação OTP por e-mail', async () => {
  const sent = [];
  const calls = [];
  const connector = createQuasarStudioConnector({
    supabaseUrl: 'https://fake.supabase.co',
    apiKey: 'segredo-crm-123',
    fetchImpl: makeMockQuasarFetch(({ body }) => {
      calls.push(body);
      if (body.acao === 'crm_consultar') return { data: { encontrado: false, ja_testou: false } };
      if (body.acao === 'crm_enviar_codigo') return { data: { enviado: true, expira_em: '2026-12-27T12:00:00Z' } };
      if (body.acao === 'crm_confirmar_teste') {
        if (body.codigo === '000000') {
          return { status: 400, data: { erro: 'Código incorreto.', motivo: 'codigo_errado' } };
        }
        return {
          data: {
            id: '11111111-1111-1111-1111-111111111111',
            codigo_convite: 'abc123',
            link_acesso: 'https://quasar-studio.pedrinhoolindio.workers.dev/entrar/#convite=abc123',
            vence_em: '2026-12-30T12:00:00Z',
            teste_dias: 3,
            teste_narrados: 1
          }
        };
      }
      return { status: 400, data: { erro: 'acao inesperada' } };
    })
  });

  const engine = new AppFlowEngine({
    enabled: true,
    registry: new AppRegistry([connector]),
    stateFile: tempFile('flows.json'),
    sendText: async (m) => { sent.push(m); return true; }
  });

  const chat = { conversationId: '5585999887766@s.whatsapp.net', phone: '5585999887766' };

  // 1) Mensagem comum não dispara fluxo
  const ignored = await engine.handleIncomingText({ ...chat, text: 'Bom dia tudo bem?' });
  assert.equal(ignored.handled, false);
  assert.equal(sent.length, 0);

  // 2) Pedido de teste do Quasar Studio
  const r1 = await engine.handleIncomingText({ ...chat, text: 'Quero testar o Quasar Studio' });
  assert.equal(r1.handled, true);
  assert.match(sent.at(-1).text, /teste grátis de 3 dias/i);
  assert.match(sent.at(-1).text, /nome completo/i);

  // 3) Envia nome
  await engine.handleIncomingText({ ...chat, text: 'Carlos Eduardo' });
  assert.match(sent.at(-1).text, /e-mail/i);

  // 4) Envia e-mail -> dispara OTP de 6 dígitos
  await engine.handleIncomingText({ ...chat, text: 'carlos@exemplo.com.br' });
  assert.match(sent.at(-1).text, /código de 6 dígitos/i);
  assert.equal(calls.at(-1).acao, 'crm_enviar_codigo');
  assert.equal(calls.at(-1).fone, '85999887766');

  // 5) Código errado permite tentar de novo sem perder a sessão
  await engine.handleIncomingText({ ...chat, text: '000000' });
  assert.match(sent.at(-1).text, /Código incorreto/i);

  // 6) Código certo libera teste de 3 dias + envia link único
  await engine.handleIncomingText({ ...chat, text: '654321' });
  assert.match(sent.at(-1).text, /teste grátis de 3 dias está liberado/i);
  assert.match(sent.at(-1).text, /#convite=abc123/);
  assert.match(sent.at(-1).text, /1 vídeo com narração/i);
});

test('cliente pertencente a um revendedor nunca recebe cobrança ou PIX do dono', async () => {
  const sent = [];
  let pixCalled = false;
  const connector = createQuasarStudioConnector({
    supabaseUrl: 'https://fake.supabase.co',
    apiKey: 'segredo-crm-123',
    fetchImpl: makeMockQuasarFetch(({ fn, body }) => {
      if (fn === 'mercado-pago') { pixCalled = true; return { data: {} }; }
      if (body.acao === 'crm_consultar') {
        return {
          data: {
            encontrado: true,
            ja_testou: true,
            cliente: {
              id: '22222222-2222-2222-2222-222222222222',
              nome: 'João da Revenda',
              email: 'joao@revenda.com',
              fone: '85988776655',
              ativo: true,
              revendedor: false,
              eh_direto: false,
              revendedor_pai: 'Lucas Parceiro',
              plano: 'video',
              vence_em: '2026-12-30T00:00:00Z',
              creditos: 0,
              teste_videos: 0,
              senha_criada: true,
              ultimo_acesso: null,
              link_ate: null,
              situacao: 'ativo'
            }
          }
        };
      }
      return { data: {} };
    })
  });

  const engine = new AppFlowEngine({
    enabled: true,
    registry: new AppRegistry([connector]),
    stateFile: tempFile('flows-revenda.json'),
    sendText: async (m) => { sent.push(m); return true; }
  });

  await engine.handleIncomingText({ conversationId: '5585988776655@s.whatsapp.net', phone: '5585988776655', text: 'Quero renovar Quasar' });
  assert.equal(pixCalled, false);
  assert.match(sent[0].text, /Lucas Parceiro/);
  assert.doesNotMatch(sent[0].text, /PIX/i);
});

test('cliente direto escolhe plano P2 (R$ 49,90); revenda exige cadastro pelo Pedro, mensalidade ativa e aceite ACEITO da política', async () => {
  const sent = [];
  const mpCalls = [];
  const policyCalls = [];
  let catalogo = { precos_creditos_centavos: { imagem: 1000, video: 1500, narracao: 2500 }, creditos_minimo_compra: 10, creditos_validade_dias: 90 };
  let currentClient = {
    id: '33333333-3333-3333-3333-333333333333',
    nome: 'Mariana Direta',
    email: 'mariana@direta.com',
    fone: '85991112233',
    ativo: true,
    revendedor: false,
    eh_direto: true,
    revendedor_pai: null,
    plano: 'teste',
    vence_em: '2026-12-26T00:00:00Z',
    creditos: 0,
    mensalidade_em_dia: false,
    politica_aceita: false,
    planos_revenda: ['imagem'],
    teste_videos: 1,
    senha_criada: true,
    ultimo_acesso: null,
    link_ate: null,
    situacao: 'vencido'
  };

  const connector = createQuasarStudioConnector({
    supabaseUrl: 'https://fake.supabase.co',
    apiKey: 'segredo-crm-123',
    fetchImpl: makeMockQuasarFetch(({ fn, body }) => {
      if (body.acao === 'crm_consultar') {
        return { data: { encontrado: true, ja_testou: true, cliente: currentClient } };
      }
      if (body.acao === 'crm_catalogo') return { data: catalogo };
      if (body.acao === 'crm_aceitar_politica') {
        policyCalls.push(body);
        currentClient = { ...currentClient, politica_aceita: true, politica_versao: '1.0' };
        return { data: { id: currentClient.id, politica_versao: '1.0', politica_aceita_em: '2026-12-27T12:40:00Z' } };
      }
      if (fn === 'mercado-pago' && body.acao === 'criar_pix') {
        mpCalls.push(body);
        const unit = body.plano === 'video' ? 1500 : body.plano === 'narracao' ? 2500 : 1000;
        const valor = body.tipo === 'creditos' ? body.creditos * unit : 4990;
        return {
          data: {
            pagamento_id: 'mp-999',
            status: 'pending',
            valor_centavos: valor,
            descricao: body.tipo === 'creditos' ? `${body.creditos} créditos ${body.plano}` : 'Plano Vídeo (P2)',
            pix_copia_cola: '00020101021226890014br.gov.bcb.pix-mock',
            qr_base64: null,
            ticket_url: null,
            expira_em: '2026-12-27T12:30:00Z'
          }
        };
      }
      return { data: {} };
    })
  });

  const policyLogFile = tempFile('policy-acceptances.json');
  const engine = new AppFlowEngine({
    enabled: true,
    registry: new AppRegistry([connector]),
    stateFile: tempFile('flows-pix.json'),
    policyLogFile,
    sendText: async (m) => { sent.push(m); return true; }
  });

  const chat = { conversationId: '5585991112233@s.whatsapp.net', phone: '5585991112233' };

  // 1) Cliente comum assina plano P2 (R$ 49,90)
  await engine.handleIncomingText({ ...chat, text: 'Assinar Quasar' });
  await engine.handleIncomingText({ ...chat, text: '2' });
  assert.equal(mpCalls[0].tipo, 'plano');
  assert.equal(mpCalls[0].plano, 'video');
  assert.match(sent.at(-1).text, /49,90/);

  // 2) Cliente comum (não cadastrado como revendedor pelo Pedro) é barrado ao pedir créditos
  await engine.handleIncomingText({ ...chat, text: 'Revenda Quasar' });
  assert.match(sent.at(-1).text, /exclusiva para revendedores cadastrados diretamente pela \*Quasar IA\*/i);
  assert.equal(mpCalls.length, 1);

  // 3) Revendedor cadastrado pelo Pedro, mas com mensalidade vencida -> bloqueia compra de tokens e oferece renovar mensalidade
  currentClient = { ...currentClient, revendedor: true, mensalidade_em_dia: false, politica_aceita: false };
  await engine.handleIncomingText({ ...chat, text: 'Revenda Quasar' });
  assert.match(sent.at(-1).text, /mensalidade pessoal precisa estar em dia/i);
  await engine.handleIncomingText({ ...chat, text: 'sair' });

  // 4) Revendedor com mensalidade ativa mas sem aceite -> envia Política v1.0, exige ACEITO, registra e gera PIX de P2 (R$ 15/crédito)
  currentClient = { ...currentClient, revendedor: true, plano: 'imagem', situacao: 'ativo', mensalidade_em_dia: true, politica_aceita: false, planos_revenda: ['imagem', 'video'] };
  await engine.handleIncomingText({ ...chat, text: 'Revenda Quasar' });
  assert.match(sent.at(-1).text, /Política de Uso — Revendedores Quasar IA/i);
  await engine.handleIncomingText({ ...chat, text: 'sim' });
  assert.match(sent.at(-1).text, /responda exatamente \*ACEITO\*/i);
  assert.match(sent.at(-2).text, /mínima de 10 tokens.*validade de 90 dias.*sem devolução nem reembolso/i);
  await engine.handleIncomingText({ ...chat, text: 'ACEITO' });
  assert.equal(policyCalls.length, 1);
  const log = JSON.parse(fs.readFileSync(policyLogFile, 'utf8'));
  assert.equal(log.length, 1);
  assert.equal(log[0].version, '1.0');
  assert.match(sent.at(-1).text, /P2 · Vídeo/);

  // Escolhe crédito P2 (2), tenta comprar 5 (recusa por compra mínima de 10) e depois compra 10 créditos = R$ 150,00
  await engine.handleIncomingText({ ...chat, text: '2' });
  await engine.handleIncomingText({ ...chat, text: '5' });
  assert.match(sent.at(-1).text, /mínima.*10/i);
  assert.equal(mpCalls.length, 1);

  await engine.handleIncomingText({ ...chat, text: '10' });
  assert.equal(mpCalls[1].tipo, 'creditos');
  assert.equal(mpCalls[1].plano, 'video');
  assert.equal(mpCalls[1].creditos, 10);
  assert.match(sent.at(-1).text, /150,00/);

  // 5) O preço vem do Studio na hora: P3 liberado aparece a R$ 25; sem preço no Studio, o crédito não é oferecido
  currentClient = { ...currentClient, planos_revenda: ['imagem', 'narracao'] };
  await engine.handleIncomingText({ ...chat, text: 'Créditos Quasar' });
  assert.match(sent.at(-1).text, /P1 · Imagem\* — \*R\$\s10,00/);
  assert.match(sent.at(-1).text, /P3 · Narração\* — \*R\$\s25,00/);
  assert.doesNotMatch(sent.at(-1).text, /P2/);
  await engine.handleIncomingText({ ...chat, text: '2' });
  assert.match(sent.at(-1).text, /P3 · Narração/, 'plano não liberado repete o menu');
  await engine.handleIncomingText({ ...chat, text: 'sair' });
  assert.doesNotMatch(sent.at(-1).text, /chamei um atendente/i, 'sair não promete atendente');
  catalogo = { precos_creditos_centavos: null };
  await engine.handleIncomingText({ ...chat, text: 'Créditos Quasar' });
  assert.match(sent.at(-1).text, /ainda não está aberta/i);
  assert.equal(mpCalls.length, 2);
});

test('"já paguei" de quem não é cliente direto do Studio, ou sem cobrança, fica quieto', async () => {
  const sent = [];
  let consulta = { encontrado: false, ja_testou: false };
  let situacao = 'nenhuma';
  let fora = false;
  const connector = createQuasarStudioConnector({
    supabaseUrl: 'https://fake.supabase.co',
    apiKey: 'segredo-crm-123',
    fetchImpl: makeMockQuasarFetch(({ body }) => {
      if (fora) return { status: 500, data: {} };
      if (body.acao === 'ja_paguei') return { data: { situacao } };
      return { data: consulta };
    })
  });
  const engine = new AppFlowEngine({
    enabled: true,
    registry: new AppRegistry([connector]),
    stateFile: tempFile('flows-quieto.json'),
    sendText: async (m) => { sent.push(m); return true; }
  });
  const dizer = async (text) => (await engine.handleIncomingText({ conversationId: '5585990001111@s.whatsapp.net', phone: '5585990001111', text })).handled;
  const cliente = { id: 'c1', nome: 'Ana', eh_direto: true, ativo: true, plano: 'imagem', vence_em: null, situacao: 'ativo', teste_videos: 0, creditos: 0 };

  assert.equal(await dizer('Já paguei'), false);
  assert.equal(await dizer('Oi, já paguei a mensalidade ontem'), false);
  consulta = { encontrado: true, ja_testou: true, cliente: { ...cliente, eh_direto: false } };
  assert.equal(await dizer('Já paguei'), false);
  consulta = { encontrado: true, ja_testou: true, cliente };
  assert.equal(await dizer('Já paguei'), false);
  fora = true;
  assert.equal(await dizer('Já paguei'), false);
  fora = false;
  assert.equal(sent.length, 0);

  situacao = 'aberta';
  assert.equal(await dizer('Já paguei'), true);
  assert.match(sent.at(-1).text, /ainda aparece pendente/i);
  situacao = 'nenhuma';
  assert.equal(await dizer('Já paguei o Quasar Studio'), true);
  assert.match(sent.at(-1).text, /Não encontrei nenhuma cobrança/i);
});

test('fluxo WhatsApp minimalista Quasar: saudação com nome, 4 opções, Parceiro Quasar, Quasar Play (streaming) e handoff automático', async () => {
  const sent = [];
  const handoffs = [];
  const mpCalls = [];
  let lookupMode = 'novo';
  const connector = createQuasarStudioConnector({
    supabaseUrl: 'https://fake.supabase.co',
    apiKey: 'segredo-crm-123',
    fetchImpl: makeMockQuasarFetch(({ fn, body }) => {
      if (body.acao === 'crm_consultar') {
        if (lookupMode === 'parceiro') {
          return {
            data: {
              encontrado: true,
              ja_testou: true,
              cliente: {
                id: 'parceiro-1',
                nome: 'Pedro Alves',
                email: 'pedro@quasar.ia',
                fone: '85999112233',
                ativo: true,
                revendedor: true,
                eh_direto: true,
                revendedor_pai: null,
                plano: 'narracao',
                vence_em: '2027-01-30T00:00:00Z',
                creditos: 15,
                teste_videos: 1,
                senha_criada: true,
                ultimo_acesso: null,
                link_ate: null,
                situacao: 'ativo',
                mensalidade_em_dia: true,
                politica_aceita: true,
                planos_revenda: ['imagem', 'video']
              }
            }
          };
        }
        return { data: { encontrado: false, ja_testou: false } };
      }
      if (body.acao === 'crm_link') {
        return { data: { id: 'parceiro-1', codigo_convite: 'tok1', link_acesso: 'https://quasar-studio.workers.dev/entrar/#convite=tok1' } };
      }
      if (fn === 'mercado-pago' && body.acao === 'criar_pix') {
        mpCalls.push(body);
        return {
          data: {
            pagamento_id: 'mp-play-1',
            status: 'pending',
            valor_centavos: 2990,
            descricao: 'Plano Imagem (P1)',
            pix_copia_cola: '000201010212-pix-renovacao',
            qr_base64: null,
            ticket_url: null,
            expira_em: '2026-12-31T12:00:00Z'
          }
        };
      }
      return { data: {} };
    })
  });

  const engine = new AppFlowEngine({
    enabled: true,
    registry: new AppRegistry([connector]),
    stateFile: tempFile('flows-minimalista.json'),
    sendText: async (m) => { sent.push(m); return true; },
    onHumanHandoff: (info) => { handoffs.push(info); }
  });

  // 1) Novo lead recebe menu minimalista com saudação pelo nome, 4 opções, protocolo e sem "Já sou cliente"
  const lead = { conversationId: '5585999000001@s.whatsapp.net', phone: '5585999000001', contactName: 'Pedro Henrique' };
  await engine.handleIncomingText({ ...lead, text: 'Quasar' });
  const menu = sent.at(-1).text;
  assert.match(menu, /^Olá, Pedro! Como posso te ajudar\?/);
  assert.match(menu, /1 Quero conhecer o Quasar Studio/);
  assert.match(menu, /2 Quero fazer teste grátis/);
  assert.match(menu, /3 Parceiro Quasar/);
  assert.match(menu, /4 Quasar Play \(streaming\)/);
  assert.match(menu, /Responda com o número da opção\./);
  assert.match(menu, /Protocolo: \d{4}-000001/);
  assert.doesNotMatch(menu, /Já sou cliente/i);

  // 2) Opção 1 (Quero conhecer) apresenta resumo e planos, e 0 volta ao menu
  await engine.handleIncomingText({ ...lead, text: '1' });
  assert.match(sent.at(-1).text, /P1 Imagem: R\$ 29,90/);
  assert.match(sent.at(-1).text, /teste grátis de 3 dias/i);
  await engine.handleIncomingText({ ...lead, text: '0' });
  assert.match(sent.at(-1).text, /1 Quero conhecer o Quasar Studio/);

  // 3) Opção 4 (Quasar Play streaming): nunca escreve "Só cliente final" nem "sem parceiro"; Conhecer/Assinar/Suporte vão para humano
  await engine.handleIncomingText({ ...lead, text: '4' });
  const playMenu = sent.at(-1).text;
  assert.match(playMenu, /Quasar Play \(streaming\)/);
  assert.match(playMenu, /1 Conhecer/);
  assert.match(playMenu, /2 Assinar/);
  assert.match(playMenu, /3 Renovar assinatura/);
  assert.match(playMenu, /4 Suporte/);
  assert.doesNotMatch(playMenu, /só cliente final|so cliente final|sem parceiro/i);

  await engine.handleIncomingText({ ...lead, text: '1' });
  assert.equal(handoffs.length, 1);
  assert.match(handoffs[0].reason, /Quasar Play \(streaming\) — Conhecer/);

  // 4) Parceiro Quasar: saldo, regras e Quasar Play -> 3 Renovar assinatura via Mercado Pago
  lookupMode = 'parceiro';
  const parceiro = { conversationId: '5585999112233@s.whatsapp.net', phone: '5585999112233', contactName: 'Pedro Alves' };
  await engine.handleIncomingText({ ...parceiro, text: 'Parceiro Quasar' });
  assert.match(sent.at(-1).text, /1 Comprar créditos/);
  assert.match(sent.at(-1).text, /2 Cadastrar cliente/);
  assert.match(sent.at(-1).text, /3 Ver meu saldo/);
  assert.match(sent.at(-1).text, /4 Regras da revenda/);

  await engine.handleIncomingText({ ...parceiro, text: '3' });
  assert.match(sent.at(-1).text, /Saldo de créditos: \*15\*/);

  await engine.handleIncomingText({ ...parceiro, text: '4' });
  assert.match(sent.at(-1).text, /Compra mínima de 10 créditos/);

  await engine.handleIncomingText({ ...parceiro, text: '0' });
  await engine.handleIncomingText({ ...parceiro, text: '4' }); // Quasar Play (streaming)
  await engine.handleIncomingText({ ...parceiro, text: '3' }); // Renovar assinatura -> Mercado Pago
  assert.match(sent.at(-1).text, /Mercado Pago/i);
  await engine.handleIncomingText({ ...parceiro, text: '1' }); // P1
  assert.equal(mpCalls.length, 1);
  assert.match(sent.at(-1).text, /000201010212-pix-renovacao/);

  // 5) Fluxo travado (2 respostas inválidas seguidas) chama atendimento humano automaticamente
  const travado = { conversationId: '5585999000099@s.whatsapp.net', phone: '5585999000099', contactName: 'Lucas' };
  await engine.handleIncomingText({ ...travado, text: 'Quasar' });
  await engine.handleIncomingText({ ...travado, text: 'abc' });
  assert.equal(handoffs.length, 1);
  await engine.handleIncomingText({ ...travado, text: 'xyz' });
  assert.equal(handoffs.length, 2);
  assert.match(handoffs[1].reason, /Fluxo travado/i);

  // Garantia global: nenhuma mensagem enviada ao cliente menciona "Só cliente final" ou "sem parceiro"
  for (const msg of sent) {
    assert.doesNotMatch(msg.text, /só cliente final|so cliente final|sem parceiro/i);
  }
});

test('agendador de disparos e webhook Mercado Pago validam chave e deduplicam envios', async () => {
  const sent = [];
  const connector = createQuasarStudioConnector({
    supabaseUrl: 'https://fake.supabase.co',
    apiKey: 'chave-super-secreta',
    fetchImpl: makeMockQuasarFetch(({ body }) => {
      if (body.acao === 'crm_avisos') {
        return {
          data: {
            clientes: [
              { id: 'c1', nome: 'Ana Teste', email: 'ana@x.com', fone: '85999001122', plano: 'teste', revendedor: false, vence_em: '2026-12-28T12:00:00Z', teste_videos: 0, dias_restantes: 1 },
              { id: 'c2', nome: 'Bruno Expirado', email: 'bruno@x.com', fone: '85999003344', plano: 'teste', revendedor: false, vence_em: '2026-12-27T00:00:00Z', teste_videos: 1, dias_restantes: 0 }
            ]
          }
        };
      }
      return { data: {} };
    })
  });

  const registry = new AppRegistry([connector]);
  const scheduler = new AppReminderScheduler({
    enabled: true,
    registry,
    stateFile: tempFile('reminders.json'),
    sendToPhone: async (m) => { sent.push(m); return true; }
  });

  // 1) Primeira rodada envia os 2 lembretes; segunda rodada deduplica (0 enviados)
  const r1 = await scheduler.runOnce('quasar-studio');
  assert.deepEqual(r1, { checked: 2, sent: 2, skipped: 0 });
  const r2 = await scheduler.runOnce('quasar-studio');
  assert.deepEqual(r2, { checked: 2, sent: 0, skipped: 2 });
  assert.equal(classifyReminderStage({ id: 'x', nome: 'A', email: 'a@b.c', fone: '85999999999', plano: 'video', revendedor: false, vence_em: '2026-12-30T00:00:00Z', teste_videos: 0, dias_restantes: 3 })?.stage, 'plano_aviso_3d');

  // 2) Webhook HTTP: rejeita chave inválida (401), aceita chave certa (200) e deduplica pagamento repetido
  const app = express();
  app.use(express.json());
  app.use(appRoutes({
    registry,
    scheduler,
    autoFlowEnabled: () => true,
    remindersEnabled: () => true,
    sendToPhone: async (m) => { sent.push(m); return true; }
  }));

  const srv = http.createServer(app);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;
  try {
    const payload = {
      evento: 'pagamento_aprovado',
      app: 'quasar-studio',
      tipo: 'creditos',
      pagamento_id: 'mp-777',
      cliente_id: 'c1',
      nome: 'Ana Revenda',
      email: 'ana@x.com',
      fone: '85999001122',
      creditos: 10,
      saldo: 15,
      valor_centavos: 10000
    };

    const bad = await fetch(`http://127.0.0.1:${port}/api/apps/webhook/quasar-studio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Quasar-Crm-Key': 'errada' },
      body: JSON.stringify(payload)
    });
    assert.equal(bad.status, 401);

    const ok1 = await fetch(`http://127.0.0.1:${port}/api/apps/webhook/quasar-studio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Quasar-Crm-Key': 'chave-super-secreta' },
      body: JSON.stringify(payload)
    });
    assert.equal(ok1.status, 200);
    const d1 = await ok1.json();
    assert.equal(d1.whatsapp_enviado, true);
    assert.match(sent.at(-1).text, /\+10 créditos de revenda/);

    const ok2 = await fetch(`http://127.0.0.1:${port}/api/apps/webhook/quasar-studio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Quasar-Crm-Key': 'chave-super-secreta' },
      body: JSON.stringify(payload)
    });
    const d2 = await ok2.json();
    assert.equal(d2.repetido, true);
    assert.equal(d2.whatsapp_enviado, true);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('ja_paguei, conferir periódico e aviso_dono exclusivo para o telefone do dono', async () => {
  const sent = [];
  const mpActions = [];
  const connector = createQuasarStudioConnector({
    supabaseUrl: 'https://fake.supabase.co',
    apiKey: 'chave-super-secreta',
    fetchImpl: makeMockQuasarFetch(({ fn, body }) => {
      if (fn === 'mercado-pago') {
        mpActions.push(body.acao);
        if (body.acao === 'ja_paguei') return { data: { situacao: 'paga', vence_em: '2027-01-27T00:00:00Z' } };
        if (body.acao === 'conferir') return { data: { ok: true, falhas: 0, avisos: 2 } };
      }
      if (body.acao === 'crm_consultar') {
        return {
          data: {
            encontrado: true,
            ja_testou: true,
            cliente: {
              id: '44444444-4444-4444-4444-444444444444',
              nome: 'Roberto Direto',
              email: 'roberto@direto.com',
              fone: '85997776655',
              ativo: true,
              revendedor: false,
              eh_direto: true,
              revendedor_pai: null,
              plano: 'teste',
              vence_em: '2026-12-27T00:00:00Z',
              creditos: 0,
              teste_videos: 0,
              senha_criada: true,
              ultimo_acesso: null,
              link_ate: null,
              situacao: 'vencido'
            }
          }
        };
      }
      return { data: {} };
    })
  });

  const registry = new AppRegistry([connector]);
  const engine = new AppFlowEngine({
    enabled: true,
    registry,
    stateFile: tempFile('flows-japaguei.json'),
    sendText: async (m) => { sent.push(m); return true; }
  });

  // 1) Cliente digita "Já paguei" -> chama acao: 'ja_paguei'
  await engine.handleIncomingText({ conversationId: '5585997776655@s.whatsapp.net', phone: '5585997776655', text: 'Já paguei' });
  assert.equal(mpActions[0], 'ja_paguei');
  assert.match(sent.at(-1).text, /Pagamento confirmado/i);

  // 2) Reconciliação periódica chama acao: 'conferir'
  const scheduler = new AppReminderScheduler({
    enabled: false,
    reconcileEnabled: true,
    registry,
    stateFile: tempFile('reminders-v2.json'),
    sendToPhone: async (m) => { sent.push(m); return true; }
  });
  const rec = await scheduler.reconcileOnce('quasar-studio');
  assert.deepEqual(rec, { apps: 1, falhas: 0, avisos: 2 });
  assert.equal(mpActions[1], 'conferir');

  // 3) aviso_dono vai SOMENTE para o dono (QUASAR_OWNER_PHONE), nunca para o fone do cliente,
  // e usa chave evento+motivo+pagamento_id (não colide com pagamento_aprovado do mesmo pagamento_id)
  let donoFone = '5585991000001';
  let whatsappFora = false;
  const app = express();
  app.use(express.json());
  app.use(appRoutes({
    registry,
    scheduler,
    autoFlowEnabled: () => true,
    remindersEnabled: () => true,
    ownerPhone: () => donoFone,
    sendToPhone: async (m) => { if (whatsappFora) return false; sent.push(m); return true; }
  }));
  const srv = http.createServer(app);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;
  try {
    // Primeiro: pagamento_aprovado do mp-888 vai para o cliente
    const rAprov = await fetch(`http://127.0.0.1:${port}/api/apps/webhook/quasar-studio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Quasar-Crm-Key': 'chave-super-secreta' },
      body: JSON.stringify({ evento: 'pagamento_aprovado', tipo: 'plano', pagamento_id: 'mp-888', nome: 'Roberto', fone: '85997776655', plano: 'imagem', meses: 1, vence_em: '2027-01-27T00:00:00Z', valor_centavos: 2990 })
    });
    assert.equal(rAprov.status, 200);
    assert.equal(sent.at(-1).phone, '85997776655');

    // Aviso ao dono que não sai (sem telefone dele ou WhatsApp fora) responde ok: false, para o Studio tentar de novo
    const avisoSemSair = { evento: 'aviso_dono', motivo: 'valor_diferente', pagamento_id: 'mp-777', nome: 'Roberto', valor_centavos: 100 };
    const avisar = async () => (await fetch(`http://127.0.0.1:${port}/api/apps/webhook/quasar-studio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Quasar-Crm-Key': 'chave-super-secreta' },
      body: JSON.stringify(avisoSemSair)
    })).json();
    donoFone = '';
    assert.equal((await avisar()).ok, false);
    donoFone = '5585991000001';
    whatsappFora = true;
    assert.equal((await avisar()).ok, false);
    whatsappFora = false;
    assert.equal((await avisar()).ok, true);
    assert.equal(sent.at(-1).phone, '5585991000001');

    // Depois: devolucao (aviso_dono) do MESMO mp-888 vai SOMENTE para o dono
    const rDev = await fetch(`http://127.0.0.1:${port}/api/apps/webhook/quasar-studio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Quasar-Crm-Key': 'chave-super-secreta' },
      body: JSON.stringify({ evento: 'aviso_dono', motivo: 'devolucao', pagamento_id: 'mp-888', nome: 'Roberto', fone: '85997776655', valor_centavos: 2990 })
    });
    assert.equal(rDev.status, 200);
    assert.equal(sent.at(-1).phone, '5585991000001');
    assert.match(sent.at(-1).text, /Alerta administrativo/);
    assert.match(sent.at(-1).text, /estorno total/i);

    // Repetição da mesma devolucao é deduplicada
    const rDev2 = await fetch(`http://127.0.0.1:${port}/api/apps/webhook/quasar-studio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Quasar-Crm-Key': 'chave-super-secreta' },
      body: JSON.stringify({ evento: 'aviso_dono', motivo: 'devolucao', pagamento_id: 'mp-888', nome: 'Roberto', fone: '85997776655', valor_centavos: 2990 })
    });
    const dDev2 = await rDev2.json();
    assert.equal(dDev2.repetido, true);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('alerta_uso_indevido avisa Pedro e parceiro; lembretes de revenda cobrem mensalidade e validade/saldo de tokens', async () => {
  const sent = [];
  const connector = createQuasarStudioConnector({
    supabaseUrl: 'https://fake.supabase.co',
    apiKey: 'chave-super-secreta',
    fetchImpl: makeMockQuasarFetch(() => ({ data: {} }))
  });
  const registry = new AppRegistry([connector]);
  const scheduler = new AppReminderScheduler({
    enabled: false,
    registry,
    stateFile: tempFile('reminders-abuse.json'),
    sendToPhone: async (m) => { sent.push(m); return true; }
  });

  // Classificadores de revendedor
  const overdueRev = classifyReminderStage({
    id: 'r1', nome: 'Lucas Parceiro', email: 'lucas@rev.com', fone: '85991110000',
    plano: 'imagem', revendedor: true, vence_em: '2026-12-27T00:00:00Z', teste_videos: 0, dias_restantes: 0
  });
  assert.equal(overdueRev?.stage, 'revenda_mensalidade_vencida');
  assert.match(overdueRev?.text || '', /bloqueados automaticamente/i);

  const creditAlerts = classifyResellerCreditAlerts({
    id: 'r1', nome: 'Lucas Parceiro', email: 'lucas@rev.com', fone: '85991110000',
    plano: 'imagem', revendedor: true, vence_em: '2027-01-20T00:00:00Z', teste_videos: 0, dias_restantes: 24,
    mensalidade_em_dia: true, creditos: 2, creditos_valem_ate: '2027-01-03T00:00:00Z', dias_creditos: 7
  });
  assert.deepEqual(creditAlerts.map((a) => a.stage), ['tokens_vencendo_7d', 'tokens_saldo_baixo']);
  assert.equal(creditAlerts[1].cycle, '2027-01-03', 'saldo baixo avisa uma vez por compra, não todo dia');

  // Dois lotes: avisa só o que vence primeiro. Lote vencido avisa mesmo com saldo zerado
  const base = { id: 'r1', nome: 'Lucas', email: 'l@r.com', fone: '85991110000', plano: 'imagem', revendedor: true, vence_em: null, teste_videos: 0, dias_restantes: null, mensalidade_em_dia: true };
  const [lote] = classifyResellerCreditAlerts({ ...base, creditos: 25, creditos_vencendo: 5, creditos_valem_ate: '2027-01-03T12:00:00Z', dias_creditos: 7 });
  assert.match(lote.text, /\*5\* vencem em \*7 dias\*/);
  const vencidos = classifyResellerCreditAlerts({ ...base, creditos: 0, creditos_valem_ate: null, dias_creditos: null, creditos_vencidos: 8, creditos_vencidos_em: '2026-12-26T12:00:00Z' });
  assert.deepEqual(vencidos.map((a) => a.stage), ['tokens_vencidos']);
  assert.match(vencidos[0].text, /\*8\* dos seus créditos/);

  // Webhook alerta_uso_indevido notifica Pedro E o parceiro (e deduplica repetição)
  const app = express();
  app.use(express.json());
  app.use(appRoutes({
    registry,
    scheduler,
    autoFlowEnabled: () => true,
    remindersEnabled: () => true,
    ownerPhone: () => '5585991000001',
    sendToPhone: async (m) => { sent.push(m); return true; }
  }));
  const srv = http.createServer(app);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;
  try {
    const payload = {
      evento: 'alerta_uso_indevido',
      alerta_id: 'ab-001',
      motivo: 'auto_uso',
      nome: 'Lucas Parceiro',
      email: 'lucas@rev.com',
      fone: '5585991110000',
      detalhe: 'Tentou usar crédito na própria conta'
    };
    const r1 = await fetch(`http://127.0.0.1:${port}/api/apps/webhook/quasar-studio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Quasar-Crm-Key': 'chave-super-secreta' },
      body: JSON.stringify(payload)
    });
    assert.equal(r1.status, 200);
    const d1 = await r1.json();
    assert.equal(d1.dono_avisado, true);
    assert.equal(d1.parceiro_avisado, true);
    assert.equal(sent.length, 2);
    assert.equal(sent[0].phone, '5585991000001');
    assert.match(sent[0].text, /Alerta de revenda bloqueada/i);
    assert.equal(sent[1].phone, '5585991110000');
    assert.match(sent[1].text, /bloqueada automaticamente/i);

    const r2 = await fetch(`http://127.0.0.1:${port}/api/apps/webhook/quasar-studio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Quasar-Crm-Key': 'chave-super-secreta' },
      body: JSON.stringify(payload)
    });
    assert.equal((await r2.json()).repetido, true);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('caixa de entrada WhatsApp no app: conversas, texto/mídia, handoff do robô, etiquetas/funil e agendamento', async () => {
  const sent = [];
  const bridgeSent = [];
  const connector = createQuasarStudioConnector({
    supabaseUrl: 'https://fake.supabase.co',
    apiKey: 'chave-super-secreta',
    fetchImpl: makeMockQuasarFetch(() => ({ data: { encontrado: false, ja_testou: false } }))
  });
  const registry = new AppRegistry([connector]);
  const nowRef = { ms: Date.parse('2026-12-27T12:00:00Z') };
  const inboxManager = new AppInboxManager({
    stateFile: tempFile('inbox-state.json'),
    now: () => nowRef.ms,
    sendToPhone: async (m) => { sent.push(m); return true; }
  });
  const scheduler = new AppReminderScheduler({
    enabled: false,
    registry,
    stateFile: tempFile('reminders-inbox.json'),
    sendToPhone: async (m) => { sent.push(m); return true; }
  });
  const convMap = new Map([
    ['5585998887766@s.whatsapp.net', {
      id: '5585998887766@s.whatsapp.net',
      name: 'Maria Lead',
      phone: '5585998887766',
      lastMessage: 'Quero testar o Quasar',
      time: '12:00',
      unread: 1,
      messages: [{ id: 'm1', fromMe: false, text: 'Quero testar o Quasar', time: '12:00' }]
    }]
  ]);

  // Robô respeita pausa (handoff humano)
  const engine = new AppFlowEngine({
    enabled: true,
    registry,
    stateFile: tempFile('flows-inbox.json'),
    sendText: async (m) => { sent.push(m); return true; },
    isBotPaused: (cid) => inboxManager.isBotPaused(cid)
  });

  const app = express();
  app.use(express.json());
  app.use(appRoutes({
    registry,
    scheduler,
    inboxManager,
    inboxBridge: {
      isConnected: () => true,
      listConversations: () => [...convMap.values()],
      getConversation: (id) => convMap.get(id),
      getMedia: () => null,
      sendMessage: async (msg) => {
        bridgeSent.push(msg);
        return { ok: true, conversationId: msg.conversationId || '5585998887766@s.whatsapp.net' };
      }
    },
    autoFlowEnabled: () => true,
    remindersEnabled: () => true,
    sendToPhone: async (m) => { sent.push(m); return true; }
  }));

  const srv = http.createServer(app);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;
  const hdr = { 'Content-Type': 'application/json', 'X-Quasar-Crm-Key': 'chave-super-secreta' };
  try {
    // 1) Sem chave retorna 401
    const unauth = await fetch(`http://127.0.0.1:${port}/api/apps/quasar-studio/inbox/conversations`);
    assert.equal(unauth.status, 401);

    // 2) Etiquetas e funil
    const metaRes = await fetch(`http://127.0.0.1:${port}/api/apps/quasar-studio/inbox/conversations/5585998887766@s.whatsapp.net/meta`, {
      method: 'PUT',
      headers: hdr,
      body: JSON.stringify({ tags: ['VIP', 'Quasar'], funnelStage: 'negociacao' })
    });
    assert.equal(metaRes.status, 200);
    const listRes = await fetch(`http://127.0.0.1:${port}/api/apps/quasar-studio/inbox/conversations`, { headers: hdr });
    const listData = await listRes.json();
    assert.equal(listData.connected, true);
    assert.deepEqual(listData.conversations[0].tags, ['VIP', 'Quasar']);
    assert.equal(listData.conversations[0].funnelStage, 'negociacao');

    // 3) Envio de texto + mídia pelo app pausa o robô automaticamente
    const sendRes = await fetch(`http://127.0.0.1:${port}/api/apps/quasar-studio/inbox/send`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({
        conversationId: '5585998887766@s.whatsapp.net',
        phone: '5585998887766',
        text: 'Oi Maria, sou o Pedro!',
        media: { kind: 'image', mimetype: 'image/png', fileName: 'banner.png', dataBase64: 'iVBORw0KGgo=' }
      })
    });
    assert.equal(sendRes.status, 200);
    assert.equal((await sendRes.json()).botPaused, true);
    assert.equal(bridgeSent.length, 1);
    assert.equal(bridgeSent[0].media.kind, 'image');

    // Com robô pausado, mensagem do cliente NÃO dispara resposta automática
    const botAttempt = await engine.handleIncomingText({
      conversationId: '5585998887766@s.whatsapp.net',
      phone: '5585998887766',
      text: 'Quasar'
    });
    assert.equal(botAttempt.handled, false);

    // Reativa robô
    const resumeRes = await fetch(`http://127.0.0.1:${port}/api/apps/quasar-studio/inbox/conversations/5585998887766@s.whatsapp.net/bot`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ paused: false, actor: 'Pedro' })
    });
    assert.equal(resumeRes.status, 200);
    assert.equal(inboxManager.isBotPaused('5585998887766@s.whatsapp.net'), false);

    // 4) Agendamento de mensagem e disparo automático na hora
    const schedRes = await fetch(`http://127.0.0.1:${port}/api/apps/quasar-studio/inbox/scheduled`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({
        conversationId: '5585998887766@s.whatsapp.net',
        phone: '5585998887766',
        text: 'Oi Maria, deu tudo certo com o banner?',
        sendAt: '2026-12-27T12:30:00Z'
      })
    });
    assert.equal(schedRes.status, 201);
    assert.equal((await inboxManager.runDueScheduled()).sent, 0);
    nowRef.ms = Date.parse('2026-12-27T12:31:00Z');
    const due = await inboxManager.runDueScheduled();
    assert.equal(due.sent, 1);
    assert.match(sent.at(-1).text, /deu tudo certo/);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});
