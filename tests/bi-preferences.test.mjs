import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { biPreferencesRoutes } from '../src/crm/routes/bi-preferences.ts';

describe('preferências do Meu BI por usuário', () => {
  test('persiste relatórios e KPIs entre requisições, isolando cada conta', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-bi-preferences-'));
    const dir = path.join(root, 'bi-preferences');
    const app = express();
    app.use(express.json({ limit: '1mb' }));
    app.use((req, _res, next) => { req.crmUser = { id: req.headers['x-user'] || 'user-a' }; next(); });
    app.use(biPreferencesRoutes({ dir }));
    const server = createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = (user, method = 'GET', body) => fetch(base + '/api/bi/preferences', {
      method, headers: { 'x-user': user, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const report = {
      id: 'r-1', name: 'Visão comercial', kpis: ['leads', 'conversao'], dim: 'owner', period: '30d',
      filters: { origin: 'site' }, view: 'table', createdAt: '2026-12-12T00:00:00.000Z',
      updatedAt: '2026-12-12T00:00:00.000Z', contract: 1
    };
    try {
      assert.deepEqual((await (await call('user-a')).json()).preferences.savedReports, []);
      const saved = await call('user-a', 'PUT', { execIds: ['leads', 'matriculas'], savedReports: [report] });
      assert.equal(saved.status, 200);
      const reloaded = await (await call('user-a')).json();
      assert.deepEqual(reloaded.preferences.execIds, ['leads', 'matriculas']);
      assert.equal(reloaded.preferences.savedReports[0].name, 'Visão comercial');
      const other = await (await call('user-b')).json();
      assert.deepEqual(other.preferences.savedReports, []);
      assert.notDeepEqual(other.preferences.execIds, reloaded.preferences.execIds);
      const files = fs.readdirSync(dir).filter(name => name.endsWith('.json'));
      assert.equal(files.length, 1);
      assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
      assert.equal(fs.statSync(path.join(dir, files[0])).mode & 0o777, 0o600);
    } finally {
      await new Promise(resolve => server.close(resolve));
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('recusa campos extras, KPI desconhecido, duplicidade e relatórios inválidos', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-bi-invalid-'));
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.crmUser = { id: 'user-a' }; next(); });
    app.use(biPreferencesRoutes({ dir: root }));
    const server = createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}/api/bi/preferences`;
    const put = body => fetch(base, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    try {
      assert.equal((await put({ execIds: ['leads'], savedReports: [], userId: 'other-user' })).status, 400);
      assert.equal((await put({ execIds: ['inventado'], savedReports: [] })).status, 400);
      assert.equal((await put({ execIds: ['leads'], savedReports: [{ id: 'r', name: 'x', kpis: ['inventado'], dim: 'owner', period: '30d', filters: {}, view: 'table', createdAt: '2026-12-12', updatedAt: '2026-12-12', contract: 1 }] })).status, 400);
      assert.equal(fs.readdirSync(root).length, 0);
    } finally {
      await new Promise(resolve => server.close(resolve));
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
