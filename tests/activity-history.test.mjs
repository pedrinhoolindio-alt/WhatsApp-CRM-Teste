import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { isStoredActivity } from '../src/domain/activities.ts';

const base = {
  id: 'a_abcdefgh1234', clientKey: '5585999990000', dealId: null, assigneeId: null,
  kind: 'note', title: 'Preferência', body: 'Contato à tarde', dueAt: null, cadenceStep: null,
  doneAt: null, doneBy: null, version: 1,
  createdAt: '2026-12-12T10:00:00.000Z', createdBy: 'ana', updatedAt: '2026-12-12T10:00:00.000Z'
};

describe('histórico persistido das atividades', () => {
  test('continua aceitando registros legados sem histórico', () => {
    assert.equal(isStoredActivity(base), true);
  });

  test('aceita eventos com autor, data, campos e ação permitidos', () => {
    const value = {
      ...base,
      version: 2,
      updatedAt: '2026-12-12T11:00:00.000Z',
      history: [{ at: '2026-12-12T11:00:00.000Z', actorId: 'bia', fields: ['body'], action: 'updated' }]
    };
    assert.equal(isStoredActivity(value), true);
  });

  test('rejeita histórico com campos arbitrários ou ação desconhecida', () => {
    assert.equal(isStoredActivity({
      ...base,
      history: [{ at: base.createdAt, actorId: 'ana', fields: ['password'], action: 'updated' }]
    }), false);
    assert.equal(isStoredActivity({
      ...base,
      history: [{ at: base.createdAt, actorId: 'ana', fields: ['title'], action: 'deleted' }]
    }), false);
  });

  test('rejeita histórico acima do limite defensivo', () => {
    const history = Array.from({ length: 101 }, () => ({
      at: base.createdAt, actorId: 'ana', fields: ['title'], action: 'updated'
    }));
    assert.equal(isStoredActivity({ ...base, history }), false);
  });
});
