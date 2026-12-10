// Atividades do funil (PR 5b): regras da tela, sem navegador. Dados fictícios.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bucketTasks, dueText, hasOpenCadence, mergeActivities } from '../src/ui/activities-view.ts';

const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h, 0, 0).toISOString();
const item = (over = {}) => ({
  id: 'a_' + Math.random().toString(36).slice(2, 12), dealId: 'd_abcdefghijkl', kind: 'task', title: 'Ligar', body: null, dueAt: null,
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
    assert.equal(hasOpenCadence([{ ...open, doneAt: at(2026, 12, 10) }], open.dealId), false);
    assert.equal(hasOpenCadence([open], 'd_outronegocio'), false);
    const merged = mergeActivities([open], [{ ...open, version: 2, title: 'novo' }, item({ title: 'extra' })]);
    assert.equal(merged.length, 2);
    assert.equal(merged.find(i => i.id === open.id).title, 'novo');
  });

  test('a tela só fala com as rotas de atividades e o menu Atividades abre a agenda', () => {
    const api = fs.readFileSync(new URL('../src/ui/activities-api.ts', import.meta.url), 'utf8');
    for (const route of ['/api/activities', '/activities`', '/cadence`']) assert.ok(api.includes(route), route);
    assert.match(api, /expectedVersion: item\.version/);
    const app = fs.readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
    assert.match(app, /activeModule === 'tasks' \? <ActivitiesPage/);
    const client = fs.readFileSync(new URL('../src/ui/ClientDetail.tsx', import.meta.url), 'utf8');
    assert.match(client, /<ClientActivities deals=\{mine\}/);
  });
});
