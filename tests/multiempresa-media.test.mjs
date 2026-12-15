import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { mediaRoutes } from '../src/crm/routes/media.ts';

const COMPANY_A = 'empresa-1';
const COMPANY_B = 'c-0123456789';
const JID_A = '5585999990001@s.whatsapp.net';
const JID_B = JID_A + '#' + COMPANY_B;

async function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-multi-media-'));
  const mediaDir = path.join(root, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  const id = randomUUID();
  const bytes = Buffer.from('conteudo confidencial');
  const storageName = id + '.jpg';
  fs.writeFileSync(path.join(mediaDir, storageName), bytes, { mode: 0o600 });
  const media = {
    id, kind: 'image', originalName: 'foto.jpg', mimetype: 'image/jpeg',
    size: bytes.length, url: '/api/media/' + id,
    createdAt: new Date().toISOString(), storageName,
    sha256: createHash('sha256').update(bytes).digest('hex')
  };
  const conversations = new Map([
    [JID_A, { id: JID_A, name: 'A', phone: '5585999990001', lastMessage: '', time: '', unread: 0,
      messages: [{ id: 'm1', fromMe: false, text: '', time: '', attachment: { id } }] }]
  ]);
  const app = express();
  let activeCompany = COMPANY_A;
  app.use((req, _res, next) => {
    req.crmUser = { id: 'owner', role: 'admin', active: true, companyId: activeCompany };
    next();
  });
  app.use(mediaRoutes({
    mediaDir, mediaFiles: new Map([[id, media]]), conversations,
    canViewConversation: () => true
  }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  return {
    id, media, server, root,
    setCompany: value => { activeCompany = value; },
    get: () => fetch(`http://127.0.0.1:${server.address().port}/api/media/${id}`)
  };
}

test('administrador geral não baixa mídia de outra empresa ao alternar o contexto', async () => {
  const f = await fixture();
  try {
    f.setCompany(COMPANY_B);
    assert.equal((await f.get()).status, 404);
    f.setCompany(COMPANY_A);
    const response = await f.get();
    assert.equal(response.status, 200);
    assert.equal(Buffer.from(await response.arrayBuffer()).toString(), 'conteudo confidencial');
  } finally {
    await new Promise(resolve => f.server.close(resolve));
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('anexo órfão sem conversa proprietária não é baixado nem pelo administrador', async () => {
  const f = await fixture();
  try {
    const app = express();
    app.use((req, _res, next) => {
      req.crmUser = { id: 'owner', role: 'admin', active: true, companyId: COMPANY_A };
      next();
    });
    const orphan = mediaRoutes({
      mediaDir: path.join(f.root, 'media'),
      mediaFiles: new Map([[f.id, f.media]]),
      conversations: new Map(),
      canViewConversation: () => true
    });
    app.use(orphan);
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    try {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/media/${f.id}`);
      assert.equal(response.status, 404);
    } finally { await new Promise(resolve => server.close(resolve)); }
  } finally {
    await new Promise(resolve => f.server.close(resolve));
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});
