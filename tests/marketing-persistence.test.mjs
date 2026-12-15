import test from 'node:test';
import assert from 'node:assert/strict';
import { withMarketingTenantTransaction, readMarketingPersistenceMode } from '../src/marketing/persistence.ts';

function fakePool({ failAt } = {}) {
  const calls = [];
  let released = 0;
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      if (failAt && sql.startsWith(failAt)) throw new Error('db failure');
      return { rows: [] };
    },
    release() { released++; }
  };
  return { calls, get released() { return released; }, connect: async () => client };
}

test('tenant id is set locally inside transaction before application queries', async () => {
  const pool = fakePool();
  const result = await withMarketingTenantTransaction(pool, 'c-0123456789', async tx => {
    await tx.query('SELECT * FROM marketing_posts');
    return 'ok';
  });
  assert.equal(result, 'ok');
  assert.deepEqual(pool.calls.map(c => c.sql), [
    'BEGIN',
    "SELECT set_config('app.company_id', $1, true)",
    'SELECT * FROM marketing_posts',
    'COMMIT'
  ]);
  assert.deepEqual(pool.calls[1].values, ['c-0123456789']);
  assert.equal(pool.released, 1);
});

test('rolls back and releases the connection when tenant work fails', async () => {
  const pool = fakePool({ failAt: 'INSERT' });
  await assert.rejects(
    withMarketingTenantTransaction(pool, 'c-0123456789', tx => tx.query('INSERT INTO marketing_posts DEFAULT VALUES')),
    /db failure/
  );
  assert.equal(pool.calls.at(-1).sql, 'ROLLBACK');
  assert.equal(pool.released, 1);
});

test('rejects invalid company ids before acquiring a connection', async () => {
  let connects = 0;
  const pool = { async connect() { connects++; throw new Error('should not connect'); } };
  await assert.rejects(withMarketingTenantTransaction(pool, 'empresa-errada', async () => null), /Empresa inválida/);
  assert.equal(connects, 0);
});

test('postgres mode fails closed without database URL and never silently selects local', () => {
  assert.equal(readMarketingPersistenceMode({}), 'local');
  assert.throws(() => readMarketingPersistenceMode({ CRM_MARKETING_STORAGE: 'postgres' }), /DATABASE_URL/);
  assert.equal(readMarketingPersistenceMode({ CRM_MARKETING_STORAGE: 'postgres', CRM_MARKETING_DATABASE_URL: 'postgres://configured' }), 'postgres');
  assert.throws(() => readMarketingPersistenceMode({ CRM_MARKETING_STORAGE: 'magic' }), /deve ser local ou postgres/);
});
