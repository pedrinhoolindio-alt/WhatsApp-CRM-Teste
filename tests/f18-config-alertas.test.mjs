// F1.8 — ADR-002, seção 8A (PR 7a): horário de atendimento e limites dos alertas de tempo.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, json } from './helpers/server.mjs';
import { OWNER_ENV, TEST_OWNER } from './helpers/owner.mjs';
import { DEFAULT_SLA_SETTINGS, changedSections, validateSlaSettings, isValidDate } from '../src/domain/sla-settings.ts';
import { readSettingsFile, SettingsStore } from '../src/crm/routes/settings.ts';
import { formError, formOf, settingsOf } from '../src/ui/sla-settings-view.ts';

const NO_TOTP = { CRM_OWNER_EMAIL: OWNER_ENV.CRM_OWNER_EMAIL, CRM_OWNER_NAME: OWNER_ENV.CRM_OWNER_NAME, CRM_OWNER_PASSWORD_HASH: OWNER_ENV.CRM_OWNER_PASSWORD_HASH };
const copy = value => JSON.parse(JSON.stringify(value));
const valid = () => ({
  businessHours: { days: [{ day: 5, start: '08:00', end: '17:00' }, { day: 1, start: '08:00', end: '18:00' }], holidays: ['2026-12-25', '2026-12-24'] },
  thresholds: copy(DEFAULT_SLA_SETTINGS.thresholds)
});

describe('validação do horário e dos limites (regras puras)', () => {
  test('valores iniciais da seção 8A: 24 horas e os limites da tabela', () => {
    const checked = validateSlaSettings(copy(DEFAULT_SLA_SETTINGS));
    assert.equal(checked.ok, true);
    assert.equal(checked.value.businessHours, null);
    assert.deepEqual(checked.value.thresholds, { tme: { attention: 5, breach: 15 }, tpr: { attention: 2, breach: 5 }, tma: { attention: 30, breach: 60 }, noReply: { attention: 5, breach: 15 } });
    assert.equal(checked.value.timezone, 'America/Fortaleza');
  });

  test('válido: ordena dias e datas e descarta campos extras', () => {
    const input = valid();
    input.extra = 'x';
    input.businessHours.days[0].note = 'y';
    const checked = validateSlaSettings(input);
    assert.equal(checked.ok, true);
    assert.deepEqual(checked.value.businessHours, { days: [{ day: 1, start: '08:00', end: '18:00' }, { day: 5, start: '08:00', end: '17:00' }], holidays: ['2026-12-24', '2026-12-25'] });
    assert.equal('extra' in checked.value, false);
  });

  test('cada regra da seção 8A recusa o valor fora dela', () => {
    const cases = {
      'dia 7': s => { s.businessHours.days[0].day = 7; },
      'dia repetido': s => { s.businessHours.days[1].day = 5; },
      'dia fracionado': s => { s.businessHours.days[0].day = 1.5; },
      'sem dias': s => { s.businessHours.days = []; },
      'hora sem zero': s => { s.businessHours.days[0].start = '8:00'; },
      'hora 24:00': s => { s.businessHours.days[0].end = '24:00'; },
      'início igual ao fim': s => { s.businessHours.days[0].end = '08:00'; },
      'início depois do fim': s => { s.businessHours.days[0].start = '18:00'; },
      'data inexistente': s => { s.businessHours.holidays = ['2026-02-30']; },
      'data em outro formato': s => { s.businessHours.holidays = ['25/12/2026']; },
      'data repetida': s => { s.businessHours.holidays = ['2026-12-25', '2026-12-25']; },
      '367 datas': s => { s.businessHours.holidays = Array.from({ length: 367 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10)); },
      'limite 0': s => { s.thresholds.tme.attention = 0; },
      'limite 1441': s => { s.thresholds.tma.breach = 1441; },
      'limite fracionado': s => { s.thresholds.tpr.attention = 1.5; },
      'limite em texto': s => { s.thresholds.tpr.attention = '2'; },
      'atenção igual ao estouro': s => { s.thresholds.noReply.attention = 15; },
      'atenção maior que o estouro': s => { s.thresholds.tme.attention = 20; },
      'indicador faltando': s => { delete s.thresholds.tma; },
      'indicador desconhecido': s => { s.thresholds.sla = { attention: 1, breach: 2 }; },
      'outro fuso': s => { s.timezone = 'America/Sao_Paulo'; },
      'horário não é objeto': s => { s.businessHours = 'comercial'; }
    };
    for (const [name, change] of Object.entries(cases)) {
      const input = valid();
      change(input);
      const checked = validateSlaSettings(input);
      assert.equal(checked.ok, false, name);
      assert.ok(checked.error.length > 0, name);
    }
    assert.equal(validateSlaSettings(null).ok, false);
    assert.equal(validateSlaSettings([]).ok, false);
    const max = valid();
    max.businessHours.holidays = Array.from({ length: 366 }, (_, i) => new Date(Date.UTC(2028, 0, 1 + i)).toISOString().slice(0, 10));
    assert.equal(validateSlaSettings(max).ok, true, '366 datas (ano bissexto) passam');
    assert.equal(isValidDate('2028-02-29'), true);
    assert.equal(isValidDate('2026-02-29'), false);
  });

  test('auditoria: só os nomes das partes alteradas, sem os valores', () => {
    const before = validateSlaSettings(copy(DEFAULT_SLA_SETTINGS)).value;
    const after = validateSlaSettings(valid()).value;
    assert.deepEqual(changedSections(before, before), []);
    assert.deepEqual(changedSections(before, after), ['businessHours']);
    after.thresholds.tpr = { attention: 3, breach: 6 };
    assert.deepEqual(changedSections(before, after), ['businessHours', 'thresholds.tpr']);
  });

  test('formulário: ida e volta sem perda e o mesmo erro do servidor', () => {
    const defaults = formOf(copy(DEFAULT_SLA_SETTINGS));
    assert.equal(defaults.allDay, true);
    assert.deepEqual(validateSlaSettings(settingsOf(defaults)).value, validateSlaSettings(copy(DEFAULT_SLA_SETTINGS)).value);
    const saved = validateSlaSettings(valid()).value;
    const form = formOf(saved);
    assert.deepEqual(form.days.map(d => d.enabled), [false, true, false, false, false, true, false]);
    assert.deepEqual(validateSlaSettings(settingsOf(form)).value, saved);
    assert.equal(formError(form), null);
    form.thresholds.tme.attention = '15';
    assert.match(formError(form), /atenção precisa ser menor/);
    form.thresholds.tme.attention = '5 min';
    assert.match(formError(form), /minutos inteiros/);
    form.thresholds.tme.attention = '5';
    form.holidaysText = '2026-12-25\n2026-13-01';
    assert.match(formError(form), /2026-13-01/);
  });
});

describe('isolamento de configurações SLA por empresa', () => {
  test('cada empresa lê e grava seu próprio arquivo, preservando o legado da empresa principal', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-sla-multi-'));
    try {
      const file = path.join(root, 'settings.json');
      const store = new SettingsStore(file);
      const companyB = 'c-0123456789';
      const companyC = 'c-abcdef0123';
      const a = copy(DEFAULT_SLA_SETTINGS);
      a.thresholds.tme = { attention: 4, breach: 12 };
      const b = copy(DEFAULT_SLA_SETTINGS);
      b.thresholds.tme = { attention: 7, breach: 20 };
      store.save(a, 'owner', new Date('2026-12-14T12:00:00.000Z'), 'empresa-1');
      store.save(b, 'owner', new Date('2026-12-14T12:01:00.000Z'), companyB);
      assert.deepEqual(store.get('empresa-1').settings, a);
      assert.deepEqual(store.get(companyB).settings, b);
      assert.deepEqual(store.get(companyC).settings, DEFAULT_SLA_SETTINGS);
      assert.ok(fs.existsSync(file));
      assert.ok(fs.existsSync(path.join(root, 'empresas', companyB, 'settings.json')));
      assert.equal(fs.existsSync(path.join(root, 'empresas', companyC, 'settings.json')), false);
      const reopened = new SettingsStore(file);
      assert.deepEqual(reopened.get('empresa-1').settings, a);
      assert.deepEqual(reopened.get(companyB).settings, b);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('configurações no servidor real', () => {
  let srv, workDir, owner, agent;
  const call = (cookie, method, route, body) => fetch(srv.base + route, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const auditText = () => { const dir = path.join(srv.dataDir, 'audit'); return fs.existsSync(dir) ? fs.readdirSync(dir).map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('') : ''; };
  const auditEvents = () => auditText().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const file = () => path.join(srv.dataDir, 'settings.json');
  async function login(email, password) {
    const res = await call('', 'POST', '/api/auth/login', { email, password });
    assert.equal(res.status, 200);
    return res.headers.get('set-cookie').split(';')[0];
  }
  async function boot() {
    srv = await startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP } });
    owner = await login(TEST_OWNER.email, TEST_OWNER.password);
  }
  before(async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-f18-config-'));
    await boot();
    const created = await call(owner, 'POST', '/api/admin/users', { email: 'lia@exemplo.test', name: 'Lia', permissions: ['queue.view', 'queue.claim', 'conversations.assign', 'alerts.view_all'], confirmPassword: TEST_OWNER.password });
    const { temporaryPassword } = await json(created);
    const temp = await login('lia@exemplo.test', temporaryPassword);
    const changed = await call(temp, 'POST', '/api/auth/change-password', { currentPassword: temporaryPassword, newPassword: 'Ipe-Amarelo-Floresce-2027' });
    agent = changed.headers.get('set-cookie').split(';')[0];
  });
  after(async () => {
    await srv?.stop();
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  test('sem arquivo: valores iniciais (24 horas)', async () => {
    const res = await call(owner, 'GET', '/api/admin/settings');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = await json(res);
    assert.equal(body.settings.businessHours, null);
    assert.deepEqual(body.settings.thresholds, DEFAULT_SLA_SETTINGS.thresholds);
    assert.deepEqual([body.updatedAt, body.updatedBy], [null, null]);
    assert.equal(fs.existsSync(file()), false, 'ler não cria o arquivo');
  });

  test('conta de atendente (mesmo com todas as caixas de gestão): 403 e recusa na auditoria', async () => {
    assert.equal((await call(agent, 'GET', '/api/admin/settings')).status, 403);
    assert.equal((await call(agent, 'PUT', '/api/admin/settings', { settings: valid() })).status, 403);
    const routes = auditEvents().filter(e => e.action === 'access.denied' && e.target.type === 'settings').map(e => e.details.route).sort();
    assert.deepEqual(routes, ['settings.update', 'settings.view']);
    assert.equal(fs.existsSync(file()), false);
  });

  test('valor inválido: 400 com a mensagem e nada gravado nem auditado', async () => {
    const before = auditText();
    const bad = valid();
    bad.thresholds.tme = { attention: 15, breach: 15 };
    const res = await call(owner, 'PUT', '/api/admin/settings', { settings: bad });
    assert.equal(res.status, 400);
    assert.match((await json(res)).error, /atenção precisa ser menor/);
    assert.equal((await call(owner, 'PUT', '/api/admin/settings', {})).status, 400);
    assert.equal(fs.existsSync(file()), false);
    assert.equal(auditText(), before);
  });

  test('salvar: arquivo 0600 com schema versionado, quem e quando; auditoria com as partes alteradas', async () => {
    const res = await call(owner, 'PUT', '/api/admin/settings', { settings: valid() });
    assert.equal(res.status, 200);
    const body = await json(res);
    assert.equal(body.unchanged, false);
    assert.equal(body.updatedBy, 'owner');
    assert.equal(body.settings.businessHours.days[0].day, 1);
    assert.equal(fs.statSync(file()).mode & 0o777, 0o600);
    const stored = JSON.parse(fs.readFileSync(file(), 'utf8'));
    assert.equal(stored.version, 1);
    assert.deepEqual(stored.settings, body.settings);
    const events = auditEvents().filter(e => e.action === 'settings.update');
    assert.deepEqual(events.map(e => [e.phase, e.result]), [['intent', 'pending'], ['outcome', 'ok']]);
    assert.deepEqual(events[1].details, { changed: ['businessHours'] });
    assert.equal(events[1].target.type, 'settings');
  });

  test('salvar o mesmo valor: não grava nem audita', async () => {
    const fileBefore = fs.readFileSync(file(), 'utf8');
    const auditBefore = auditText();
    const body = await json(await call(owner, 'PUT', '/api/admin/settings', { settings: valid() }));
    assert.equal(body.unchanged, true);
    assert.equal(fs.readFileSync(file(), 'utf8'), fileBefore);
    assert.equal(auditText(), auditBefore);
  });

  test('reinício preserva os valores; arquivo fora do schema impede a partida e fica intacto', async () => {
    await srv.stop();
    await boot();
    const body = await json(await call(owner, 'GET', '/api/admin/settings'));
    assert.equal(body.settings.businessHours.holidays.length, 2);
    assert.equal(body.updatedBy, 'owner');
    await srv.stop();
    for (const broken of ['{', JSON.stringify({ version: 2, settings: DEFAULT_SLA_SETTINGS }), JSON.stringify({ version: 1, settings: { ...copy(DEFAULT_SLA_SETTINGS), thresholds: { tme: { attention: 0, breach: 1 } } }, updatedAt: '2026-12-09T00:00:00.000Z', updatedBy: 'owner' })]) {
      fs.writeFileSync(path.join(workDir, 'data', 'settings.json'), broken);
      assert.throws(() => readSettingsFile(path.join(workDir, 'data', 'settings.json')), /corrompido/);
      await assert.rejects(() => startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP } }), /corrompido/);
      assert.equal(fs.readFileSync(path.join(workDir, 'data', 'settings.json'), 'utf8'), broken, 'arquivo intacto');
    }
    fs.rmSync(path.join(workDir, 'data', 'settings.json'));
    await boot();
  });
});
