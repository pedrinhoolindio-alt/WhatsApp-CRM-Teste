// Mensagem automática fora do expediente: regra pura e servidor real com o dublê do Baileys.
// Dados fictícios; nenhuma mensagem real é enviada.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { startServer, json } from './helpers/server.mjs';
import { OWNER_ENV, ownerLoginBody } from './helpers/owner.mjs';
import {
  decideAwayMessage, isWithinBusinessHours, normalizeAwaySent, normalizeAwaySettings,
  AWAY_FRESH_MS, AWAY_HUMAN_QUIET_MS, AWAY_SENT_RETENTION_MS, DEFAULT_AWAY_SETTINGS
} from '../src/crm/away-message.ts';
import { DEFAULT_SLA_SETTINGS } from '../src/domain/sla-settings.ts';

const THRESHOLDS = DEFAULT_SLA_SETTINGS.thresholds;
// Segunda a sexta, 08:00–18:00 em Fortaleza (UTC-3, sem horário de verão).
const WEEKDAYS = {
  timezone: 'America/Fortaleza',
  businessHours: { days: [1, 2, 3, 4, 5].map(day => ({ day, start: '08:00', end: '18:00' })), holidays: ['2026-12-25'] },
  thresholds: THRESHOLDS
};
const at = iso => Date.parse(iso);
const ON = { enabled: true, text: 'Estamos fora do horário. Respondemos assim que voltarmos.' };
// 2026-12-14 é segunda-feira.
const MON_NIGHT = at('2026-12-14T23:30:00.000Z'); // 20:30 em Fortaleza
const MON_NOON = at('2026-12-14T15:00:00.000Z'); // 12:00 em Fortaleza

describe('Fora do expediente — regra', () => {
  test('dentro/fora do expediente segue dias, horário e feriados de Fortaleza', () => {
    assert.equal(isWithinBusinessHours(MON_NOON, WEEKDAYS), true);
    assert.equal(isWithinBusinessHours(MON_NIGHT, WEEKDAYS), false);
    assert.equal(isWithinBusinessHours(at('2026-12-14T11:00:00.000Z'), WEEKDAYS), true); // 08:00 abre
    assert.equal(isWithinBusinessHours(at('2026-12-14T21:00:00.000Z'), WEEKDAYS), false); // 18:00 fecha
    assert.equal(isWithinBusinessHours(at('2026-12-13T15:00:00.000Z'), WEEKDAYS), false); // domingo
    assert.equal(isWithinBusinessHours(at('2026-12-25T15:00:00.000Z'), WEEKDAYS), false); // feriado
  });

  test('sem horário configurado (24 horas) nunca está fora', () => {
    assert.equal(isWithinBusinessHours(MON_NIGHT, { ...WEEKDAYS, businessHours: null }), true);
    assert.deepEqual(decideAwayMessage({ away: ON, sla: { ...WEEKDAYS, businessHours: null }, nowMs: MON_NIGHT, messageAtMs: MON_NIGHT }), { send: false, reason: 'open' });
  });

  test('manda fora do expediente, não manda dentro nem desligada', () => {
    assert.deepEqual(decideAwayMessage({ away: ON, sla: WEEKDAYS, nowMs: MON_NIGHT, messageAtMs: MON_NIGHT }), { send: true });
    assert.deepEqual(decideAwayMessage({ away: ON, sla: WEEKDAYS, nowMs: MON_NOON, messageAtMs: MON_NOON }), { send: false, reason: 'open' });
    assert.deepEqual(decideAwayMessage({ away: { ...ON, enabled: false }, sla: WEEKDAYS, nowMs: MON_NIGHT, messageAtMs: MON_NIGHT }), { send: false, reason: 'disabled' });
  });

  test('histórico antigo sincronizado não recebe aviso', () => {
    assert.deepEqual(decideAwayMessage({ away: ON, sla: WEEKDAYS, nowMs: MON_NIGHT, messageAtMs: MON_NIGHT - AWAY_FRESH_MS - 1 }), { send: false, reason: 'stale' });
    assert.deepEqual(decideAwayMessage({ away: ON, sla: WEEKDAYS, nowMs: MON_NIGHT, messageAtMs: NaN }), { send: false, reason: 'stale' });
  });

  test('uma vez por período fechado: não repete na mesma noite, avisa de novo na noite seguinte', () => {
    const sameNight = decideAwayMessage({ away: ON, sla: WEEKDAYS, nowMs: MON_NIGHT + 3 * 3600_000, messageAtMs: MON_NIGHT + 3 * 3600_000, lastAwayAtMs: MON_NIGHT });
    assert.deepEqual(sameNight, { send: false, reason: 'already_sent' });
    const nextNight = MON_NIGHT + 24 * 3600_000;
    assert.deepEqual(decideAwayMessage({ away: ON, sla: WEEKDAYS, nowMs: nextNight, messageAtMs: nextNight, lastAwayAtMs: MON_NIGHT }), { send: true });
    // Sexta à noite até segunda cedo é um período só (fim de semana sem expediente).
    const fri = at('2026-12-18T23:00:00.000Z');
    const sun = at('2026-12-20T15:00:00.000Z');
    assert.deepEqual(decideAwayMessage({ away: ON, sla: WEEKDAYS, nowMs: sun, messageAtMs: sun, lastAwayAtMs: fri }), { send: false, reason: 'already_sent' });
  });

  test('atendente respondeu há pouco: não manda; depois de 30 minutos sem resposta humana, manda', () => {
    assert.deepEqual(decideAwayMessage({ away: ON, sla: WEEKDAYS, nowMs: MON_NIGHT, messageAtMs: MON_NIGHT, lastHumanReplyAtMs: MON_NIGHT - 5 * 60_000 }), { send: false, reason: 'human_active' });
    assert.deepEqual(decideAwayMessage({ away: ON, sla: WEEKDAYS, nowMs: MON_NIGHT, messageAtMs: MON_NIGHT, lastHumanReplyAtMs: MON_NIGHT - AWAY_HUMAN_QUIET_MS }), { send: true });
  });

  test('configuração e registro lidos com segurança', () => {
    assert.deepEqual(normalizeAwaySettings(null), { enabled: false, text: DEFAULT_AWAY_SETTINGS.text });
    assert.deepEqual(normalizeAwaySettings({ enabled: true, text: '   ' }), { enabled: false, text: DEFAULT_AWAY_SETTINGS.text });
    assert.equal(normalizeAwaySettings({ enabled: true, text: 'x'.repeat(2000) }).text.length, 1000);
    const now = MON_NIGHT;
    const sent = normalizeAwaySent({ a: new Date(now - 1000).toISOString(), b: 'lixo', c: 5, d: new Date(now - AWAY_SENT_RETENTION_MS - 1).toISOString() }, now);
    assert.deepEqual([...sent.keys()], ['a']);
    assert.equal(normalizeAwaySent([1, 2], now).size, 0);
  });
});

const PHONE_A = '5585999990011';
const PHONE_B = '5585999990012';
const PN_A = PHONE_A + '@s.whatsapp.net';
const PN_B = PHONE_B + '@s.whatsapp.net';
const REGISTER = pathToFileURL(path.resolve('tests/helpers/fake-baileys/register.mjs')).href;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}
async function until(check, ms = 5000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('Condição não atingida a tempo.');
    await sleep(50);
  }
}
function fortalezaDate(offsetDays) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Fortaleza', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + offsetDays * 86_400_000));
}

describe('Fora do expediente — servidor real', () => {
  let srv, workDir, cookie, control, headers;
  const fake = {
    state: async () => json(await fetch(control + '/state', { headers })),
    emit: (event, data) => fetch(control + '/emit', { method: 'POST', headers, body: JSON.stringify({ socket: 'last', event, data }) }).then(r => r.json())
  };
  const api = (method, route, { body, auth = true } = {}) => fetch(srv.base + route, {
    method,
    headers: { 'content-type': 'application/json', ...(auth ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const sent = async () => (await fake.state()).sockets.at(-1).sent;
  const incoming = (jid, id, text) => fake.emit('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: jid, id, fromMe: false }, messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: text } }] });
  const closedToday = { days: [0, 1, 2, 3, 4, 5, 6].map(day => ({ day, start: '00:00', end: '23:59' })), holidays: [fortalezaDate(-1), fortalezaDate(0), fortalezaDate(1)] };

  before(async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-away-'));
    fs.mkdirSync(path.join(workDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(workDir, 'data', 'owner-totp.json'), JSON.stringify({ lastStep: Math.floor(Date.now() / 30_000) - 10 }));
    const authDir = path.join(workDir, 'baileys');
    fs.mkdirSync(authDir, { recursive: true });
    fs.writeFileSync(path.join(authDir, 'creds.json'), JSON.stringify({ registered: true, me: { id: '5500000000000:1@s.whatsapp.net' } }));
    const controlPort = await freePort();
    const token = randomBytes(24).toString('hex');
    srv = await startServer({
      workDir,
      env: {
        NODE_ENV: 'production', ...OWNER_ENV,
        FAKE_BAILEYS_CONTROL_PORT: String(controlPort), FAKE_BAILEYS_CONTROL_TOKEN: token,
        NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${REGISTER}`.trim()
      }
    });
    control = `http://127.0.0.1:${controlPort}`;
    headers = { 'x-fake-token': token };
    const login = await fetch(srv.base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(await ownerLoginBody(srv.base)) });
    assert.equal(login.status, 200);
    cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    await until(async () => (await fake.state()).sockets.length === 1);
    await fake.emit('connection.update', { connection: 'open' });
    await until(async () => (await json(await api('GET', '/api/whatsapp/status'))).connected);
  });
  after(async () => {
    await fetch(control + '/shutdown', { method: 'POST', headers }).catch(() => {});
    await srv?.stop();
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  test('só o administrador vê e altera; ligar exige texto', async () => {
    assert.notEqual((await api('GET', '/api/admin/away', { auth: false })).status, 200);
    assert.notEqual((await api('PUT', '/api/admin/away', { auth: false, body: { enabled: true, text: 'x' } })).status, 200);
    const initial = await json(await api('GET', '/api/admin/away'));
    assert.equal(initial.enabled, false);
    assert.equal(initial.businessHoursConfigured, false);
    assert.equal(initial.openNow, true);
    assert.equal((await api('PUT', '/api/admin/away', { body: { enabled: true, text: '  ' } })).status, 400);
  });

  test('fora do expediente: manda o aviso uma vez, sem a boas-vindas, e não repete', async () => {
    const settings = await api('PUT', '/api/admin/settings', { body: { settings: { businessHours: closedToday, thresholds: THRESHOLDS } } });
    assert.equal(settings.status, 200);
    assert.equal((await api('PUT', '/api/admin/welcome', { body: { enabled: true, text: 'Bem-vindo! Em instantes falamos com você.' } })).status, 200);
    const saved = await json(await api('PUT', '/api/admin/away', { body: { enabled: true, text: 'Olá, {nome}! Estamos fora do horário.' } }));
    assert.equal(saved.enabled, true);
    assert.equal(saved.businessHoursConfigured, true);
    assert.equal(saved.openNow, false);

    await incoming(PN_A, 'AWAY-IN1', 'oi, tem alguém?');
    await until(async () => (await sent()).length === 1);
    await sleep(300);
    assert.equal((await sent()).length, 1, 'só o aviso; a boas-vindas não sai fora do expediente');
    assert.equal((await sent())[0].jid, PN_A);
    const record = JSON.parse(fs.readFileSync(path.join(workDir, 'data', 'away-sent.json'), 'utf8'));
    assert.ok(record[PN_A], 'registro do aviso gravado em disco');
    assert.equal(JSON.stringify(record).includes('fora do horário'), false, 'registro não guarda texto');
    const conversations = await json(await api('GET', '/api/conversations'));
    assert.equal(conversations.find(c => c.id === PN_A)?.lastMessage, 'Olá! Estamos fora do horário.');

    await incoming(PN_A, 'AWAY-IN2', 'alô?');
    await sleep(500);
    assert.equal((await sent()).length, 1, 'mesma noite: não repete');
  });

  test('dentro do expediente: nada de aviso, a boas-vindas volta a sair', async () => {
    assert.equal((await api('PUT', '/api/admin/settings', { body: { settings: { businessHours: null, thresholds: THRESHOLDS } } })).status, 200);
    await incoming(PN_B, 'AWAY-IN3', 'bom dia');
    await until(async () => (await sent()).length === 2);
    await sleep(300);
    assert.equal((await sent()).length, 2);
    assert.equal((await sent())[1].jid, PN_B);
    const record = JSON.parse(fs.readFileSync(path.join(workDir, 'data', 'away-sent.json'), 'utf8'));
    assert.equal(record[PN_B], undefined);
    const conversations = await json(await api('GET', '/api/conversations'));
    assert.equal(conversations.find(c => c.id === PN_B)?.lastMessage, 'Bem-vindo! Em instantes falamos com você.');
  });
});
