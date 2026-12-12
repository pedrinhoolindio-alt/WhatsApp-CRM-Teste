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
      const initial = await (await call('user-a')).json();
      assert.deepEqual(initial.preferences.savedReports, []);
      assert.equal(initial.stored, false, 'identifica conta sem preferências persistidas');
      assert.ok(initial.preferences.execIds.includes('primeira_resposta_util'), 'default inclui o KPI de tempo útil');
      const saved = await call('user-a', 'PUT', { execIds: ['leads', 'matriculas'], savedReports: [report] });
      assert.equal(saved.status, 200);
      const reloaded = await (await call('user-a')).json();
      assert.deepEqual(reloaded.preferences.execIds, ['leads', 'matriculas']);
      assert.equal(reloaded.preferences.savedReports[0].name, 'Visão comercial');
      assert.equal(reloaded.stored, true, 'preferências passam a ser identificadas como persistidas');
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
  async function withServer(dir, run) {
    const app = express();
    app.use(express.json({ limit: '1mb' }));
    app.use((req, _res, next) => { req.crmUser = { id: 'user-a' }; next(); });
    app.use(biPreferencesRoutes({ dir }));
    const server = createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}/api/bi/preferences`;
    try { await run(url); } finally { await new Promise(resolve => server.close(resolve)); }
  }
  const validReport = (extra = {}) => ({
    id: 'r-2', name: 'Por canal', kpis: ['leads'], dim: 'owner', period: '30d', filters: {}, view: 'bars',
    createdAt: '2026-12-12T00:00:00.000Z', updatedAt: '2026-12-12T00:00:00.000Z', contract: 1, ...extra
  });

  test('aceita filtros reais (maiúsculas, dígitos, acentos) e a dimensão canal', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-bi-filters-'));
    try {
      await withServer(root, async url => {
        const put = body => fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        const report = validReport({ dim: 'channel', filters: { owner: 'u_7F3a9', origin: 'Instagram', course: 'Informática Básica 2026' } });
        const saved = await put({ execIds: ['leads'], savedReports: [report] });
        assert.equal(saved.status, 200, 'filtro com maiúscula/dígito e dimensão canal são válidos');
        const reloaded = await (await fetch(url)).json();
        assert.deepEqual(reloaded.preferences.savedReports[0].filters, report.filters);
        assert.equal(reloaded.preferences.savedReports[0].dim, 'channel');
        const control = await put({ execIds: ['leads'], savedReports: [validReport({ filters: { origin: 'site\u0001' } })] });
        assert.equal(control.status, 400, 'caractere de controle continua recusado');
      });
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  test('recusa payload acima do limite e não segue link simbólico nem aceita arquivo corrompido', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-bi-files-'));
    const dir = path.join(root, 'prefs');
    try {
      await withServer(dir, async url => {
        const big = { execIds: ['leads'], savedReports: [validReport({ name: 'x'.repeat(80), filters: { origin: 'a'.repeat(160) } })], pad: 'y'.repeat(300 * 1024) };
        assert.equal((await fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(big) })).status, 413);
        assert.equal((await fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ execIds: ['leads'], savedReports: [] }) })).status, 200);
        const file = path.join(dir, fs.readdirSync(dir).find(name => name.endsWith('.json')));
        const secret = path.join(root, 'segredo.json');
        fs.writeFileSync(secret, JSON.stringify({ execIds: ['matriculas'], savedReports: [] }));
        fs.rmSync(file); fs.symlinkSync(secret, file);
        const viaLink = await fetch(url);
        assert.equal(viaLink.status, 503, 'arquivo trocado por link simbólico não é lido');
        fs.rmSync(file); fs.writeFileSync(file, '{corrompido');
        assert.equal((await fetch(url)).status, 503);
      });
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});
