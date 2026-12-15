import test from 'node:test';
import assert from 'node:assert/strict';
import { MarketingPostgresRepository } from '../src/marketing/postgres-repository.ts';

function fakeTx(rowsBySql = []) {
  const calls = [];
  return {
    calls,
    async query(sql, values = []) {
      calls.push({ sql, values });
      const match = rowsBySql.find(entry => sql.includes(entry.includes));
      return { rows: match?.rows || [], rowCount: match?.rowCount ?? 1 };
    }
  };
}

test('repository reads all marketing collections through tenant transaction', async () => {
  const tx = fakeTx([
    { includes: 'FROM marketing_assets', rows: [{ id:'a', company_id:'empresa-a', kind:'image', original_name:'x.png', mime_type:'image/png', size_bytes:'10', storage_key:'k', checksum_sha256:'a'.repeat(64), created_by:'u', created_at:new Date('2026-01-01') }] },
    { includes: 'FROM marketing_posts', rows: [{ id:'p', company_id:'empresa-a', caption:'oi', placements:['instagram'], status:'draft', asset_ids:['a'] }] },
    { includes: 'FROM marketing_campaigns', rows: [{ id:'c', company_id:'empresa-a', name:'campanha', platforms:['meta'], objective:'leads', status:'draft', budget_type:'daily', budget_amount_minor:'1000', currency:'BRL', targeting:{}, asset_ids:[] }] }
  ]);
  const state = await new MarketingPostgresRepository(tx, 'empresa-a').getState();
  assert.equal(state.assets[0].companyId, 'empresa-a');
  assert.equal(state.assets[0].sizeBytes, 10);
  assert.deepEqual(state.posts[0].assetIds, ['a']);
  assert.equal(state.campaigns[0].budgetAmountMinor, 1000);
  assert.equal(tx.calls.length, 3);
});

test('repository refuses writes carrying another company id before SQL', async () => {
  const tx = fakeTx();
  const repo = new MarketingPostgresRepository(tx, 'empresa-a');
  await assert.rejects(() => repo.createAsset({
    id:'a', companyId:'empresa-b', kind:'image', originalName:'x.png', mimeType:'image/png',
    sizeBytes:10, storageKey:'k', checksumSha256:'a'.repeat(64), createdBy:'u'
  }), /outra empresa/);
  assert.equal(tx.calls.length, 0);
});

test('post creation inserts post and tenant-linked media rows', async () => {
  const tx = fakeTx([{ includes:'INSERT INTO marketing_posts', rows:[{
    id:'p', company_id:'empresa-a', caption:'texto', placements:['instagram'], status:'draft',
    scheduled_at:null, created_by:'u', created_at:new Date(), updated_at:new Date()
  }] }]);
  const post = await new MarketingPostgresRepository(tx, 'empresa-a').createPost({
    id:'p', companyId:'empresa-a', caption:'texto', placements:['instagram'], status:'draft',
    scheduledAt:null, createdBy:'u', assetIds:['a','a']
  });
  assert.deepEqual(post.assetIds, ['a']);
  assert.equal(tx.calls.length, 2);
  assert.deepEqual(tx.calls[1].values, ['empresa-a','p','a']);
});

test('unused asset soft-delete reports whether one row was updated', async () => {
  const tx = fakeTx([{ includes:'UPDATE marketing_assets', rows:[], rowCount:0 }]);
  const removed = await new MarketingPostgresRepository(tx, 'empresa-a').softDeleteUnusedAsset('a');
  assert.equal(removed, false);
});
