import { test } from 'node:test';
import assert from 'node:assert/strict';
import { businessSecondsBetween, calculateConversationSla } from '../src/domain/sla-engine.ts';
import { DEFAULT_SLA_SETTINGS } from '../src/domain/sla-settings.ts';
import { recordCustomerMessage, recordReply } from '../src/domain/service-timeline.ts';

const settings = (businessHours = null) => ({ ...structuredClone(DEFAULT_SLA_SETTINGS), businessHours });
const conversation = (messages = [], status = 'in_progress') => ({
  id: 'chat-1', name: 'Cliente', phone: '5585999999999', lastMessage: '', time: '', unread: 0, messages, status
});
const assignment = (status, serviceEvents, markers = {}) => ({ assignedTo: null, assignedName: null, assignedAt: null, status, serviceEvents, ...markers });
const at = (hour, minute = 0) => new Date(Date.UTC(2026, 11, 9, hour + 3, minute)).toISOString(); // Fortaleza UTC-3

test('24x7 conta todos os segundos', () => {
  assert.equal(businessSecondsBetween(at(8), at(9), settings()), 3600);
});

test('expediente respeita dia, hora local e feriado em Fortaleza', () => {
  const cfg = settings({
    days: [{ day: 3, start: '08:00', end: '17:00' }],
    holidays: ['2026-12-09']
  });
  assert.equal(businessSecondsBetween(at(7), at(10), cfg), 0, 'feriado não conta');
  const withoutHoliday = settings({ days: [{ day: 3, start: '08:00', end: '17:00' }], holidays: [] });
  assert.equal(businessSecondsBetween(at(7), at(10), withoutHoliday), 7200, '08h às 10h locais');
  assert.equal(businessSecondsBetween(at(16), at(18), withoutHoliday), 3600, 'conta só até 17h');
});

test('TME e TPR alertam somente para o ciclo de fila atual', () => {
  const c = conversation([], 'queue');
  const a = assignment('queue', [{ type: 'queue_entered', at: at(8), actorId: null, assignedTo: null }]);
  const alerts = calculateConversationSla(c, a, settings(), new Date(at(8, 16)));
  assert.deepEqual(alerts.map(x => [x.indicator, x.level]), [['tme', 'breach']]);
  assert.equal(alerts.some(x => x.indicator === 'tpr'), false, 'não há TPR antes do atendente iniciar');
});

test('TPR encerra apenas com resposta confirmada pelo CRM no ciclo atual', () => {
  const c = conversation([{ id: 'm1', fromMe: false, text: 'Oi', time: '08:00', at: at(8) }]);
  const events = [
    { type: 'queue_entered', at: at(8), actorId: null, assignedTo: null },
    { type: 'claimed', at: at(8, 1), actorId: 'agent', assignedTo: 'agent' }
  ];
  const a = assignment('in_progress', events, { lastCustomerMessageAt: at(8) });
  const beforeReply = calculateConversationSla(c, a, settings(), new Date(at(8, 6)));
  assert.ok(beforeReply.some(x => x.indicator === 'tpr'));
  assert.equal(beforeReply.find(x => x.indicator === 'tpr')?.elapsedSeconds, 300, 'TPR começa no claim às 08:01');
  assert.ok(beforeReply.some(x => x.indicator === 'noReply'));
  // Uma mensagem fromMe isolada não é prova de envio pelo CRM.
  c.messages.push({ id: 'm2', fromMe: true, text: 'Resposta pelo celular', time: '08:07', at: at(8, 7) });
  assert.ok(calculateConversationSla(c, a, settings(), new Date(at(8, 20))).some(x => x.indicator === 'tpr'));
  const answered = { ...a, firstReplyAt: at(8, 7), lastReplyAt: at(8, 7) };
  const afterReply = calculateConversationSla(c, answered, settings(), new Date(at(8, 20)));
  assert.equal(afterReply.some(x => x.indicator === 'tpr'), false);
  assert.equal(afterReply.some(x => x.indicator === 'noReply'), false);
});

test('TMA inclui waiting e soma ciclos separados por devolução à fila', () => {
  const c = conversation([], 'in_progress');
  const a = assignment('in_progress', [
    { type: 'claimed', at: at(8), actorId: 'a', assignedTo: 'a' },
    { type: 'waiting_started', at: at(8, 10), actorId: 'a', assignedTo: 'a' },
    { type: 'resumed', at: at(8, 20), actorId: 'a', assignedTo: 'a' },
    { type: 'queue_entered', at: at(8, 30), actorId: 'a', assignedTo: null },
    { type: 'claimed', at: at(8, 40), actorId: 'b', assignedTo: 'b' }
  ]);
  const alerts = calculateConversationSla(c, a, settings(), new Date(at(9, 5)));
  const tma = alerts.find(x => x.indicator === 'tma');
  assert.ok(tma);
  assert.equal(tma.elapsedSeconds, 3300, '30 min primeiro ciclo + 25 min ciclo atual, incluindo waiting');
});

test('cliente sem resposta usa os marcos do CRM, não mensagens enviadas pelo celular', () => {
  const c = conversation([
    { id: 'm1', fromMe: true, text: 'Olá', time: '08:00', at: at(8) },
    { id: 'm2', fromMe: false, text: 'Preciso de ajuda', time: '08:06', at: at(8, 6) }
  ]);
  const a = assignment('waiting', [{ type: 'claimed', at: at(8), actorId: 'a', assignedTo: 'a' }], { lastCustomerMessageAt: at(8, 6) });
  assert.ok(calculateConversationSla(c, a, settings(), new Date(at(8, 22))).some(x => x.indicator === 'noReply'));
  c.messages.push({ id: 'm3', fromMe: true, text: 'Resolvido pelo celular', time: '08:23', at: at(8, 23) });
  assert.ok(calculateConversationSla(c, a, settings(), new Date(at(9))).some(x => x.indicator === 'noReply'));
  const replied = { ...a, lastReplyAt: at(8, 23) };
  assert.equal(calculateConversationSla(c, replied, settings(), new Date(at(9))).some(x => x.indicator === 'noReply'), false);
});

test('marcos de resposta no futuro não encerram TPR nem cliente sem resposta', () => {
  const c = conversation([], 'in_progress');
  const a = assignment('in_progress', [
    { type: 'queue_entered', at: at(8), actorId: null, assignedTo: null },
    { type: 'claimed', at: at(8, 1), actorId: 'agent', assignedTo: 'agent' }
  ], {
    firstReplyAt: at(9, 30),
    lastCustomerMessageAt: at(8),
    lastReplyAt: at(9, 30)
  });
  const alerts = calculateConversationSla(c, a, settings(), new Date(at(9)));
  assert.ok(alerts.some(x => x.indicator === 'tpr'), 'resposta futura não pode encerrar o TPR');
  assert.ok(alerts.some(x => x.indicator === 'noReply'), 'resposta futura não pode encerrar cliente sem resposta');
});

test('TPR não mantém alerta em conversa finalizada', () => {
  const c = conversation([{ id: 'm1', fromMe: false, text: 'Oi', time: '08:00', at: at(8) }], 'closed');
  const a = assignment('closed', [{ type: 'queue_entered', at: at(7), actorId: null, assignedTo: null }, { type: 'closed', at: at(8, 2), actorId: 'a', assignedTo: null }]);
  assert.equal(calculateConversationSla(c, a, settings(), new Date(at(9))).some(x => x.indicator === 'tpr'), false);
});


test('marcos de mensagem ignoram eventos fora de ordem e reiniciam a primeira resposta por ciclo', () => {
  const initial = assignment('in_progress', [
    { type: 'queue_entered', at: at(8), actorId: null, assignedTo: null }
  ]);
  const latest = recordCustomerMessage(recordCustomerMessage(initial, at(8, 9)), at(8, 4));
  assert.equal(latest.lastCustomerMessageAt, at(8, 9));
  const automaticNotice = recordReply(latest, at(8, 2));
  assert.equal(automaticNotice.firstReplyAt, undefined, 'aviso antes do claim não encerra a primeira resposta');
  const claimed = { ...latest, serviceEvents: [...latest.serviceEvents, { type: 'claimed', at: at(8, 5), actorId: 'agent', assignedTo: 'agent' }] };
  const answered = recordReply(claimed, at(8, 10));
  assert.equal(answered.firstReplyAt, at(8, 10));
  assert.equal(answered.lastReplyAt, at(8, 10));
  const nextCycle = { ...answered, serviceEvents: [...answered.serviceEvents,
    { type: 'queue_entered', at: at(9), actorId: 'agent', assignedTo: null },
    { type: 'claimed', at: at(9, 2), actorId: 'agent-b', assignedTo: 'agent-b' }
  ] };
  const secondReply = recordReply(nextCycle, at(9, 3));
  assert.equal(secondReply.firstReplyAt, at(9, 3));
  assert.equal(secondReply.lastReplyAt, at(9, 3));
});
