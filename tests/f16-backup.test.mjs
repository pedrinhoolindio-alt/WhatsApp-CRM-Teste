// F1.6 — backup e restauração de data/, sem a sessão do WhatsApp. Dados sintéticos.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBackup, verifyBackup, restoreBackup, isSafeManifestPath, BackupError, MANIFEST_NAME } from '../src/ops/data-backup.ts';
import { startServer, json } from './helpers/server.mjs';

const MEDIA_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const PHONE = '5585999990001';
const JID = PHONE + '@s.whatsapp.net';
const ENV = { NODE_ENV: 'development', CRM_DEV_AUTH_BYPASS: 'true' };
const sha = data => createHash('sha256').update(data).digest('hex');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'crm-backup-'));

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/** Pasta de dados sintética com tudo que o CRM grava, mais sessão e temporários. */
function seedData(dataDir) {
  write(path.join(dataDir, 'contacts.json'), JSON.stringify([{ id: PHONE, jid: JID, phone: PHONE, whatsappName: '', crmName: 'Cliente', updatedAt: '2026-12-08T00:00:00.000Z' }]));
  write(path.join(dataDir, 'conversation-assignments.json'), '{}');
  write(path.join(dataDir, 'media-index.json'), JSON.stringify([{ id: MEDIA_ID, kind: 'image', originalName: 'a.jpg', mimetype: 'image/jpeg', size: 3, url: '/api/media/' + MEDIA_ID, createdAt: '2026-12-08T00:00:00.000Z', storageName: MEDIA_ID + '.jpg', sha256: sha('abc') }]));
  write(path.join(dataDir, 'media', MEDIA_ID + '.jpg'), 'abc');
  write(path.join(dataDir, 'planilhas-espelho.json'), '{"contacts":{}}');
  write(path.join(dataDir, 'owner-totp.json'), '{"lastStep":1}');
  // Não podem entrar no backup:
  write(path.join(dataDir, 'sessao', 'creds.json'), '{"segredo":true}');
  write(path.join(dataDir, '.baileys_auth', 'app-state-sync-key-1.json'), '{}');
  write(path.join(dataDir, 'contacts.json.tmp'), 'meio');
  write(path.join(dataDir, 'media', 'x.part'), 'meio');
  write(path.join(dataDir, 'planilhas-espelho.lock'), '{"pid":1}');
}

const EXPECTED = ['contacts.json', 'conversation-assignments.json', 'media-index.json', 'owner-totp.json', 'planilhas-espelho.json', `media/${MEDIA_ID}.jpg`];

function listFiles(dir) {
  const out = [];
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else out.push(path.relative(dir, f).split(path.sep).join('/')); } };
  walk(dir);
  return out.sort();
}

describe('F1.6 — backup de data/', () => {
  test('copia dados, índices e anexos; deixa de fora sessão do WhatsApp, temporários e travas', () => {
    const root = tmp();
    try {
      const dataDir = path.join(root, 'data');
      seedData(dataDir);
      const target = path.join(root, 'backup');
      const manifest = createBackup({ dataDir, target, now: new Date('2026-12-08T12:00:00.000Z') });
      assert.deepEqual(manifest.files.map(f => f.path), EXPECTED, 'índices JSON antes dos anexos');
      assert.deepEqual(manifest.excluded, { whatsappSession: 2, temporary: 3 });
      assert.deepEqual(listFiles(target), [...EXPECTED, MANIFEST_NAME].sort());
      assert.equal(manifest.files.find(f => f.path.startsWith('media/')).sha256, sha('abc'));
      const text = fs.readFileSync(path.join(target, MANIFEST_NAME), 'utf8');
      assert.doesNotMatch(text, /creds|baileys|segredo/);
      assert.equal(fs.statSync(path.join(target, 'contacts.json')).mode & 0o777, 0o600);
      assert.deepEqual(verifyBackup(target).problems, []);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  test('a pasta indicada em WHATSAPP_AUTH_DIR fica de fora mesmo sem creds.json', () => {
    const root = tmp();
    try {
      const dataDir = path.join(root, 'data');
      write(path.join(dataDir, 'contacts.json'), '[]');
      write(path.join(dataDir, 'wa', 'pre-key-1.json'), '{}');
      const manifest = createBackup({ dataDir, target: path.join(root, 'b'), authDir: path.join(dataDir, 'wa') });
      assert.deepEqual(manifest.files.map(f => f.path), ['contacts.json']);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  test('recusa destino com conteúdo, destino dentro de data/ e link simbólico', () => {
    const root = tmp();
    try {
      const dataDir = path.join(root, 'data');
      write(path.join(dataDir, 'contacts.json'), '[]');
      write(path.join(root, 'cheio', 'algo.txt'), 'x');
      assert.throws(() => createBackup({ dataDir, target: path.join(root, 'cheio') }), BackupError);
      assert.equal(fs.readFileSync(path.join(root, 'cheio', 'algo.txt'), 'utf8'), 'x');
      assert.throws(() => createBackup({ dataDir, target: path.join(dataDir, 'backup') }), /dentro da pasta de dados/);
      fs.symlinkSync('/etc/hostname', path.join(dataDir, 'link'));
      assert.throws(() => createBackup({ dataDir, target: path.join(root, 'b2') }), /Link simbólico/);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});

describe('F1.6 — conferência do backup', () => {
  test('acusa arquivo alterado, truncado, ausente, sobrando e sessão do WhatsApp colocada depois', () => {
    const root = tmp();
    try {
      const dataDir = path.join(root, 'data');
      seedData(dataDir);
      const target = path.join(root, 'backup');
      createBackup({ dataDir, target });
      fs.writeFileSync(path.join(target, 'media', MEDIA_ID + '.jpg'), 'abX');
      fs.writeFileSync(path.join(target, 'owner-totp.json'), '{}');
      fs.rmSync(path.join(target, 'contacts.json'));
      write(path.join(target, 'intruso.json'), '{}');
      write(path.join(target, 'auth', 'creds.json'), '{}');
      const problems = verifyBackup(target).problems.map(p => `${p.path} ${p.problem}`).sort();
      assert.deepEqual(problems, ['auth whatsapp_session', 'contacts.json missing', 'intruso.json extra', `media/${MEDIA_ID}.jpg hash`, 'owner-totp.json size']);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  test('manifest ausente, de outro formato ou com caminho para fora é recusado', () => {
    const root = tmp();
    try {
      assert.throws(() => verifyBackup(root), /manifest.json legível/);
      write(path.join(root, MANIFEST_NAME), JSON.stringify({ format: 99, files: [] }));
      assert.throws(() => verifyBackup(root), /formato desconhecido/);
      write(path.join(root, MANIFEST_NAME), JSON.stringify({ format: 1, files: [{ path: '../fora.json', size: 1, sha256: sha('x') }] }));
      assert.throws(() => verifyBackup(root), /registro inválido/);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});

describe('F1.6 — links simbólicos e caminhos no backup', () => {
  test('diretório intermediário ou arquivo do backup trocado por link é acusado e não restaura', () => {
    const root = tmp();
    try {
      const dataDir = path.join(root, 'data');
      seedData(dataDir);
      const backup = path.join(root, 'backup');
      createBackup({ dataDir, target: backup });
      // Cópia idêntica fora do backup; o diretório media do backup vira link para ela.
      const outside = path.join(root, 'fora');
      fs.cpSync(path.join(backup, 'media'), outside, { recursive: true });
      fs.rmSync(path.join(backup, 'media'), { recursive: true });
      fs.symlinkSync(outside, path.join(backup, 'media'));
      let problems = verifyBackup(backup).problems.map(p => `${p.path} ${p.problem}`).sort();
      assert.deepEqual(problems, ['media symlink', `media/${MEDIA_ID}.jpg missing`]);
      assert.throws(() => restoreBackup({ backupDir: backup, dataDir: path.join(root, 'r1') }), /não confere/);
      assert.equal(fs.existsSync(path.join(root, 'r1')), false);

      // Arquivo final trocado por link (mesmo conteúdo).
      fs.rmSync(path.join(backup, 'media'));
      fs.cpSync(outside, path.join(backup, 'media'), { recursive: true });
      fs.copyFileSync(path.join(backup, 'contacts.json'), path.join(outside, 'contacts.json'));
      fs.rmSync(path.join(backup, 'contacts.json'));
      fs.symlinkSync(path.join(outside, 'contacts.json'), path.join(backup, 'contacts.json'));
      problems = verifyBackup(backup).problems.map(p => `${p.path} ${p.problem}`).sort();
      assert.deepEqual(problems, ['contacts.json missing', 'contacts.json symlink']);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  test('caminhos do manifest maliciosos em qualquer sistema são recusados', () => {
    for (const bad of ['C:/x.json', 'C:\\x.json', '\\\\srv\\share\\x', 'a\\..\\x', 'a\u0000b', '/abs.json', '//unc/x', 'a//b', './a', 'a/../b', 'dados.json:fluxo', '']) {
      assert.equal(isSafeManifestPath(bad), false, JSON.stringify(bad));
    }
    for (const good of ['contacts.json', 'media/0f8fad5b.jpg', 'a b/ç.json']) assert.equal(isSafeManifestPath(good), true, good);
    const root = tmp();
    try {
      write(path.join(root, MANIFEST_NAME), JSON.stringify({ format: 1, files: [{ path: 'C:\\Windows\\x', size: 1, sha256: sha('x') }] }));
      assert.throws(() => verifyBackup(root), /registro inválido/);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  test('destino da restauração ou do backup que é link é recusado; pasta temporária alheia não é apagada', () => {
    const root = tmp();
    try {
      const dataDir = path.join(root, 'data');
      seedData(dataDir);
      const backup = path.join(root, 'backup');
      createBackup({ dataDir, target: backup });

      const emptyReal = path.join(root, 'vazia-real');
      fs.mkdirSync(emptyReal);
      fs.symlinkSync(emptyReal, path.join(root, 'link-vazia'));
      assert.throws(() => restoreBackup({ backupDir: backup, dataDir: path.join(root, 'link-vazia') }), /link simbólico/);
      assert.deepEqual(fs.readdirSync(emptyReal), []);
      fs.symlinkSync(path.join(root, 'fora-inexistente'), path.join(root, 'link-fora'));
      assert.throws(() => restoreBackup({ backupDir: backup, dataDir: path.join(root, 'link-fora') }), /link simbólico/);
      assert.equal(fs.existsSync(path.join(root, 'fora-inexistente')), false);
      assert.throws(() => createBackup({ dataDir, target: path.join(root, 'link-vazia') }), /link simbólico/);

      // Uma pasta com o nome antigo de staging (por PID) é de outra execução: fica intacta.
      const foreign = path.join(root, `r.restaurando-${process.pid}`);
      write(path.join(foreign, 'nao-apagar.txt'), 'x');
      restoreBackup({ backupDir: backup, dataDir: path.join(root, 'r') });
      assert.equal(fs.readFileSync(path.join(foreign, 'nao-apagar.txt'), 'utf8'), 'x');
      assert.deepEqual(fs.readdirSync(root).filter(name => name.startsWith('r.restaurando-')), [`r.restaurando-${process.pid}`]);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});

describe('F1.6 — restauração', () => {
  test('restaura numa pasta vazia com o mesmo conteúdo; nunca sobrescreve; backup danificado não restaura nada', () => {
    const root = tmp();
    try {
      const dataDir = path.join(root, 'data');
      seedData(dataDir);
      const backup = path.join(root, 'backup');
      createBackup({ dataDir, target: backup });

      const restored = path.join(root, 'restaurado');
      restoreBackup({ backupDir: backup, dataDir: restored });
      assert.deepEqual(listFiles(restored), EXPECTED.slice().sort());
      for (const file of EXPECTED) assert.equal(fs.readFileSync(path.join(restored, file), 'utf8'), fs.readFileSync(path.join(dataDir, file), 'utf8'));
      assert.equal(fs.existsSync(path.join(restored, 'sessao')), false);

      // Pasta de destino com dados: recusa e não mexe.
      assert.throws(() => restoreBackup({ backupDir: backup, dataDir }), /não está vazia/);
      assert.equal(fs.readFileSync(path.join(dataDir, 'contacts.json.tmp'), 'utf8'), 'meio');

      // Pasta vazia existente é aceita.
      const empty = path.join(root, 'vazia');
      fs.mkdirSync(empty);
      restoreBackup({ backupDir: backup, dataDir: empty });
      assert.deepEqual(listFiles(empty), EXPECTED.slice().sort());

      // Backup danificado: erro e nenhuma pasta criada.
      fs.writeFileSync(path.join(backup, 'media-index.json'), '[]');
      const target = path.join(root, 'nao-criada');
      assert.throws(() => restoreBackup({ backupDir: backup, dataDir: target }), /não confere/);
      assert.equal(fs.existsSync(target), false);
      assert.deepEqual(fs.readdirSync(root).filter(name => name.includes('restaurando')), []);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  test('comandos npm: backup, verify e restore pelo terminal', () => {
    const root = tmp();
    try {
      const dataDir = path.join(root, 'data');
      seedData(dataDir);
      const run = (...args) => spawnSync(process.execPath, ['--import', 'tsx', 'scripts/data-backup.mjs', ...args], {
        cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, CRM_DATA_DIR: dataDir, WHATSAPP_AUTH_DIR: path.join(root, 'auth') }
      });
      const backup = path.join(root, 'b');
      let result = run('backup', backup);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /6 arquivo\(s\)/);
      result = run('verify', backup);
      assert.equal(result.status, 0, result.stderr);
      result = run('restore', backup, path.join(root, 'r'));
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /QR Code/);
      result = run('restore', backup, dataDir);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /não está vazia/);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  test('servidor real: backup com o CRM ligado, restauração em outra pasta e partida com os mesmos dados', async () => {
    const root = tmp();
    try {
      const workA = path.join(root, 'a');
      const dataA = path.join(workA, 'data');
      seedData(dataA);
      fs.rmSync(path.join(dataA, 'contacts.json.tmp'));
      fs.rmSync(path.join(dataA, 'planilhas-espelho.lock'));
      let srv = await startServer({ env: ENV, workDir: workA });
      const backup = path.join(root, 'backup');
      try {
        const put = await fetch(srv.base + '/api/contacts/' + encodeURIComponent(JID), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ crmName: 'Cliente Novo' }) });
        assert.equal(put.status, 200);
        createBackup({ dataDir: dataA, target: backup, authDir: path.join(workA, 'baileys') });
      } finally { await srv.stop(); }

      const workB = path.join(root, 'b');
      restoreBackup({ backupDir: backup, dataDir: path.join(workB, 'data') });
      srv = await startServer({ env: ENV, workDir: workB });
      try {
        const contacts = await json(await fetch(srv.base + '/api/contacts'));
        assert.equal(contacts[0].crmName, 'Cliente Novo');
        const media = await fetch(srv.base + '/api/media/' + MEDIA_ID);
        assert.equal(media.status, 200);
        assert.equal(await media.text(), 'abc');
        assert.equal(fs.existsSync(path.join(workB, 'data', 'sessao')), false);
      } finally { await srv.stop(); }
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});
