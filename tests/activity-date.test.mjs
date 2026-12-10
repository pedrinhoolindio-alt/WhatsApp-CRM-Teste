import test from 'node:test';
import assert from 'node:assert/strict';
import { deadlineForSave, toDateTimeLocalValue } from '../src/ui/activity-date.ts';

test('exibe o prazo no horário local e mantém o instante ao salvar sem alterações', () => {
  const previousTimezone = process.env.TZ;
  process.env.TZ = 'America/Fortaleza';
  try {
    const original = '2026-12-10T15:00:37.000Z';
    const input = toDateTimeLocalValue(original);

    assert.equal(input, '2026-12-10T12:00');
    assert.equal(deadlineForSave(original, input), original);
  } finally {
    if (previousTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimezone;
  }
});

test('converte um novo prazo informado no horário local para ISO UTC', () => {
  const previousTimezone = process.env.TZ;
  process.env.TZ = 'America/Fortaleza';
  try {
    assert.equal(
      deadlineForSave('2026-12-10T15:00:00.000Z', '2026-12-11T12:30'),
      '2026-12-11T15:30:00.000Z',
    );
  } finally {
    if (previousTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimezone;
  }
});
