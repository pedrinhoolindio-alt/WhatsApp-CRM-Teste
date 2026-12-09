// F1.8 — ADR-002, seção 8A (PR 7b): cálculo de TME, TMA, TPR, cliente sem resposta e níveis.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SLA_SETTINGS } from '../src/domain/sla-settings.ts';
import { businessSeconds, computeSla, isWithinHours, localToUtc } from '../src/domain/sla.ts';

const copy = value => JSON.parse(JSON.stringify(value));
const ALL_DAY = copy(DEFAULT_SLA_SETTINGS);
// Segunda a sexta, 8h às 18h em Fortaleza (UTC−3 = 11h às 21h UTC); 25/12 sem expediente.
const OFFICE = { ...copy(DEFAULT_SLA_SETTINGS), businessHours: { days: [1, 2, 3, 4, 5].map(day => ({ day, start: '08:00', end: '18:00' })), holidays: ['2026-12-25'] } };
const Z = text => Date.parse(text);
const MIN = 60;

describe('horário de atendimento (America/Fortaleza)', () => {
  test('hora local vira UTC com o fuso de Fortaleza (UTC−3, sem horário de verão)', () => {
    assert.equal(localToUtc(2026, 12, 7, 8 * 60), Z('2026-12-07T11:00:00Z'));
    assert.equal(localToUtc(2026, 1, 15, 23 * 60 + 30), Z('2026-01-16T02:30:00Z'));
  });

  test('sem horário configurado: conta 24 horas por dia', () => {
    assert.equal(businessSeconds(Z('2026-12-07T00:00:00Z'), Z('2026-12-08T00:00:00Z'), ALL_DAY), 24 * 3600);
    assert.equal(businessSeconds(Z('2026-12-07T10:00:00Z'), Z('2026-12-07T09:00:00Z'), ALL_DAY), 0, 'intervalo invertido = 0');
  });

  test('mensagem às 22h começa a contar na abertura do dia seguinte', () => {
    // Segunda 22h local (terça 01h UTC) até terça 8h30 local: só os 30 minutos depois das 8h.
    assert.equal(businessSeconds(Z('2026-12-08T01:00:00Z'), Z('2026-12-08T11:30:00Z'), OFFICE), 30 * MIN);
  });

  test('fim de semana não conta: sexta 17h até segunda 9h = 2 horas', () => {
    assert.equal(businessSeconds(Z('2026-12-11T20:00:00Z'), Z('2026-12-14T12:00:00Z'), OFFICE), 2 * 3600);
  });

  test('data sem expediente não conta: quinta 24/12 17h até segunda 28/12 8h30 = 1h30', () => {
    assert.equal(businessSeconds(Z('2026-12-24T20:00:00Z'), Z('2026-12-28T11:30:00Z'), OFFICE), 90 * MIN);
  });

  test('dentro e fora do horário', () => {
    assert.equal(isWithinHours(Z('2026-12-07T11:00:00Z'), OFFICE), true, 'segunda 8h local (abre)');
    assert.equal(isWithinHours(Z('2026-12-07T21:00:00Z'), OFFICE), false, 'segunda 18h local (fechou)');
    assert.equal(isWithinHours(Z('2026-12-12T15:00:00Z'), OFFICE), false, 'sábado');
    assert.equal(isWithinHours(Z('2026-12-25T15:00:00Z'), OFFICE), false, 'Natal');
    assert.equal(isWithinHours(Z('2026-12-12T15:00:00Z'), ALL_DAY), true);
  });
});

describe('indicadores da conversa', () => {
  const t0 = Z('2026-12-07T12:00:00Z');
  const at = minutes => new Date(t0 + minutes * 60_000).toISOString();

  test('TME e TMA somam os intervalos; waiting conta no TMA e aparece à parte', () => {
    const events = [
      { type: 'queue_entered', at: at(0) },
      { type: 'claimed', at: at(10) },
      { type: 'waiting_started', at: at(20) },
      { type: 'resumed', at: at(25) },
      { type: 'queue_entered', at: at(40) }, // devolvida para a fila
      { type: 'assigned', at: at(50) },
      { type: 'closed', at: at(70) }
    ];
    const result = computeSla({ status: 'closed', events }, ALL_DAY, t0 + 80 * 60_000);
    assert.deepEqual(result.totals, { tme: 20 * MIN, tma: 50 * MIN, tmaWaiting: 5 * MIN, tpr: null });
    assert.deepEqual(result.running, { tme: null, tpr: null, tma: null, noReply: null });
    assert.deepEqual(result.levels, { tme: 'ok', tpr: 'ok', tma: 'ok', noReply: 'ok' });
  });

  test('TME em curso: ok, atenção (5 min) e estourado (15 min)', () => {
    const input = { status: 'queue', events: [{ type: 'queue_entered', at: at(0) }] };
    assert.equal(computeSla(input, ALL_DAY, t0 + 4 * 60_000).levels.tme, 'ok');
    assert.equal(computeSla(input, ALL_DAY, t0 + 5 * 60_000).levels.tme, 'attention');
    const late = computeSla(input, ALL_DAY, t0 + 15 * 60_000);
    assert.equal(late.levels.tme, 'breach');
    assert.equal(late.running.tme, 15 * MIN);
  });

  test('TMA em curso conta o tempo em waiting', () => {
    const input = { status: 'waiting', events: [{ type: 'queue_entered', at: at(0) }, { type: 'claimed', at: at(1) }, { type: 'waiting_started', at: at(11) }], firstReplyAt: at(2) };
    const result = computeSla(input, ALL_DAY, t0 + 41 * 60_000);
    assert.equal(result.running.tma, 40 * MIN);
    assert.equal(result.totals.tmaWaiting, 30 * MIN);
    assert.equal(result.levels.tma, 'attention', '30 min = atenção');
    assert.equal(computeSla(input, ALL_DAY, t0 + 61 * 60_000).levels.tma, 'breach');
  });

  test('TPR: resposta fecha o tempo; sem resposta, corre e alerta', () => {
    const events = [{ type: 'queue_entered', at: at(0) }, { type: 'claimed', at: at(1) }];
    const answered = computeSla({ status: 'in_progress', events, firstReplyAt: at(3) }, ALL_DAY, t0 + 30 * 60_000);
    assert.equal(answered.totals.tpr, 3 * MIN);
    assert.equal(answered.running.tpr, null);
    const silent = computeSla({ status: 'in_progress', events }, ALL_DAY, t0 + 6 * 60_000);
    assert.equal(silent.running.tpr, 6 * MIN);
    assert.equal(silent.levels.tpr, 'breach', 'TPR estoura em 5 min');
    // Resposta de um ciclo anterior não conta para o ciclo novo.
    const reopened = computeSla({ status: 'queue', events: [...events, { type: 'closed', at: at(10) }, { type: 'queue_entered', at: at(20) }], firstReplyAt: at(3) }, ALL_DAY, t0 + 23 * 60_000);
    assert.equal(reopened.running.tpr, 3 * MIN);
    assert.equal(reopened.levels.tpr, 'attention');
  });

  test('cliente sem resposta: só em andamento ou aguardando, e some quando alguém responde', () => {
    const events = [{ type: 'queue_entered', at: at(0) }, { type: 'claimed', at: at(1) }];
    const base = { events, firstReplyAt: at(2), lastReplyAt: at(2), lastCustomerMessageAt: at(10) };
    const waiting = computeSla({ ...base, status: 'waiting' }, ALL_DAY, t0 + 20 * 60_000);
    assert.equal(waiting.running.noReply, 10 * MIN);
    assert.equal(waiting.levels.noReply, 'attention');
    assert.equal(computeSla({ ...base, status: 'in_progress' }, ALL_DAY, t0 + 25 * 60_000).levels.noReply, 'breach');
    assert.equal(computeSla({ ...base, status: 'queue' }, ALL_DAY, t0 + 25 * 60_000).running.noReply, null, 'na fila quem mede é o TME');
    assert.equal(computeSla({ ...base, lastReplyAt: at(12), status: 'in_progress' }, ALL_DAY, t0 + 25 * 60_000).running.noReply, null, 'respondido');
  });

  test('fora do horário: o tempo não corre e nenhum alerta é disparado', () => {
    // Entrou na fila segunda 17h50 local (20h50 UTC); agora é segunda 23h local.
    const input = { status: 'queue', events: [{ type: 'queue_entered', at: '2026-12-07T20:50:00Z' }] };
    const night = computeSla(input, OFFICE, Z('2026-12-08T02:00:00Z'));
    assert.equal(night.withinHours, false);
    assert.equal(night.running.tme, 10 * MIN, 'só os 10 minutos até as 18h');
    assert.deepEqual(night.levels, { tme: 'ok', tpr: 'ok', tma: 'ok', noReply: 'ok' });
    // Terça 8h10 local: 10 + 10 = 20 minutos dentro do horário, estourado.
    const morning = computeSla(input, OFFICE, Z('2026-12-08T11:10:00Z'));
    assert.equal(morning.running.tme, 20 * MIN);
    assert.equal(morning.levels.tme, 'breach');
  });

  test('eventos com data inválida ou no futuro são ignorados', () => {
    const input = { status: 'queue', events: [{ type: 'queue_entered', at: at(0) }, { type: 'claimed', at: 'ontem' }, { type: 'claimed', at: at(90) }] };
    const result = computeSla(input, ALL_DAY, t0 + 6 * 60_000);
    assert.equal(result.running.tme, 6 * MIN);
    assert.equal(result.totals.tme, 6 * MIN);
  });

  test('conversa sem linha do tempo (registro antigo): nada corre, nada alerta', () => {
    const result = computeSla({ status: 'in_progress', events: [] }, ALL_DAY, t0);
    assert.deepEqual(result.running, { tme: null, tpr: null, tma: null, noReply: null });
    assert.deepEqual(result.totals, { tme: 0, tma: 0, tmaWaiting: 0, tpr: null });
  });
});
