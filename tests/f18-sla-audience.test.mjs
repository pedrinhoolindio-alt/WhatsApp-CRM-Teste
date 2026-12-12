import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visibleSlaAlerts } from '../src/crm/sla-audience.ts';

const conversation = { id: '5585999999999@s.whatsapp.net', name: 'Cliente', phone: '5585999999999', lastMessage: '', time: '', unread: 0, messages: [] };
const alert = { conversationId: conversation.id, indicator: 'tme', level: 'breach', elapsedSeconds: 900, thresholdSeconds: 900 };

test('alerta de fila para quem tem alerts.view_all usa id opaco da prévia', () => {
  const user = { id: 'supervisor', name: 'Supervisor', email: 's@example.test', role: 'user', active: true, kind: 'user', permissions: ['alerts.view_all'] };
  const result = visibleSlaAlerts({
    alerts: [alert], user, conversations: new Map([[conversation.id, conversation]]), assignments: new Map(),
    access: { access: () => 'preview', previewIdOf: () => 'q_opaque' }
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].conversationId, 'q_opaque');
  assert.equal(JSON.stringify(result).includes('5585999999999'), false);
});

test('alerta não é enviado para conta sem visibilidade da conversa', () => {
  const user = { id: 'agent', name: 'Atendente', email: 'a@example.test', role: 'user', active: true, kind: 'user', permissions: [] };
  const result = visibleSlaAlerts({
    alerts: [alert], user, conversations: new Map([[conversation.id, conversation]]), assignments: new Map(),
    access: { access: () => 'none', previewIdOf: () => 'q_opaque' }
  });
  assert.deepEqual(result, []);
});

test('atendente recebe alerta de conversa atribuída e o administrador recebe o alerta completo', () => {
  const assigned = { assignedTo: 'agent', status: 'in_progress' };
  const agent = { id: 'agent', name: 'Atendente', email: 'a@example.test', role: 'user', active: true, kind: 'user', permissions: [] };
  const owner = { id: 'owner', name: 'Dono', email: 'o@example.test', role: 'admin', active: true };
  const access = { access: () => 'full', previewIdOf: () => 'q_opaque' };
  const args = { alerts: [alert], conversations: new Map([[conversation.id, conversation]]), assignments: new Map([[conversation.id, assigned]]), access };
  assert.equal(visibleSlaAlerts({ ...args, user: agent })[0].conversationId, conversation.id);
  assert.equal(visibleSlaAlerts({ ...args, user: owner })[0].conversationId, conversation.id);
});

test('lead esquecido na fila também avisa quem pode pegar da fila; atendimento de outro não', () => {
  const agent = { id: 'agent', name: 'Atendente', email: 'a@example.test', role: 'user', active: true, kind: 'user', permissions: ['queue.view', 'queue.claim'] };
  const access = { access: () => 'preview', previewIdOf: () => 'q_opaque' };
  const inQueue = visibleSlaAlerts({ alerts: [alert], user: agent, conversations: new Map([[conversation.id, conversation]]), assignments: new Map(), access });
  assert.equal(inQueue.length, 1);
  assert.equal(inQueue[0].conversationId, 'q_opaque');
  const other = new Map([[conversation.id, { assignedTo: 'outro', status: 'in_progress' }]]);
  assert.deepEqual(visibleSlaAlerts({ alerts: [alert], user: agent, conversations: new Map([[conversation.id, conversation]]), assignments: other, access }), []);
});
