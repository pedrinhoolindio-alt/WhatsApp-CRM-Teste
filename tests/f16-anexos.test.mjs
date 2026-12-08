// F1.6 — integridade dos anexos: arquivo, índice, hash, ausência, corrupção e recuperação.
// Dados sintéticos; nenhuma sessão do WhatsApp nem conta do OneDrive.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import express from 'express';
import { verifyMediaFile, auditMediaStore, sha256File, trackPartialFile, isPartialFileActive } from '../src/crm/media-integrity.ts';
import { mediaRoutes } from '../src/crm/routes/media.ts';
import { loadMediaIndexFile, LocalStoreReadError } from '../src/crm/stores.ts';
import { createIncomingHandlers } from '../src/whatsapp/incoming.ts';
import { toPublicMediaAttachment } from '../src/whatsapp/messages.ts';
import { SpreadsheetMirror } from '../src/storage/spreadsheet-mirror.ts';
import { PowerAutomateClient, FlowTableTransport, FlowFileTransport } from '../src/storage/onedrive/power-automate.ts';
import { createOneDriveRepositories } from '../src/storage/onedrive/repositories.ts';
import { createFakeFlow, FAKE_FLOW_URL } from './helpers/fake-flow.mjs';
import { startServer, json } from './helpers/server.mjs';

const ID_A = '0f8fad5b-d9cb-469f-a165-70867728950e';
const ID_B = '1f8fad5b-d9cb-469f-a165-70867728950e';
const ID_C = '2f8fad5b-d9cb-469f-a165-70867728950e';
const sha = data => createHash('sha256').update(data).digest('hex');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'crm-anexos-'));
const entry = (id, data, extra = {}) => ({
  id, kind: 'image', originalName: 'foto.jpg', mimetype: 'image/jpeg', size: Buffer.byteLength(data),
  url: '/api/media/' + id, createdAt: '2026-12-08T00:00:00.000Z', storageName: id + '.jpg', sha256: sha(data), ...extra
});

describe('F1.6 — conferência de um anexo', () => {
  test('íntegro, antigo sem hash, ausente, pasta no lugar, tamanho e conteúdo diferentes, caminho inválido', async () => {
    const dir = tmp();
    try {
      fs.writeFileSync(path.join(dir, ID_A + '.jpg'), 'abc');
      assert.equal((await verifyMediaFile(dir, entry(ID_A, 'abc'))).state, 'ok');

      const { sha256: _omit, ...legacy } = entry(ID_A, 'abc');
      const unverified = await verifyMediaFile(dir, legacy);
      assert.equal(unverified.state, 'unverified');
      assert.equal(unverified.sha256, sha('abc'));

      assert.equal((await verifyMediaFile(dir, entry(ID_B, 'abc'))).state, 'missing');
      fs.mkdirSync(path.join(dir, ID_C + '.jpg'));
      assert.equal((await verifyMediaFile(dir, entry(ID_C, 'abc'))).state, 'not_file');

      fs.writeFileSync(path.join(dir, ID_A + '.jpg'), 'ab');
      assert.equal((await verifyMediaFile(dir, entry(ID_A, 'abc'))).state, 'size_mismatch');
      fs.writeFileSync(path.join(dir, ID_A + '.jpg'), 'abX');
      assert.equal((await verifyMediaFile(dir, entry(ID_A, 'abc'))).state, 'hash_mismatch');

      assert.equal((await verifyMediaFile(dir, entry(ID_A, 'abc', { storageName: '../fora.jpg' }))).state, 'invalid_path');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('link simbólico: diretório no caminho é recusado; arquivo final link não é seguido', async () => {
    const dir = tmp();
    const outside = tmp();
    try {
      fs.writeFileSync(path.join(outside, 'segredo.jpg'), 'abc');
      fs.symlinkSync(outside, path.join(dir, 'sub'));
      assert.equal((await verifyMediaFile(dir, entry(ID_A, 'abc', { storageName: 'sub/segredo.jpg' }))).state, 'invalid_path');
      assert.equal((await verifyMediaFile(dir, entry(ID_A, 'abc', { storageName: 'sub\\segredo.jpg' }))).state, 'invalid_path');
      fs.symlinkSync(path.join(outside, 'segredo.jpg'), path.join(dir, ID_A + '.jpg'));
      assert.equal((await verifyMediaFile(dir, entry(ID_A, 'abc'))).state, 'not_file');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); }
  });
});

describe('F1.6 — índice de anexos', () => {
  test('aceita registro com hash válido ou sem hash; hash malformado interrompe a partida', () => {
    const dir = tmp();
    try {
      const file = path.join(dir, 'media-index.json');
      const { sha256: _omit, ...legacy } = entry(ID_B, 'abc');
      fs.writeFileSync(file, JSON.stringify([entry(ID_A, 'abc'), legacy]));
      const target = new Map();
      loadMediaIndexFile(file, path.join(dir, 'media'), target);
      assert.equal(target.size, 2);
      assert.equal(target.get(ID_A).sha256, sha('abc'));

      for (const bad of ['xyz', sha('abc').toUpperCase(), 123]) {
        fs.writeFileSync(file, JSON.stringify([entry(ID_A, 'abc', { sha256: bad })]));
        assert.throws(() => loadMediaIndexFile(file, path.join(dir, 'media'), new Map()), LocalStoreReadError);
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('o hash não aparece no anexo público', () => {
    const publicMedia = toPublicMediaAttachment(entry(ID_A, 'abc'));
    assert.equal('sha256' in publicMedia, false);
    assert.equal('storageName' in publicMedia, false);
  });

  test('anexo recebido do WhatsApp grava o hash do que foi salvo', async () => {
    const dir = tmp();
    let activeDuringDownload = false;
    let partialName = '';
    try {
      const mediaFiles = new Map();
      const handlers = createIncomingHandlers({
        mediaDir: dir, maxIncomingMediaBytes: 1024, mediaFiles, conversations: new Map(),
        persistMediaIndex: () => {}, processingIncomingMessageIds: new Set(),
        upsertContact: () => ({}), emitConversationEvent: () => {},
        downloadMediaMessage: async () => Readable.from((async function* () {
          yield Buffer.from('jp');
          // Durante o download, o .part está registrado como ativo (a auditoria não o apaga).
          // O arquivo .part é aberto de forma assíncrona: espera ele aparecer.
          let partials = [];
          for (let i = 0; i < 100 && !partials.length; i++) {
            partials = fs.readdirSync(dir).filter(name => name.endsWith('.part'));
            if (!partials.length) await new Promise(r => setTimeout(r, 10));
          }
          activeDuringDownload = partials.length === 1 && isPartialFileActive(partials[0]);
          partialName = partials[0];
          yield Buffer.from('eg');
        })()), baileysLogger: {}
      });
      await handlers.downloadIncomingAttachment({ key: {}, message: { imageMessage: { mimetype: 'image/jpeg' } } }, {});
      assert.equal(activeDuringDownload, true);
      assert.equal(isPartialFileActive(partialName), false, 'registro liberado ao terminar');
      const [stored] = mediaFiles.values();
      assert.equal(stored.sha256, sha('jpeg'));
      assert.equal(await sha256File(path.join(dir, stored.storageName)), stored.sha256);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('F1.6 — download de anexo danificado', () => {
  async function listen(dir, mediaFiles) {
    const app = express();
    app.use((req, _res, next) => { req.crmUser = { id: 'admin', role: 'admin' }; next(); });
    app.use(mediaRoutes({ mediaDir: dir, mediaFiles, conversations: new Map(), canViewConversation: () => true }));
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(r => server.close(r)) };
  }

  test('conteúdo trocado ou truncado responde 409 e não entrega bytes; anexo antigo íntegro é entregue', async () => {
    const dir = tmp();
    const { sha256: _omit, ...legacy } = entry(ID_C, 'old');
    const mediaFiles = new Map([[ID_A, entry(ID_A, 'abc')], [ID_B, entry(ID_B, 'abc')], [ID_C, legacy]]);
    fs.writeFileSync(path.join(dir, ID_A + '.jpg'), 'abX');
    fs.writeFileSync(path.join(dir, ID_B + '.jpg'), 'a');
    fs.writeFileSync(path.join(dir, ID_C + '.jpg'), 'old');
    const srv = await listen(dir, mediaFiles);
    try {
      for (const id of [ID_A, ID_B]) {
        const res = await fetch(srv.base + '/api/media/' + id);
        assert.equal(res.status, 409);
        const body = await res.json();
        assert.match(body.error, /danificado/);
        assert.equal(JSON.stringify(body).includes(dir), false, 'não expõe o caminho');
      }
      const ok = await fetch(srv.base + '/api/media/' + ID_C);
      assert.equal(ok.status, 200);
      assert.equal(await ok.text(), 'old');

      // Recuperação: o arquivo correto volta do backup e o mesmo registro volta a funcionar.
      fs.writeFileSync(path.join(dir, ID_A + '.jpg'), 'abc');
      const restored = await fetch(srv.base + '/api/media/' + ID_A);
      assert.equal(restored.status, 200);
      assert.equal(await restored.text(), 'abc');
      assert.equal(mediaFiles.size, 3, 'nenhum registro foi apagado');
    } finally { await srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('F1.6 — download entrega só os bytes conferidos', () => {
  async function listen(dir, mediaFiles) {
    const app = express();
    app.use((req, _res, next) => { req.crmUser = { id: 'admin', role: 'admin' }; next(); });
    app.use(mediaRoutes({ mediaDir: dir, mediaFiles, conversations: new Map(), canViewConversation: () => true }));
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(r => server.close(r)) };
  }

  /** Executa `change(file)` logo depois que a rota abre o arquivo (simula troca concorrente). */
  async function withChangeAfterOpen(change, run) {
    const original = fs.promises.open;
    fs.promises.open = async (...args) => {
      const handle = await original(...args);
      if (String(args[0]).endsWith('.jpg')) change(String(args[0]), handle);
      return handle;
    };
    try { return await run(); } finally { fs.promises.open = original; }
  }

  test('arquivo alterado no lugar, trocado por outro ou truncado depois de aberto: nenhum byte não conferido sai', async () => {
    const dir = tmp();
    const file = path.join(dir, ID_A + '.jpg');
    const mediaFiles = new Map([[ID_A, entry(ID_A, 'abc')]]);
    const srv = await listen(dir, mediaFiles);
    try {
      // Mesmo arquivo alterado no lugar após a abertura: o conteúdo lido não confere, 409.
      fs.writeFileSync(file, 'abc');
      let res = await withChangeAfterOpen(f => fs.writeFileSync(f, 'XYZ'), () => fetch(srv.base + '/api/media/' + ID_A));
      assert.equal(res.status, 409);
      assert.doesNotMatch(await res.text(), /XYZ/);

      // Truncado após a abertura: 409, nada do arquivo vai na resposta.
      fs.writeFileSync(file, 'abc');
      res = await withChangeAfterOpen(f => fs.truncateSync(f, 1), () => fetch(srv.base + '/api/media/' + ID_A));
      assert.equal(res.status, 409);

      // Trocado por outro arquivo (rename) após a abertura: sai o arquivo aberto e conferido.
      fs.writeFileSync(file, 'abc');
      res = await withChangeAfterOpen(f => { fs.writeFileSync(f + '.novo', 'XYZ'); fs.renameSync(f + '.novo', f); }, () => fetch(srv.base + '/api/media/' + ID_A));
      assert.equal(res.status, 200);
      assert.equal(await res.text(), 'abc');
      assert.equal(res.headers.get('content-length'), '3');
      // O pedido seguinte vê o arquivo trocado e recusa.
      assert.equal((await fetch(srv.base + '/api/media/' + ID_A)).status, 409);
    } finally { await srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('anexo apontando para link simbólico ou diretório-link não é entregue', async () => {
    const dir = tmp();
    const outside = tmp();
    fs.writeFileSync(path.join(outside, 'segredo.jpg'), 'abc');
    fs.symlinkSync(outside, path.join(dir, 'sub'));
    fs.symlinkSync(path.join(outside, 'segredo.jpg'), path.join(dir, ID_B + '.jpg'));
    const mediaFiles = new Map([[ID_A, entry(ID_A, 'abc', { storageName: 'sub/segredo.jpg' })], [ID_B, entry(ID_B, 'abc')]]);
    const srv = await listen(dir, mediaFiles);
    try {
      assert.equal((await fetch(srv.base + '/api/media/' + ID_A)).status, 400);
      assert.equal((await fetch(srv.base + '/api/media/' + ID_B)).status, 404);
    } finally { await srv.close(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); }
  });
});

describe('F1.6 — auditoria da pasta de anexos', () => {
  test('relata ausentes, corrompidos e órfãos; calcula hash dos antigos; remove só .part parados', async () => {
    const dir = tmp();
    try {
      const { sha256: _omit, ...legacy } = entry(ID_C, 'old');
      const mediaFiles = new Map([[ID_A, entry(ID_A, 'abc')], [ID_B, entry(ID_B, 'abc')], [ID_C, legacy],
        ['3f8fad5b-d9cb-469f-a165-70867728950e', entry('3f8fad5b-d9cb-469f-a165-70867728950e', 'abc')]]);
      fs.writeFileSync(path.join(dir, ID_A + '.jpg'), 'abc');
      fs.writeFileSync(path.join(dir, ID_C + '.jpg'), 'old');
      fs.writeFileSync(path.join(dir, '3f8fad5b-d9cb-469f-a165-70867728950e.jpg'), 'abX');
      fs.writeFileSync(path.join(dir, 'sem-indice.jpg'), 'x');
      const stale = path.join(dir, 'parado.part');
      const fresh = path.join(dir, 'baixando.part');
      const slowActive = path.join(dir, 'lento-ativo.part');
      fs.writeFileSync(stale, 'x');
      fs.writeFileSync(fresh, 'x');
      fs.writeFileSync(slowActive, 'x');
      const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
      fs.utimesSync(stale, twoHoursAgo, twoHoursAgo);
      // Download ativo há mais de uma hora sem gravar: continua registrado, não pode sumir.
      fs.utimesSync(slowActive, twoHoursAgo, twoHoursAgo);
      const release = trackPartialFile('lento-ativo.part');
      const before = JSON.stringify([...mediaFiles.values()]);

      const { report, hashes } = await auditMediaStore(dir, mediaFiles);
      release();
      assert.equal(report.total, 4);
      assert.equal(report.ok, 2);
      assert.deepEqual(report.missing, [ID_B]);
      assert.deepEqual(report.corrupt, [{ id: '3f8fad5b-d9cb-469f-a165-70867728950e', reason: 'hash_mismatch' }]);
      assert.equal(report.orphanFiles, 1);
      assert.equal(report.partialFilesRemoved, 1);
      assert.deepEqual([...hashes], [[ID_C, sha('old')]]);
      assert.equal(fs.existsSync(stale), false);
      assert.equal(fs.existsSync(fresh), true, 'download recente não é apagado');
      assert.equal(fs.existsSync(slowActive), true, 'download ativo antigo não é apagado');
      // Depois que o download termina (registro liberado), o resto parado é removido.
      assert.equal((await auditMediaStore(dir, mediaFiles)).report.partialFilesRemoved, 1);
      assert.equal(fs.existsSync(slowActive), false);
      assert.equal(fs.existsSync(path.join(dir, 'sem-indice.jpg')), true, 'órfão não é apagado');
      assert.equal(JSON.stringify([...mediaFiles.values()]), before, 'a auditoria não altera o índice sozinha');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('servidor real: anexo antigo ganha hash no índice e o relatório aparece no status', async () => {
    const workDir = tmp();
    try {
      const dataDir = path.join(workDir, 'data');
      fs.mkdirSync(path.join(dataDir, 'media'), { recursive: true });
      const { sha256: _omit, ...legacy } = entry(ID_A, 'abc');
      fs.writeFileSync(path.join(dataDir, 'media-index.json'), JSON.stringify([legacy, entry(ID_B, 'abc')]));
      fs.writeFileSync(path.join(dataDir, 'media', ID_A + '.jpg'), 'abc');
      const srv = await startServer({ env: { NODE_ENV: 'development', CRM_DEV_AUTH_BYPASS: 'true' }, workDir });
      try {
        let status;
        for (let i = 0; i < 50; i++) {
          status = await json(await fetch(srv.base + '/api/storage/status'));
          if (status.media) break;
          await new Promise(r => setTimeout(r, 100));
        }
        assert.equal(status.backend, 'legacy');
        assert.equal(status.media.total, 2);
        assert.equal(status.media.hashed, 1);
        assert.deepEqual(status.media.missing, [ID_B]);
        const index = JSON.parse(fs.readFileSync(path.join(dataDir, 'media-index.json'), 'utf8'));
        assert.equal(index.find(m => m.id === ID_A).sha256, sha('abc'));
        assert.equal((await fetch(srv.base + '/api/media/' + ID_B)).status, 404);
      } finally { await srv.stop(); }
    } finally { fs.rmSync(workDir, { recursive: true, force: true }); }
  });
});

describe('F1.6 — anexo danificado não vai para o OneDrive', () => {
  test('arquivo local diferente do hash fica retido; os demais seguem e a cópia remota não muda', async () => {
    const dir = tmp();
    try {
      const good = path.join(dir, 'boa.jpg');
      const bad = path.join(dir, 'ruim.jpg');
      fs.writeFileSync(good, 'abc');
      fs.writeFileSync(bad, 'abX');
      const snapshot = {
        contacts: [], conversations: [],
        attachments: [
          { id: 'a1', kind: 'image', originalName: 'ruim.jpg', mimetype: 'image/jpeg', filePath: bad, sha256: sha('abc') },
          { id: 'a2', kind: 'image', originalName: 'boa.jpg', mimetype: 'image/jpeg', filePath: good, sha256: sha('abc') }
        ]
      };
      const fake = createFakeFlow();
      const client = new PowerAutomateClient({ url: FAKE_FLOW_URL, fetch: fake.fetch, sleep: async () => {} });
      const mirror = new SpreadsheetMirror({
        repositories: createOneDriveRepositories({ tables: new FlowTableTransport(client), files: new FlowFileTransport(client) }),
        organizationId: 'org-teste', stateFile: path.join(dir, 'estado.json'), snapshot: () => snapshot, log: () => {}
      });
      assert.equal(await mirror.runOnce(), 1);
      assert.equal(fake.files.size, 1);
      assert.equal([...fake.files.values()][0].data.toString(), 'abc');
      assert.ok(mirror.status().attention.some(text => /a1: o arquivo local não confere com o hash/.test(text)));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
