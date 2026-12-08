// F1.6 — reinicialização e falha parcial dos arquivos locais (contatos, atendimentos e
// índice de anexos), com o servidor real. Dados sintéticos; nenhuma sessão do WhatsApp.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, json } from './helpers/server.mjs';

const ENV = { NODE_ENV: 'development', CRM_DEV_AUTH_BYPASS: 'true' };
const JID = '5585999990001@s.whatsapp.net';
const PHONE = '5585999990001';
const MEDIA_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

function newWorkDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'crm-f16-')); }
function dataFile(workDir, name) { return path.join(workDir, 'data', name); }
function seed(workDir, name, value) {
  fs.mkdirSync(path.join(workDir, 'data'), { recursive: true });
  fs.writeFileSync(dataFile(workDir, name), typeof value === 'string' ? value : JSON.stringify(value, null, 2));
}
const contact = (crmName, extra = {}) => ({ id: PHONE, jid: JID, phone: PHONE, whatsappName: '', crmName, updatedAt: '2026-12-08T00:00:00.000Z', ...extra });
const putContact = (base, crmName) => fetch(base + '/api/contacts/' + encodeURIComponent(JID), {
  method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ crmName })
});
const listContacts = async base => json(await fetch(base + '/api/contacts'));

describe('F1.6 — reinicialização', () => {
  test('contato confirmado com 200 sobrevive a uma queda imediata (kill -9) e ao reinício', async () => {
    const workDir = newWorkDir();
    try {
      let srv = await startServer({ env: ENV, workDir });
      assert.equal((await putContact(srv.base, 'Cliente Um')).status, 200);
      await srv.crash();
      srv = await startServer({ env: ENV, workDir });
      try {
        const list = await listContacts(srv.base);
        assert.equal(list.length, 1);
        assert.equal(list[0].crmName, 'Cliente Um');
      } finally { await srv.stop(); }
    } finally { fs.rmSync(workDir, { recursive: true, force: true }); }
  });

  test('contatos, atendimentos e índice de anexos gravados antes são carregados na partida', async () => {
    const workDir = newWorkDir();
    try {
      seed(workDir, 'contacts.json', [contact('Cliente Um')]);
      seed(workDir, 'conversation-assignments.json', { [JID]: { assignedTo: 'admin', assignedName: 'Admin', assignedAt: '2026-12-08T00:00:00.000Z', status: 'waiting' } });
      seed(workDir, 'media-index.json', [{ id: MEDIA_ID, kind: 'image', originalName: 'a.jpg', mimetype: 'image/jpeg', size: 3, url: '/api/media/' + MEDIA_ID, createdAt: '2026-12-08T00:00:00.000Z', storageName: MEDIA_ID + '.jpg' }]);
      fs.mkdirSync(path.join(workDir, 'data', 'media'), { recursive: true });
      fs.writeFileSync(path.join(workDir, 'data', 'media', MEDIA_ID + '.jpg'), 'abc');
      const before = fs.readFileSync(dataFile(workDir, 'conversation-assignments.json'), 'utf8');
      const srv = await startServer({ env: ENV, workDir });
      try {
        assert.equal((await listContacts(srv.base))[0].crmName, 'Cliente Um');
        const media = await fetch(srv.base + '/api/media/' + MEDIA_ID);
        assert.equal(media.status, 200);
        assert.equal(await media.text(), 'abc');
        // Atendimentos só ficam visíveis com conversa em memória; o arquivo não é reescrito na partida.
        assert.equal(fs.readFileSync(dataFile(workDir, 'conversation-assignments.json'), 'utf8'), before);
      } finally { await srv.stop(); }
    } finally { fs.rmSync(workDir, { recursive: true, force: true }); }
  });

  test('temporário deixado por uma queda no meio da gravação é ignorado e substituído', async () => {
    const workDir = newWorkDir();
    try {
      seed(workDir, 'contacts.json', [contact('Gravado')]);
      seed(workDir, 'contacts.json.tmp', '[{"id": "metade');
      const srv = await startServer({ env: ENV, workDir });
      try {
        assert.equal((await listContacts(srv.base))[0].crmName, 'Gravado');
        assert.equal((await putContact(srv.base, 'Novo')).status, 200);
        assert.equal(fs.existsSync(dataFile(workDir, 'contacts.json.tmp')), false);
        assert.equal(JSON.parse(fs.readFileSync(dataFile(workDir, 'contacts.json'), 'utf8'))[0].crmName, 'Novo');
      } finally { await srv.stop(); }
    } finally { fs.rmSync(workDir, { recursive: true, force: true }); }
  });

  for (const [name, content] of [
    ['contacts.json', '[{"id": "corte no meio'],
    ['conversation-assignments.json', '[]'],
    ['media-index.json', JSON.stringify([{ id: 'x' }])]
  ]) {
    test(`${name} corrompido: o servidor não sobe e o arquivo fica intacto`, async () => {
      const workDir = newWorkDir();
      try {
        seed(workDir, name, content);
        await assert.rejects(startServer({ env: ENV, workDir }), error => {
          assert.match(error.message, /Arquivo local corrompido/);
          return true;
        });
        assert.equal(fs.readFileSync(dataFile(workDir, name), 'utf8'), content);
      } finally { fs.rmSync(workDir, { recursive: true, force: true }); }
    });
  }
});

describe('F1.6 — falha parcial de gravação', () => {

  test('falha ao gravar E ao recarregar do disco: API passa a responder 503 e o processo encerra; o reinício volta ao último estado gravado', async () => {
    const workDir = newWorkDir();
    try {
      let srv = await startServer({ env: ENV, workDir });
      let confirmed;
      try {
        assert.equal((await putContact(srv.base, 'Confirmado')).status, 200);
        confirmed = fs.readFileSync(dataFile(workDir, 'contacts.json'));
        // Gravação falha (diretório no lugar do temporário) e a recarga também (arquivo ilegível).
        fs.mkdirSync(dataFile(workDir, 'contacts.json.tmp'));
        fs.rmSync(dataFile(workDir, 'contacts.json'));
        fs.mkdirSync(dataFile(workDir, 'contacts.json'));
        const failed = await putContact(srv.base, 'Nunca gravado');
        assert.equal(failed.status, 500);
        assert.doesNotMatch(JSON.stringify(await json(failed)), /EISDIR|contacts\.json|Nunca gravado/);
        // Leituras depois disso não servem a memória não confirmada.
        for (const route of ['/api/contacts', '/api/conversations', '/api/health']) {
          const after = await fetch(srv.base + route);
          assert.equal(after.status, 503, route);
          assert.doesNotMatch(await after.text(), /Nunca gravado/);
        }
        assert.equal(await srv.waitExit(5000), 1);
        assert.match(srv.output, /Armazenamento local indisponível; encerrando para reinício/);
      } finally { await srv.crash(); }
      // Operador corrige o disco devolvendo o último arquivo confirmado.
      fs.rmSync(dataFile(workDir, 'contacts.json'), { recursive: true, force: true });
      fs.rmSync(dataFile(workDir, 'contacts.json.tmp'), { recursive: true, force: true });
      fs.writeFileSync(dataFile(workDir, 'contacts.json'), confirmed);
      srv = await startServer({ env: ENV, workDir });
      try {
        assert.equal((await listContacts(srv.base))[0].crmName, 'Confirmado');
      } finally { await srv.stop(); }
    } finally { fs.rmSync(workDir, { recursive: true, force: true }); }
  });
  test('falha ao gravar contato: responde erro genérico, memória volta ao disco e o reinício confirma', async () => {
    const workDir = newWorkDir();
    try {
      let srv = await startServer({ env: ENV, workDir });
      try {
        assert.equal((await putContact(srv.base, 'Confirmado')).status, 200);
        // Um diretório no lugar do temporário faz a próxima gravação falhar (EISDIR), como um disco com problema.
        fs.mkdirSync(dataFile(workDir, 'contacts.json.tmp'));
        const failed = await putContact(srv.base, 'Nunca gravado');
        assert.equal(failed.status, 500);
        const body = await json(failed);
        assert.equal(body.error, 'Não foi possível salvar o contato.');
        assert.doesNotMatch(JSON.stringify(body), /EISDIR|contacts\.json|\/tmp\//);
        assert.equal((await listContacts(srv.base))[0].crmName, 'Confirmado');
        assert.equal(JSON.parse(fs.readFileSync(dataFile(workDir, 'contacts.json'), 'utf8'))[0].crmName, 'Confirmado');
      } finally { await srv.crash(); }
      fs.rmSync(dataFile(workDir, 'contacts.json.tmp'), { recursive: true, force: true });
      srv = await startServer({ env: ENV, workDir });
      try {
        assert.equal((await listContacts(srv.base))[0].crmName, 'Confirmado');
        assert.equal((await putContact(srv.base, 'Depois da falha')).status, 200);
      } finally { await srv.stop(); }
    } finally { fs.rmSync(workDir, { recursive: true, force: true }); }
  });
});
