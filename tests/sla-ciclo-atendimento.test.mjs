// Cenários de ciclo do TPR (PR 152): transferência, espera/retomada, e reabertura.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateConversationSla, firstReplyOf } from '../src/domain/sla-engine.ts';
import { DEFAULT_SLA_SETTINGS } from '../src/domain/sla-settings.ts';
import { recordReply, reopenClosedAssignment, serviceEventForTransition } from '../src/domain/service-timeline.ts';

const settings = () => structuredClone(DEFAULT_SLA_SETTINGS); // 24x7, TPR 2/5 min
const at = (hour, minute = 0) => new Date(Date.UTC(2026, 11, 9, hour + 3, minute)).toISOString();
const conversation = status => ({ id: 'chat-1', name: 'Cliente', phone: '5585999999999', lastMessage: '', time: '', unread: 0, messages: [], status });
const assignment = (status, serviceEvents, markers = {}) => ({ assignedTo: 'a', assignedName: 'A', assignedAt: null, status, serviceEvents, ...markers });
const ev = (type, time, assignedTo = 'a') => ({ type, at: time, actorId: 'a', assignedTo });
const tpr = (record, now) => calculateConversationSla(conversation(record.status), record, settings(), new Date(now)).find(x => x.indicator === 'tpr');

test('transferência (assigned) não reinicia o relógio do TPR', () => {
  const record = assignment('in_progress', [ev('queue_entered', at(8), null), ev('claimed', at(8, 1)), ev('assigned', at(8, 3), 'b')]);
  assert.equal(tpr(record, at(8, 7))?.elapsedSeconds, 360, 'conta desde o claim às 08:01, não da transferência');
  const replied = recordReply(record, at(8, 4));
  assert.equal(replied.firstReplyAt, at(8, 4));
  assert.equal(firstReplyOf(replied, settings(), Date.parse(at(9))).seconds, 180);
});

test('espera e retomada (waiting_started/resumed) não reiniciam nem encerram o TPR', () => {
  const record = assignment('in_progress', [ev('queue_entered', at(8), null), ev('claimed', at(8, 1)), ev('waiting_started', at(8, 2)), ev('resumed', at(8, 5))]);
  assert.equal(tpr(record, at(8, 7))?.elapsedSeconds, 360);
  assert.equal(recordReply(record, at(8, 6)).firstReplyAt, at(8, 6));
});

test('reabertura pelo cliente abre novo ciclo: sem TPR até novo claim e resposta antiga não vale', () => {
  const answered = assignment('closed', [ev('queue_entered', at(8), null), ev('claimed', at(8, 1)), ev('closed', at(8, 30))],
    { firstReplyAt: at(8, 2), statusChangedAt: at(8, 30) });
  const reopened = reopenClosedAssignment(answered, at(10));
  assert.equal(reopened.status, 'queue');
  assert.equal(tpr(reopened, at(10, 20)), undefined, 'fila sem atendente não tem TPR');
  assert.equal(firstReplyOf(reopened, settings(), Date.parse(at(10, 20))).running, null);
  const claim = serviceEventForTransition({ previousStatus: 'queue', nextStatus: 'in_progress', previousAssignee: null, nextAssignee: 'b', actorId: 'b', at: at(10, 5) });
  assert.equal(claim?.type, 'claimed');
  const claimed = { ...reopened, status: 'in_progress', serviceEvents: [...reopened.serviceEvents, claim] };
  assert.equal(tpr(claimed, at(10, 11))?.elapsedSeconds, 360, 'novo ciclo conta do claim das 10:05');
  const reply = recordReply(claimed, at(10, 8));
  assert.equal(reply.firstReplyAt, at(10, 8), 'primeira resposta do novo ciclo substitui a do ciclo anterior');
  assert.equal(recordReply(reply, at(10, 9)).firstReplyAt, at(10, 8), 'segunda resposta não altera o marco');
});



test('claim no mesmo instante da entrada na fila inicia o TPR', () => {
  const sameInstant = at(8, 1);
  const record = assignment('in_progress', [
    ev('queue_entered', sameInstant, null),
    ev('claimed', sameInstant, 'a')
  ]);
  assert.equal(tpr(record, at(8, 6))?.elapsedSeconds, 300);
  const replied = recordReply(record, at(8, 3));
  assert.equal(replied.firstReplyAt, at(8, 3));
  assert.equal(firstReplyOf(replied, settings(), Date.parse(at(8, 10))).seconds, 120);
});

test('eventos fora de ordem são ordenados antes de identificar o claim do ciclo', () => {
  const record = assignment('in_progress', [
    ev('claimed', at(8, 5), 'a'),
    ev('assigned', at(8, 7), 'b'),
    ev('queue_entered', at(8), null)
  ]);
  assert.equal(tpr(record, at(8, 10))?.elapsedSeconds, 300);
  const replied = recordReply(record, at(8, 9));
  assert.equal(replied.firstReplyAt, at(8, 9));
  assert.equal(firstReplyOf(replied, settings(), Date.parse(at(8, 12))).seconds, 240);
});
