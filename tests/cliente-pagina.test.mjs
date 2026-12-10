// Página do Cliente (PR 4 do novo layout): regras da tela, sem navegador. Dados fictícios.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { clientName, clientTimeline, dealsOfClient, furthestStage, nextClientStep, samePhone } from '../src/ui/client-view.ts';
import { DEAL_STAGES } from '../src/domain/deals.ts';

const deal = (over = {}) => ({
  id: 'd_' + Math.random().toString(36).slice(2, 12), name: 'Ana Souza', phone: '5585999990001', email: null, course: 'Gastronomia',
  origin: 'whatsapp', campaign: null, objective: null, availability: null, admissionType: null, nextStep: null, nextStepAt: null,
  conversationId: null, stage: 'lead_recebido', ownerId: 'lia', version: 1, createdAt: '2026-12-10T10:00:00.000Z', updatedAt: '2026-12-10T10:00:00.000Z',
  stageHistory: [{ stage: 'lead_recebido', at: '2026-12-10T10:00:00.000Z', by: 'lia' }], ...over
});
const ana = { id: '5585999990001@s.whatsapp.net', jid: '5585999990001@s.whatsapp.net', phone: '5585999990001', whatsappName: 'Ana' };

describe('página do cliente', () => {
  test('telefone casa com ou sem DDI, mas não com números curtos ou diferentes', () => {
    assert.equal(samePhone('5585999990001', '(85) 99999-0001'), true);
    assert.equal(samePhone('+55 85 99999-0001', '5585999990001'), true);
    assert.equal(samePhone('5585999990001', '5585999990002'), false);
    assert.equal(samePhone('90001', '5585999990001'), false, 'menos de 10 dígitos não junta clientes');
    assert.equal(samePhone('', '5585999990001'), false);
    assert.equal(samePhone(null, null), false);
  });

  test('negócios do cliente: pelo telefone ou pela conversa, mais recente primeiro', () => {
    const a = deal({ updatedAt: '2026-12-10T10:00:00.000Z' });
    const b = deal({ phone: '85999990001', course: 'Moda', updatedAt: '2026-12-11T10:00:00.000Z' });
    const c = deal({ phone: null, conversationId: ana.jid, course: 'Design', updatedAt: '2026-12-10T10:30:00.000Z' });
    const other = deal({ phone: '5585988887777', name: 'Outro' });
    assert.deepEqual(dealsOfClient([a, b, c, other], ana).map(d => d.course), ['Moda', 'Design', 'Gastronomia']);
    assert.deepEqual(dealsOfClient([other], ana), []);
  });

  test('linha do tempo: criação e trocas de etapa, mais recente primeiro, com nomes das etapas', () => {
    const d = deal({ stageHistory: [
      { stage: 'lead_recebido', at: '2026-12-10T10:00:00.000Z', by: 'lia' },
      { stage: 'contato_realizado', at: '2026-12-10T12:00:00.000Z', by: 'lia' }
    ] });
    const items = clientTimeline([d], DEAL_STAGES);
    assert.deepEqual(items.map(i => i.kind), ['stage', 'created']);
    assert.match(items[0].text, /Contato realizado/i);
    assert.match(items[1].text, /^Negócio criado em /);
    assert.equal(items[0].dealName, 'Gastronomia');
  });

  test('próximo passo: o de data mais próxima (atrasado primeiro); sem data só se não houver datado', () => {
    const semData = deal({ nextStep: 'Ligar' });
    const depois = deal({ nextStep: 'Enviar edital', nextStepAt: '2026-12-20T10:00:00.000Z' });
    const atrasado = deal({ nextStep: 'Retornar', nextStepAt: '2026-12-01T10:00:00.000Z' });
    assert.equal(nextClientStep([semData, depois, atrasado]).nextStep, 'Retornar');
    assert.equal(nextClientStep([semData]).nextStep, 'Ligar');
    assert.equal(nextClientStep([deal()]), null);
  });

  test('etapa mais avançada segue a ordem do funil; nome do cliente prefere o do CRM', () => {
    assert.equal(furthestStage([deal(), deal({ stage: 'inscricao_iniciada' }), deal({ stage: 'contato_realizado' })], DEAL_STAGES).id, 'inscricao_iniciada');
    assert.equal(furthestStage([], DEAL_STAGES), null);
    assert.equal(clientName({ ...ana, crmName: 'Ana Souza' }), 'Ana Souza');
    assert.equal(clientName({ id: 'x', phone: '' }), 'Contato sem nome');
  });

  test('a tela só lê /api/deals (o servidor filtra o que cada atendente vê) e a lista de clientes abre a página', () => {
    const view = fs.readFileSync(new URL('../src/ui/ClientDetail.tsx', import.meta.url), 'utf8');
    assert.match(view, /fetch\('\/api\/deals'/);
    assert.doesNotMatch(view, /method:\s*'(POST|PUT|DELETE)'/, 'página do cliente não grava nada');
    const app = fs.readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
    assert.match(app, /<ClientDetail client=\{selectedClient\}/);
    assert.match(app, /setSelectedClient\(contact\)/);
  });
});
