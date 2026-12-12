import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { nextDealTask, activityDueText } from '../src/ui/deals-view.ts';

const rows = [
  { id: 'task-later', dealId: 'deal-1', kind: 'task', title: 'Enviar proposta', dueAt: '2026-12-15T12:00:00.000Z', doneAt: null, createdAt: '2026-12-10T10:00:00.000Z', overdue: false },
  { id: 'note', dealId: 'deal-1', kind: 'note', title: 'Contexto', dueAt: null, doneAt: null, createdAt: '2026-12-10T11:00:00.000Z', overdue: false },
  { id: 'task-done', dealId: 'deal-1', kind: 'task', title: 'Contato inicial', dueAt: '2026-12-09T12:00:00.000Z', doneAt: '2026-12-09T13:00:00.000Z', createdAt: '2026-12-09T10:00:00.000Z', overdue: false },
  { id: 'task-other', dealId: 'deal-2', kind: 'task', title: 'Outro negócio', dueAt: '2026-12-08T12:00:00.000Z', doneAt: null, createdAt: '2026-12-08T10:00:00.000Z', overdue: true },
  { id: 'task-soon', dealId: 'deal-1', kind: 'task', title: 'Retornar ao interessado', dueAt: '2026-12-13T12:00:00.000Z', doneAt: null, createdAt: '2026-12-11T10:00:00.000Z', overdue: false }
];

describe('próxima tarefa operacional do negócio', () => {
  test('seleciona a tarefa pendente com prazo mais próximo do próprio negócio', () => {
    assert.equal(nextDealTask(rows, 'deal-1')?.id, 'task-soon');
  });

  test('ignora notas, tarefas concluídas e tarefas de outros negócios', () => {
    assert.equal(nextDealTask(rows, 'deal-3'), null);
  });

  test('representa ausência de prazo sem inventar uma data', () => {
    assert.equal(activityDueText(null), 'sem prazo');
  });
});
