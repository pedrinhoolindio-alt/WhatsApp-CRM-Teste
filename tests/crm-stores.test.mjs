// F1.4 parte 2: arquivos locais (atribuições, contatos e índice de anexos) extraídos do
// server.ts para src/crm/stores.ts. Registra o comportamento que já existia.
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
  test('grava com 0600 e lê de volta; ignora status inválido e campos fora do tipo', () => {
    const dir = tempDir();
    const file = path.join(dir, 'sub', 'conversation-assignments.json');
    const source = new Map([['a', { assignedTo: 'u1', assignedName: 'Ana', assignedAt: '2026-12-08T00:00:00.000Z', status: 'in_progress' }]]);
    saveAssignmentsFile(file, source);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.existsSync(file + '.tmp'), false);
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    raw.b = { status: 'perdido' };
    raw.c = { status: 'queue', assignedTo: 7 };
    fs.writeFileSync(file, JSON.stringify(raw));
    const target = new Map();
    loadAssignmentsFile(file, target);
    assert.deepEqual([...target.keys()].sort(), ['a', 'c']);
    assert.deepEqual(target.get('a'), source.get('a'));
    assert.deepEqual(target.get('c'), { assignedTo: null, assignedName: null, assignedAt: null, status: 'queue' });
  });

  test('arquivo ausente ou inválido não derruba a leitura', () => {
    const dir = tempDir();
    const target = new Map();
    loadAssignmentsFile(path.join(dir, 'nada.json'), target);
    fs.writeFileSync(path.join(dir, 'ruim.json'), '{');
    loadAssignmentsFile(path.join(dir, 'ruim.json'), target);
    assert.equal(target.size, 0);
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

  test('grava e lê; linhas sem id ou jid são ignoradas', () => {
    const dir = tempDir();
    const file = path.join(dir, 'contacts.json');
    const source = new Map([['1', { id: '1', jid: '1@s.whatsapp.net', phone: '1', whatsappName: '', crmName: '', updatedAt: 'x' }]]);
    persistContactsFile(file, source);
    const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    rows.push({ id: '2' });
    fs.writeFileSync(file, JSON.stringify(rows));
    const target = new Map();
    loadContactsFile(file, target);
    assert.deepEqual([...target.keys()], ['1']);
  });
});

describe('índice de anexos', () => {
  test('grava e lê; descarta id, nome de arquivo, tipo ou tamanho inválidos', () => {
    const dir = tempDir();
    const file = path.join(dir, 'media-index.json');
    const mediaDir = path.join(dir, 'media');
    const good = { id: UUID, storageName: `${UUID}.jpg`, kind: 'image', size: 10, originalName: 'a.jpg', mimetype: 'image/jpeg' };
    persistMediaIndexFile(file, new Map([[UUID, good]]));
    const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    rows.push({ ...good, id: 'curto' });
    rows.push({ ...good, id: UUID.replace('0f', '1f'), storageName: '../x.jpg' });
    rows.push({ ...good, id: UUID.replace('0f', '2f'), kind: 'zip' });
    rows.push({ ...good, id: UUID.replace('0f', '3f'), size: -1 });
    fs.writeFileSync(file, JSON.stringify(rows));
    const target = new Map();
    loadMediaIndexFile(file, mediaDir, target);
    assert.deepEqual([...target.keys()], [UUID]);
    assert.ok(fs.statSync(mediaDir).isDirectory());
  });
});
