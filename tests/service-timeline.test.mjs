import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createQueuedAssignment, serviceEventForTransition } from '../src/domain/service-timeline.ts';
import { loadAssignmentsFile, saveAssignmentsFile } from '../src/crm/stores.ts';

const at = minute => new Date(Date.UTC(2026, 11, 9, 12, minute)).toISOString();

test('entrada inicial na fila é registrada com o horário original e sem ator humano', () => {
  const record = createQueuedAssignment(at(0));
  assert.equal(record.status, 'queue');
  assert.deepEqual(record.serviceEvents, [{
    type: 'queue_entered', at: at(0), actorId: null, assignedTo: null
  }]);
  assert.equal(record.statusChangedAt, undefined, 'entrada na fila não é mudança de status feita por usuário');
});

test('transições geram marcos mínimos para TME, TMA e tempo em aguardando', () => {
  const sequence = [
    serviceEventForTransition({ previousStatus: 'queue', nextStatus: 'in_progress', previousAssignee: null, nextAssignee: 'ana', actorId: 'ana', at: at(5) }),
    serviceEventForTransition({ previousStatus: 'in_progress', nextStatus: 'waiting', previousAssignee: 'ana', nextAssignee: 'ana', actorId: 'ana', at: at(8) }),
    serviceEventForTransition({ previousStatus: 'waiting', nextStatus: 'in_progress', previousAssignee: 'ana', nextAssignee: 'ana', actorId: 'ana', at: at(12) }),
    serviceEventForTransition({ previousStatus: 'in_progress', nextStatus: 'closed', previousAssignee: 'ana', nextAssignee: 'ana', actorId: 'ana', at: at(20) })
  ];
  assert.deepEqual(sequence.map(event => event?.type), ['claimed', 'waiting_started', 'resumed', 'closed']);
  assert.deepEqual(sequence.map(event => event?.assignedTo), ['ana', 'ana', 'ana', 'ana']);
});

test('transferência registra o novo responsável sem reiniciar o atendimento', () => {
  const event = serviceEventForTransition({
    previousStatus: 'in_progress', nextStatus: 'in_progress',
    previousAssignee: 'ana', nextAssignee: 'bia', actorId: 'supervisor', at: at(9)
  });
  assert.deepEqual(event, { type: 'assigned', at: at(9), actorId: 'supervisor', assignedTo: 'bia' });
});

test('eventos persistem no arquivo de atribuições e registros antigos continuam válidos', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-service-timeline-'));
  const file = path.join(dir, 'conversation-assignments.json');
  try {
    const record = createQueuedAssignment(at(0));
    const claimed = serviceEventForTransition({
      previousStatus: 'queue', nextStatus: 'in_progress', previousAssignee: null,
      nextAssignee: 'ana', actorId: 'ana', at: at(5)
    });
    record.serviceEvents?.push(claimed);
    const source = new Map([['chat-1', record], ['legacy', {
      assignedTo: null, assignedName: null, assignedAt: null, status: 'queue'
    }]]);
    saveAssignmentsFile(file, source);
    const loaded = new Map();
    loadAssignmentsFile(file, loaded);
    assert.deepEqual(loaded.get('chat-1')?.serviceEvents, record.serviceEvents);
    assert.equal(loaded.get('legacy')?.serviceEvents, undefined);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
