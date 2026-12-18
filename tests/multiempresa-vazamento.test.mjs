// Multiempresa, etapa 4: teste de vazamento e migração.
// O CRM sobe com dados "antigos" (de antes das empresas) e uma empresa nova é criada:
// - migração: tudo o que já existia continua inteiro e aparece na empresa 1, sem mudar arquivo;
// - vazamento: nem o atendente da empresa nova (com TODAS as permissões) nem o administrador
//   geral usando a empresa nova enxergam ou alteram qualquer coisa da empresa 1, em nenhuma
//   rota de leitura e em nenhuma ação conhecida. Servidor real; dados fictícios.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, json } from './helpers/server.mjs';
import { OWNER_ENV, TEST_OWNER } from './helpers/owner.mjs';
import { PERMISSIONS, ROUTE_CONTRACT } from '../src/domain/access-contract.ts';

const NO_TOTP = { CRM_OWNER_EMAIL: OWNER_ENV.CRM_OWNER_EMAIL, CRM_OWNER_NAME: OWNER_ENV.CRM_OWNER_NAME, CRM_OWNER_PASSWORD_HASH: OWNER_ENV.CRM_OWNER_PASSWORD_HASH };
const CONFIRM = { confirmPassword: TEST_OWNER.password };
const SECRET = 'SEGREDO-EMPRESA-UM';
const PHONE = '5585911112222';
const JID = PHONE + '@s.whatsapp.net';
const NEW_PASSWORD = 'Horizonte-Azul-Ventania-42';
const AT = '2026-12-01T12:00:00.000Z';

function seedLegacy(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const write = (name, value) => fs.writeFileSync(path.join(dataDir, name), JSON.stringify(value));
  write('conversations.json', [{ id: JID, name: `Cliente ${SECRET}`, phone: PHONE, lastMessage: `oi ${SECRET}`, time: '09:00', unread: 1,
    messages: [{ id: 'M1', fromMe: false, text: `mensagem ${SECRET}`, time: '09:00', at: AT }] }]);
  write('contacts.json', [{ id: PHONE, jid: JID, phone: PHONE, whatsappName: `Zap ${SECRET}`, crmName: `Nome ${SECRET}`, updatedAt: AT }]);
  write('deals.json', { version: 1, deals: [{ id: 'd_legado00000001', name: `Negócio ${SECRET}`, phone: PHONE, email: null, course: null, origin: 'whatsapp',
    campaign: null, objective: null, availability: null, admissionType: null, nextStep: null, nextStepAt: null, conversationId: JID,
    stage: 'lead_recebido', ownerId: 'owner', version: 1, createdAt: AT, createdBy: 'owner', updatedAt: AT, stageHistory: [{ stage: 'lead_recebido', at: AT, by: 'owner' }] }] });
  write('activities.json', { version: 1, activities: [{ id: 'a_legado00000001', clientKey: PHONE, dealId: null, assigneeId: null, kind: 'note',
    title: `Nota ${SECRET}`, body: `corpo ${SECRET}`, dueAt: null, cadenceStep: null, doneAt: null, doneBy: null, version: 1, createdAt: AT, createdBy: 'owner', updatedAt: AT }] });
  write('welcome.json', { enabled: true, text: `Boas-vindas ${SECRET}` });
  write('knowledge.json', { types: ['Produto'], products: [{ id: 'p1', name: `Produto ${SECRET}`, type: 'Produto', price: 'R$ 10', active: true }], notes: `notas ${SECRET}` });
  write('service-menu.json', { enabled: false, greeting: `Menu ${SECRET}`, options: [] });
  write('customer-wait.json', { followUpMinutes: 7, closeMinutes: 9 });
}

function client(base) {
  let cookie = '';
  const api = (method, route, body) => fetch(base + route, {
    method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return {
    api,
    async login(email, password) {
      const res = await api('POST', '/api/auth/login', { email, password });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return res;
    }
  };
}

/** Rotas GET do contrato, com :id trocado pelos ids da empresa 1. */
function readRoutes() {
  return Object.keys(ROUTE_CONTRACT).filter(key => key.startsWith('GET ')).map(key => key.slice(4))
    .map(route => route.replace(':id', encodeURIComponent(JID)))
    .concat([`/api/activities?client=${PHONE}`]);
}

describe('vazamento entre empresas e migração dos dados antigos', () => {
  let srv, owner, agentB, companyB, dataDir, before0;
  before(async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-vazamento-'));
    dataDir = path.join(workDir, 'data');
    seedLegacy(dataDir);
    before0 = Object.fromEntries(fs.readdirSync(dataDir).map(f => [f, fs.readFileSync(path.join(dataDir, f), 'utf8')]));
    srv = await startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP } });
    owner = client(srv.base);
    assert.equal((await owner.login(TEST_OWNER.email, TEST_OWNER.password)).status, 200);
  });
  after(async () => { await srv?.stop(); });

  test('migração: os dados antigos aparecem inteiros na empresa 1, sem mudar os arquivos', async () => {
    const conversations = await json(await owner.api('GET', '/api/conversations'));
    assert.ok(JSON.stringify(conversations).includes(`mensagem ${SECRET}`));
    assert.ok(JSON.stringify(await json(await owner.api('GET', '/api/deals'))).includes(`Negócio ${SECRET}`));
    assert.ok(JSON.stringify(await json(await owner.api('GET', `/api/activities?client=${PHONE}`))).includes(`Nota ${SECRET}`));
    assert.ok(JSON.stringify(await json(await owner.api('GET', '/api/contacts'))).includes(`Nome ${SECRET}`));
    assert.equal((await json(await owner.api('GET', '/api/admin/welcome'))).text, `Boas-vindas ${SECRET}`);
    assert.ok(JSON.stringify(await json(await owner.api('GET', '/api/products'))).includes(`Produto ${SECRET}`));
    for (const [file, content] of Object.entries(before0)) {
      if (file === 'conversations.json') continue; // regravado no formato de sempre ao subir
      assert.equal(fs.readFileSync(path.join(dataDir, file), 'utf8'), content, `${file} não mudou`);
    }
  });

  test('empresa nova e atendente com todas as permissões', async () => {
    companyB = (await json(await owner.api('POST', '/api/admin/companies', { name: 'Empresa Nova' }))).company;
    const created = await json(await owner.api('POST', '/api/admin/users', { ...CONFIRM, email: 'ana@nova.test', name: 'Ana Nova', permissions: [...PERMISSIONS], companyId: companyB.id }));
    assert.equal(created.user.companyId, companyB.id);
    agentB = client(srv.base);
    await agentB.login('ana@nova.test', created.temporaryPassword);
    assert.equal((await agentB.api('POST', '/api/auth/change-password', { currentPassword: created.temporaryPassword, newPassword: NEW_PASSWORD })).status, 200);
    assert.equal((await agentB.login('ana@nova.test', NEW_PASSWORD)).status, 200);
    assert.equal((await owner.api('POST', '/api/auth/company', { companyId: companyB.id })).status, 200);
  });

  test('nenhuma rota de leitura mostra dado da empresa 1', async () => {
    for (const [who, c] of [['atendente da empresa nova', agentB], ['administrador geral na empresa nova', owner]]) {
      for (const route of readRoutes()) {
        if (route.startsWith('/api/admin/audit') || route.startsWith('/api/admin/companies') || route.startsWith('/api/admin/users')) continue; // só do administrador geral, por natureza de todas as empresas
        const res = await c.api('GET', route);
        const body = await res.text();
        assert.ok(!body.includes(SECRET), `${who}: ${route} mostrou dado da empresa 1`);
        assert.ok(!body.includes(PHONE), `${who}: ${route} mostrou o telefone do cliente da empresa 1`);
      }
    }
  });

  test('nenhuma ação alcança dado da empresa 1', async () => {
    for (const c of [agentB, owner]) {
      const id = encodeURIComponent(JID);
      const tries = [
        ['POST', `/api/conversations/${id}/claim`, {}],
        ['POST', `/api/conversations/${id}/assign`, { userId: 'owner' }],
        ['POST', `/api/conversations/${id}/status`, { status: 'closed', expectedVersion: 0 }],
        ['PUT', `/api/conversations/${id}/observations`, { observations: 'x' }],
        ['POST', `/api/conversations/${id}/read`, {}],
        ['PUT', '/api/deals/d_legado00000001', { version: 1, name: 'invadido' }],
        ['POST', '/api/deals/d_legado00000001/stage', { version: 1, stage: 'perdido' }],
        ['PUT', '/api/activities/a_legado00000001', { version: 1, title: 'invadido' }],
        ['DELETE', '/api/activities/a_legado00000001', undefined]
      ];
      for (const [method, route, body] of tries) {
        const res = await c.api(method, route, body);
        assert.ok([400, 403, 404, 409].includes(res.status), `${method} ${route} respondeu ${res.status}`);
      }
      // Editar o "mesmo" contato só cria/edita o da empresa nova; o da empresa 1 não muda.
      await c.api('PUT', `/api/contacts/${PHONE}`, { crmName: 'Nome da empresa nova', phone: PHONE, phoneUnchanged: true });
    }
    await owner.api('POST', '/api/auth/company', { companyId: 'empresa-1' });
    const contacts = JSON.stringify(await json(await owner.api('GET', '/api/contacts')));
    assert.ok(contacts.includes(`Nome ${SECRET}`) && !contacts.includes('Nome da empresa nova'));
    const deals = JSON.stringify(await json(await owner.api('GET', '/api/deals')));
    assert.ok(deals.includes(`Negócio ${SECRET}`) && !deals.includes('invadido'));
    const acts = JSON.stringify(await json(await owner.api('GET', `/api/activities?client=${PHONE}`)));
    assert.ok(acts.includes(`Nota ${SECRET}`) && !acts.includes('invadido'));
    const conv = (await json(await owner.api('GET', '/api/conversations')))[0];
    assert.notEqual(conv.status, 'closed');
    assert.ok(!conv.assignedTo);
  });
});
