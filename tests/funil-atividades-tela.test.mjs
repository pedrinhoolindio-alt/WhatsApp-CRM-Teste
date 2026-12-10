// Notas e atividades do Cliente (PR 5b, issue #128): regras da tela, sem navegador. Dados fictícios.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { activityRights, bucketTasks, clientKeyOf, dueText, hasOpenCadence, mergeActivities, removeActivity } from '../src/ui/activities-view.ts';
import { activityTimeline, clientTimeline, mergeTimeline } from '../src/ui/client-view.ts';
import { DEAL_STAGES } from '../src/domain/deals.ts';

const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h, 0, 0).toISOString();
const item = (over = {}) => ({
  id: 'a_' + Math.random().toString(36).slice(2, 12), clientKey: '5585999990001', dealId: 'd_abcdefghijkl', assigneeId: 'lia', kind: 'task', title: 'Ligar', body: null, dueAt: null,
  cadenceStep: null, doneAt: null, doneBy: null, version: 1, createdAt: at(2026, 12, 9), createdBy: 'lia', updatedAt: at(2026, 12, 9), ...over
});
const NOW = new Date(2026, 11, 10, 10, 0, 0);

describe('atividades: tela', () => {
  test('agenda: atrasadas (prazo passou, inclusive hoje cedo), hoje, próximas, sem prazo e feitas; notas fora', () => {
    const list = [
      item({ title: 'ontem', dueAt: at(2026, 12, 9) }),
      item({ title: 'hoje cedo', dueAt: at(2026, 12, 10, 8) }),
      item({ title: 'hoje tarde', dueAt: at(2026, 12, 10, 15) }),
      item({ title: 'amanhã', dueAt: at(2026, 12, 11) }),
      item({ title: 'sem prazo' }),
      item({ title: 'feita', dueAt: at(2026, 12, 1), doneAt: at(2026, 12, 2), doneBy: 'lia' }),
      item({ title: 'nota', kind: 'note' })
    ];
    const b = bucketTasks(list, NOW);
    assert.deepEqual(b.late.map(i => i.title), ['ontem', 'hoje cedo']);
    assert.deepEqual(b.today.map(i => i.title), ['hoje tarde']);
    assert.deepEqual(b.upcoming.map(i => i.title), ['amanhã']);
    assert.deepEqual(b.noDate.map(i => i.title), ['sem prazo']);
    assert.deepEqual(b.done.map(i => i.title), ['feita']);
  });

  test('prazo: atraso só em tarefa aberta; nota não tem prazo', () => {
    assert.equal(dueText(item({ dueAt: at(2026, 12, 9) }), NOW).late, true);
    assert.equal(dueText(item({ dueAt: at(2026, 12, 9), doneAt: at(2026, 12, 9) }), NOW).late, false);
    assert.equal(dueText(item({ dueAt: at(2026, 12, 11) }), NOW).late, false);
    assert.equal(dueText(item({ kind: 'note', dueAt: at(2026, 12, 9) }), NOW), null);
    assert.equal(dueText(item(), NOW), null);
  });

  test('cadência aberta por negócio e troca pela versão do servidor', () => {
    const open = item({ cadenceStep: 'T0' });
    assert.equal(hasOpenCadence([open], open.dealId), true);
    assert.equal(hasOpenCadence([{ ...open, dealId: null }], null), true);
    assert.equal(hasOpenCadence([{ ...open, doneAt: at(2026, 12, 10) }], open.dealId), false);
    assert.equal(hasOpenCadence([open], 'd_outronegocio'), false);
    const merged = mergeActivities([open], [{ ...open, version: 2, title: 'novo' }, item({ title: 'extra' })]);
    assert.equal(merged.length, 2);
    assert.equal(merged.find(i => i.id === open.id).title, 'novo');
  });

  test('direitos na tela seguem a regra do servidor: autor/admin edita; responsável conclui; só nota é excluída', () => {
    const task = item({ createdBy: 'lia', assigneeId: 'bia' });
    assert.deepEqual(activityRights(task, 'bia', false), { edit: false, toggle: true, remove: false });
    assert.deepEqual(activityRights(task, 'lia', false), { edit: true, toggle: true, remove: false });
    assert.deepEqual(activityRights(task, 'caio', false), { edit: false, toggle: false, remove: false });
    assert.deepEqual(activityRights(task, 'caio', true), { edit: true, toggle: true, remove: false });
    const note = item({ kind: 'note', assigneeId: null, createdBy: 'lia' });
    assert.deepEqual(activityRights(note, 'lia', false), { edit: true, toggle: false, remove: true });
    assert.deepEqual(activityRights(note, 'bia', false), { edit: false, toggle: false, remove: false });
    assert.equal(removeActivity([note, task], note.id).length, 1);
    assert.equal(clientKeyOf({ phone: '+55 (85) 99999-0001', jid: 'x@s.whatsapp.net' }), '5585999990001');
    assert.equal(clientKeyOf({ phone: '', jid: 'abc@lid' }), 'abc@lid');
  });

  test('linha do tempo junta etapas, notas, tarefas criadas e concluídas, mais recente primeiro', () => {
    const deal = { id: 'd_abcdefghijkl', name: 'Ana', course: 'Gastronomia', stageHistory: [{ stage: 'lead_recebido', at: at(2026, 12, 8), by: 'lia' }] };
    const acts = [
      item({ kind: 'note', assigneeId: null, title: 'Ligação', body: 'Prefere noite', createdAt: at(2026, 12, 9) }),
      item({ title: 'Enviar edital', createdAt: at(2026, 12, 9, 14), doneAt: at(2026, 12, 10), doneBy: 'lia' })
    ];
    const list = mergeTimeline(clientTimeline([deal], DEAL_STAGES), activityTimeline(acts, () => 'Gastronomia', id => id === 'lia' ? 'Você' : 'Outro'));
    assert.deepEqual(list.map(i => i.kind), ['done', 'task', 'note', 'created']);
    assert.equal(list[2].detail, 'Prefere noite');
    assert.equal(list[1].who, 'Você → Você');
  });

  test('a tela usa as rotas do cliente e o menu Atividades abre a agenda', () => {
    const api = fs.readFileSync(new URL('../src/ui/activities-api.ts', import.meta.url), 'utf8');
    for (const route of ['/api/activities', '/api/clients/', '/activities`', '/cadence`', "method: 'DELETE'"]) assert.ok(api.includes(route), route);
    assert.match(api, /expectedVersion: item\.version/);
    assert.doesNotMatch(api, /localStorage/, 'nada só no navegador');
    const app = fs.readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
    assert.match(app, /activeModule === 'tasks' \? <ActivitiesPage/);
    const client = fs.readFileSync(new URL('../src/ui/ClientDetail.tsx', import.meta.url), 'utf8');
    assert.match(client, /<ClientActivities /);
    assert.match(client, /loadActivities\(clientKey\)/);
  });
});
