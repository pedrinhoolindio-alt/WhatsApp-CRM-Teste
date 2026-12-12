import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { activityTimeline, mergeTimeline } from '../src/ui/client-view.ts';

const activities = [
  {
    id: 'note-1', clientKey: '5585999990001', dealId: 'deal-1', assigneeId: null,
    kind: 'note', title: 'Preferência de horário', body: 'Prefere aulas à noite',
    dueAt: null, cadenceStep: null, doneAt: null, doneBy: null, version: 1,
    createdAt: '2026-12-09T12:00:00.000Z', createdBy: 'ana', updatedAt: '2026-12-09T12:00:00.000Z'
  },
  {
    id: 'task-1', clientKey: '5585999990001', dealId: 'deal-1', assigneeId: 'bia',
    kind: 'task', title: 'Retornar sobre matrícula', body: null,
    dueAt: '2026-12-10T15:00:00.000Z', cadenceStep: 'T0', doneAt: '2026-12-10T16:00:00.000Z', doneBy: 'bia', version: 2,
    createdAt: '2026-12-10T10:00:00.000Z', createdBy: 'ana', updatedAt: '2026-12-10T16:00:00.000Z'
  },
  {
    id: 'note-2', clientKey: '5585999990001', dealId: null, assigneeId: null,
    kind: 'note', title: 'Contato realizado', body: 'Cliente pediu retorno amanhã',
    dueAt: null, cadenceStep: null, doneAt: null, doneBy: null, version: 2,
    createdAt: '2026-12-10T11:00:00.000Z', createdBy: 'ana', updatedAt: '2026-12-10T12:00:00.000Z', history: [{ at: '2026-12-10T12:00:00.000Z', actorId: 'bia', fields: ['body'], action: 'updated' }]
  },
  {
    id: 'task-2', clientKey: '5585999990001', dealId: null, assigneeId: 'ana',
    kind: 'task', title: 'Enviar proposta', body: null,
    dueAt: null, cadenceStep: null, doneAt: null, doneBy: null, version: 2,
    createdAt: '2026-12-10T13:00:00.000Z', createdBy: 'ana', updatedAt: '2026-12-10T14:00:00.000Z', history: [{ at: '2026-12-10T14:00:00.000Z', actorId: 'ana', fields: ['dueAt', 'assigneeId'], action: 'updated' }]
  }
];

describe('timeline unificada do cliente', () => {
  test('inclui nota, criação da tarefa e conclusão com autor/responsável', () => {
    const result = activityTimeline(activities, id => id ? 'Técnico em Administração' : 'Cliente', id => ({ ana: 'Ana', bia: 'Bia' }[id] || 'ninguém'));
    assert.deepEqual(result.map(item => item.kind), ['note', 'task', 'done', 'note', 'updated', 'task', 'updated']);
    assert.equal(result[0].detail, 'Prefere aulas à noite');
    assert.equal(result[4].text, 'Nota atualizada: Contato realizado');
    assert.equal(result[4].who, 'Bia');
    assert.equal(result[4].detail, 'Campos alterados: descrição.');
    assert.equal(result[6].text, 'Tarefa atualizada: Enviar proposta');
    assert.equal(result[6].who, 'Ana');
    assert.equal(result[6].detail, 'Campos alterados: prazo, responsável.');
    assert.equal(result[2].who, 'Bia');
    assert.equal(result[3].dealName, 'Cliente');
  });

  test('mescla com eventos comerciais em ordem cronológica decrescente', () => {
    const activity = activityTimeline(activities, () => 'Curso', id => id || 'ninguém');
    const commercial = [{ at: '2026-12-08T10:00:00.000Z', dealId: 'deal-1', dealName: 'Curso', kind: 'created', text: 'Negócio criado' }];
    const merged = mergeTimeline(commercial, activity);
    assert.deepEqual(merged.map(item => item.kind), ['done', 'updated', 'task', 'updated', 'note', 'task', 'note', 'created']);
  });
});
