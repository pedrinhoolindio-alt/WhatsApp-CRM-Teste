// F1.6: contratos dos arquivos locais, incluindo falha fechada em corrupção.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  loadAssignmentsFile, saveAssignmentsFile, contactKey, loadContactsFile, persistContactsFile,
  upsertContactIn, loadMediaIndexFile, persistMediaIndexFile
} from '../src/crm/stores.ts';

function tempDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'crm-stores-')); }
const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('atribuições', () => {
  test('grava com 0600 e lê de volta', () => {
    const dir = tempDir();
    const file = path.join(dir, 'sub', 'conversation-assignments.json');
    const source = new Map([['a', { assignedTo: 'u1', assignedName: 'Ana', assignedAt: '2026-12-08T00:00:00.000Z', status: 'in_progress' }]]);
    saveAssignmentsFile(file, source);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.existsSync(file + '.tmp'), false);
    const target = new Map();
    loadAssignmentsFile(file, target);
    assert.deepEqual([...target.keys()], ['a']);
    assert.deepEqual(target.get('a'), source.get('a'));
  });

  test('arquivo ausente é permitido, mas JSON corrompido interrompe a leitura e é preservado', () => {
    const dir = tempDir();
    const target = new Map();
    const missing = path.join(dir, 'nada.json');
    loadAssignmentsFile(missing, target);
    assert.equal(target.size, 0);

    const file = path.join(dir, 'ruim.json');
    const corrupt = '{"a":';
    fs.writeFileSync(file, corrupt);
    assert.throws(() => loadAssignmentsFile(file, target), { name: 'LocalStoreReadError' });
    assert.equal(fs.readFileSync(file, 'utf8'), corrupt, 'o original não pode ser removido ou substituído');
    assert.equal(target.size, 0);
  });

  test('registro individual inválido interrompe a leitura e preserva o arquivo', () => {
    const dir = tempDir();
    const file = path.join(dir, 'registro-invalido.json');
    const raw = JSON.stringify({ a: { status: 'perdido' } });
    fs.writeFileSync(file, raw);
    assert.throws(() => loadAssignmentsFile(file, new Map()), { name: 'LocalStoreReadError' });
    assert.equal(fs.readFileSync(file, 'utf8'), raw);
  });

  test('raiz com formato inesperado é tratada como corrupção', () => {
    const dir = tempDir();
    const file = path.join(dir, 'objeto-invalido.json');
    fs.writeFileSync(file, '[]');
    assert.throws(() => loadAssignmentsFile(file, new Map()), { name: 'LocalStoreReadError' });
  });
});

describe('contatos', () => {
  test('chave é o telefone só com dígitos; sem telefone, o jid', () => {
    assert.equal(contactKey('+55 (85) 99999-0000', 'x@s.whatsapp.net'), '5585999990000');
    assert.equal(contactKey('', '123@lid'), '123@lid');
  });

  test('upsert preserva id, nome do CRM e nome do WhatsApp anteriores', () => {
    const contacts = new Map();
    const first = upsertContactIn(contacts, { jid: '123@lid', whatsappName: ' Ana ' }, new Date('2026-12-08T00:00:00Z'));
    assert.deepEqual(first, { id: '123@lid', jid: '123@lid', phone: '', whatsappName: 'Ana', crmName: '', updatedAt: '2026-12-08T00:00:00.000Z' });
    contacts.set(first.id, { ...first, crmName: 'Ana Aluna' });
    const second = upsertContactIn(contacts, { jid: '123@lid', phone: '5585999990000' });
    assert.equal(second.id, '123@lid');
    assert.equal(second.phone, '5585999990000');
    assert.equal(second.whatsappName, 'Ana');
    assert.equal(second.crmName, 'Ana Aluna');
    assert.equal(contacts.size, 1);
  });

  test('grava e lê com permissão privada', () => {
    const dir = tempDir();
    const file = path.join(dir, 'contacts.json');
    const source = new Map([['1', { id: '1', jid: '1@s.whatsapp.net', phone: '1', whatsappName: '', crmName: '', updatedAt: 'x' }]]);
    persistContactsFile(file, source);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const target = new Map();
    loadContactsFile(file, target);
    assert.deepEqual([...target.keys()], ['1']);
  });

  test('registro individual inválido em contatos interrompe a leitura e preserva o arquivo', () => {
    const dir = tempDir();
    const file = path.join(dir, 'contacts-invalid.json');
    const raw = JSON.stringify([{ id: '2' }]);
    fs.writeFileSync(file, raw);
    assert.throws(() => loadContactsFile(file, new Map()), { name: 'LocalStoreReadError' });
    assert.equal(fs.readFileSync(file, 'utf8'), raw);
  });

  test('JSON de contatos corrompido não vira lista vazia nem é sobrescrito', () => {
    const dir = tempDir();
    const file = path.join(dir, 'contacts.json');
    const corrupt = '{';
    fs.writeFileSync(file, corrupt);
    assert.throws(() => loadContactsFile(file, new Map()), { name: 'LocalStoreReadError' });
    assert.equal(fs.readFileSync(file, 'utf8'), corrupt);
  });
});

describe('índice de anexos', () => {
  test('grava e lê com permissão privada', () => {
    const dir = tempDir();
    const file = path.join(dir, 'media-index.json');
    const mediaDir = path.join(dir, 'media');
    const good = { id: UUID, storageName: `${UUID}.jpg`, kind: 'image', size: 10, originalName: 'a.jpg', mimetype: 'image/jpeg', url: `/api/media/${UUID}`, createdAt: '2026-12-08T00:00:00.000Z' };
    persistMediaIndexFile(file, new Map([[UUID, good]]));
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const target = new Map();
    loadMediaIndexFile(file, mediaDir, target);
    assert.deepEqual([...target.keys()], [UUID]);
    assert.ok(fs.statSync(mediaDir).isDirectory());
  });

  test('registro individual inválido no índice interrompe a leitura e preserva o arquivo', () => {
    const dir = tempDir();
    const file = path.join(dir, 'media-index-invalid.json');
    const raw = JSON.stringify([{ id: 'curto' }]);
    fs.writeFileSync(file, raw);
    assert.throws(() => loadMediaIndexFile(file, path.join(dir, 'media'), new Map()), { name: 'LocalStoreReadError' });
    assert.equal(fs.readFileSync(file, 'utf8'), raw);
  });

  test('índice de anexos corrompido não é tratado como vazio nem sobrescrito', () => {
    const dir = tempDir();
    const file = path.join(dir, 'media-index.json');
    const corrupt = '[{"id":';
    fs.writeFileSync(file, corrupt);
    assert.throws(() => loadMediaIndexFile(file, path.join(dir, 'media'), new Map()), { name: 'LocalStoreReadError' });
    assert.equal(fs.readFileSync(file, 'utf8'), corrupt);
  });
});
