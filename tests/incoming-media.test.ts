import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { Readable, Writable } from 'node:stream';
import { after, before, test } from 'node:test';
import { assertIncomingMediaLength, pipelineIncomingMedia, resolveMediaFilePath, sanitizeIncomingFilename, sendMediaFile } from '../src/incoming-media.js';

let tempDir: string;
let mediaPath: string;
let server: http.Server;
let baseUrl: string;

before(async () => {
  tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'conversacrm-media-'));
  mediaPath = path.join(tempDir, 'sample.bin');
  await fsp.writeFile(mediaPath, Buffer.alloc(2 * 1024 * 1024, 7));
  const app = express();
  app.get('/api/media/:id', (_req, res) => {
    sendMediaFile(res, mediaPath, { kind: 'document', originalName: 'Relatório – João “Ação” 📎.pdf', mimetype: 'application/pdf' }, error => {
      if (!res.headersSent && !res.destroyed) res.status(500).end(error.message);
    });
  });
  server = app.listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind a TCP port');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  await fsp.rm(tempDir, { recursive: true, force: true });
});

test('sanitiza controles bidirecionais e trunca por caractere Unicode', () => {
  const sanitized = sanitizeIncomingFilename('A'.repeat(119) + '📎' + '\u200f' + '.pdf', 'arquivo');
  assert.equal(Array.from(sanitized).length, 120);
  assert.ok(!/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(sanitized));
  assert.equal(sanitizeIncomingFilename('../contrato.pdf', 'arquivo'), 'contrato.pdf');
});

test('recusa fileLength declarado acima do limite antes do download', () => {
  assert.throws(() => assertIncomingMediaLength(1025, 1024), /excede o limite/);
  assert.doesNotThrow(() => assertIncomingMediaLength(1024, 1024));
});

test('pipeline propaga erro de escrita sem derrubar o processo', async () => {
  const source = Readable.from([Buffer.from('conteúdo')]);
  const diskFailure = fs.createWriteStream(path.join(tempDir, 'missing-directory', 'unwritable.part'));
  await assert.rejects(pipelineIncomingMedia(source, diskFailure, 1024), /ENOENT/);
  assert.ok((await fsp.stat(tempDir)).isDirectory(), 'o processo continua executando após a falha real de escrita');
});

test('GET de mídia retorna HTTP 200 e Content-Disposition Unicode', async () => {
  const response = await fetch(baseUrl + '/api/media/test');
  assert.equal(response.status, 200);
  const disposition = response.headers.get('content-disposition') || '';
  assert.match(disposition, /filename\*=UTF-8''/);
  assert.match(disposition, /Relat%C3%B3rio/);
  assert.match(disposition, /Jo%C3%A3o/);
  assert.match(disposition, /%F0%9F%93%8E/);
  await response.arrayBuffer();
});

test('GET de mídia respeita Range e retorna 206', async () => {
  const response = await fetch(baseUrl + '/api/media/test', { headers: { Range: 'bytes=0-99' } });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 0-99/2097152');
  assert.equal((await response.arrayBuffer()).byteLength, 100);
});

test('bloqueia traversal no caminho do armazenamento', () => {
  assert.equal(resolveMediaFilePath(tempDir, '../outside.txt'), null);
  assert.equal(resolveMediaFilePath(tempDir, path.resolve(tempDir, '../outside.txt')), null);
  assert.equal(resolveMediaFilePath(tempDir, 'valid-file.pdf'), path.join(tempDir, 'valid-file.pdf'));
});

test('60 downloads cancelados não deixam descritores de arquivo acumulados', async () => {
  const fdDir = '/proc/self/fd';
  if (!fs.existsSync(fdDir)) return;
  const countDescriptors = () => fs.readdirSync(fdDir).length;
  const beforeCount = countDescriptors();
  for (let i = 0; i < 60; i++) {
    await new Promise<void>(resolve => {
      const request = http.get(baseUrl + '/api/media/' + i, response => {
        response.once('data', () => { response.destroy(); resolve(); });
        response.once('aborted', resolve);
        response.once('error', resolve);
        response.once('end', resolve);
      });
      request.once('error', resolve);
    });
  }
  await new Promise(resolve => setTimeout(resolve, 150));
  const afterCount = countDescriptors();
  assert.ok(afterCount <= beforeCount + 3, `descritores antes=${beforeCount}, depois=${afterCount}`);
});
