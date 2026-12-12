// Cenários adicionais do PR 153: feriado, 24x7, sem configuração e ciclos reabertos.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { computeKpi, kpiById, periodRange } from '../src/ui/bi-engine.ts';

const NOW = new Date('2026-12-11T15:00:00.000Z');
const range = periodRange('30d', NOW);
const thresholds = { tme: { attention: 5, breach: 15 }, tpr: { attention: 2, breach: 5 }, tma: { attention: 30, breach: 60 }, noReply: { attention: 5, breach: 15 } };
const weekdays = [1, 2, 3, 4, 5].map(day => ({ day, start: '08:00', end: '17:00' }));
const data = (conversations, slaSettings) => ({ deals: [], activities: [], conversations, stages: [], origins: [], members: [{ id: 'a1', name: 'Atendente 1' }], ...(slaSettings ? { slaSettings } : {}) });
// Quarta 09/12 16:00 (Fortaleza) → quinta 10/12 10:00: 18h corridas.
const conv = (over = {}) => ({
  id: 'c1', name: 'Cliente', assignedTo: 'a1', status: 'in_progress', messages: [],
  serviceEvents: [{ type: 'queue_entered', at: '2026-12-09T18:30:00.000Z' }, { type: 'claimed', at: '2026-12-09T19:00:00.000Z' }],
  firstReplyAt: '2026-12-10T13:00:00.000Z', ...over
});
const value = (id, d) => computeKpi(kpiById(id), d, range, {}, NOW).value;

describe('1ª resposta útil: expediente, feriado e fuso', () => {
  test('feriado configurado não conta como tempo útil', () => {
    const settings = { timezone: 'America/Fortaleza', businessHours: { days: weekdays, holidays: ['2026-12-10'] }, thresholds };
    assert.equal(value('primeira_resposta_util', data([conv()], settings)), 60, 'só 1h na quarta; quinta é feriado');
    assert.equal(value('primeira_resposta', data([conv()], settings)), 1080, 'tempo corrido não desconta feriado');
  });
  test('sem expediente (null) o tempo útil é 24x7 e igual ao corrido', () => {
    const settings = { timezone: 'America/Fortaleza', businessHours: null, thresholds };
    assert.equal(value('primeira_resposta_util', data([conv()], settings)), 1080);
  });
  test('sem configuração carregada o tempo útil fica indisponível, sem estimar', () => {
    assert.equal(value('primeira_resposta_util', data([conv()])), null);
    assert.equal(value('primeira_resposta', data([conv()])), 1080);
  });
  test('ciclo reaberto: usa o claim do ciclo atual e ignora resposta do ciclo anterior', () => {
    const reopened = conv({
      serviceEvents: [
        { type: 'queue_entered', at: '2026-12-09T11:00:00.000Z' }, { type: 'claimed', at: '2026-12-09T11:05:00.000Z' },
        { type: 'closed', at: '2026-12-09T12:00:00.000Z' }, { type: 'queue_entered', at: '2026-12-10T12:00:00.000Z' }
      ],
      firstReplyAt: '2026-12-09T11:10:00.000Z'
    });
    assert.equal(value('primeira_resposta', data([reopened])), null, 'novo ciclo sem claim ainda não tem 1ª resposta');
    const claimedAgain = conv({ ...reopened, serviceEvents: [...reopened.serviceEvents, { type: 'claimed', at: '2026-12-10T12:10:00.000Z' }], firstReplyAt: '2026-12-10T12:25:00.000Z' });
    const result = computeKpi(kpiById('primeira_resposta'), data([claimedAgain]), range, {}, NOW);
    assert.equal(result.value, 15);
    assert.equal(result.rows[0].at, '2026-12-10T12:10:00.000Z');
  });
  test('transferência não muda o início da 1ª resposta', () => {
    const transferred = conv({ serviceEvents: [...conv().serviceEvents, { type: 'assigned', at: '2026-12-10T12:00:00.000Z' }] });
    assert.equal(value('primeira_resposta', data([transferred])), 1080);
  });

  test('atribui o KPI ao atendente que assumiu, mesmo após transferência', () => {
    const transferred = conv({
      assignedTo: 'b2',
      serviceEvents: [
        { type: 'queue_entered', at: '2026-12-09T18:30:00.000Z' },
        { type: 'claimed', at: '2026-12-09T19:00:00.000Z', assignedTo: 'a1' },
        { type: 'assigned', at: '2026-12-10T12:00:00.000Z', assignedTo: 'b2' }
      ]
    });
    const result = computeKpi(kpiById('primeira_resposta'), data([transferred]), range, {}, NOW);
    assert.equal(result.value, 1080);
    assert.equal(result.rows[0].dims.owner, 'a1', 'o responsável do claim inicia e recebe a métrica');
  });
});
