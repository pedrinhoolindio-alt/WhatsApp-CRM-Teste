import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import makeWASocket, { useMultiFileAuthState } from '@whiskeysockets/baileys';
import { DEFAULT_CONNECTION_CONFIG } from '../node_modules/@whiskeysockets/baileys/lib/Defaults.js';

const RETRY_PARTICIPANT = '2222222222:3@lid';

async function makeTestSocket(t) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'crm-baileys-retry-'));
  const { state } = await useMultiFileAuthState(dir);
  state.creds.me = {
    id: '1111111111:1@s.whatsapp.net',
    lid: '1111111111:1@lid',
    name: 'CRM retry test'
  };
  state.creds.account = {};

  const sock = makeWASocket({
    ...DEFAULT_CONNECTION_CONFIG,
    auth: state,
    shouldSyncHistoryMessage: () => false
  });

  const client = sock.ws;
  const raw = client.socket;
  if (raw) {
    raw.removeAllListeners();
    raw.on('error', () => {});
    raw.terminate();
  }

  let onClose;
  client.socket = {
    readyState: 1,
    send(_data, callback) { callback(); },
    once(event, listener) {
      if (event === 'close') onClose = listener;
    },
    close() { onClose?.(); }
  };

  const validateSession = t.mock.method(
    sock.signalRepository,
    'validateSession',
    async () => ({ exists: true })
  );
  const encryptMessage = t.mock.method(
    sock.signalRepository,
    'encryptMessage',
    async () => ({ type: 'msg', ciphertext: Buffer.from('encrypted') })
  );
  t.mock.method(sock.signalRepository, 'hasSenderKey', async () => false);

  return {
    sock,
    validateSession,
    encryptMessage,
    async close() {
      try {
        await sock.end(new Error('Retry test completed'));
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  };
}

async function assertSingleRetryEncryption(t, jid, message, options) {
  const fixture = await makeTestSocket(t);
  try {
    await fixture.sock.relayMessage(jid, message, options);
    assert.ok(
      fixture.validateSession.mock.calls.some(call => call.arguments[0] === RETRY_PARTICIPANT),
      'the retry participant session must be validated'
    );
    const callsForParticipant = fixture.encryptMessage.mock.calls.filter(
      call => call.arguments[0]?.jid === RETRY_PARTICIPANT
    );
    assert.equal(
      callsForParticipant.length,
      1,
      'the retry participant must be encrypted exactly once'
    );
  } finally {
    await fixture.close();
  }
}

test('Baileys retry resend encrypts a 1:1 participant exactly once', async t => {
  await assertSingleRetryEncryption(
    t,
    '2222222222@lid',
    { conversation: 'hello' },
    { messageId: 'retry-1on1', participant: { jid: RETRY_PARTICIPANT, count: 1 } }
  );
});

test('Baileys retry resend encrypts a group participant exactly once', async t => {
  await assertSingleRetryEncryption(
    t,
    '120363000000000000@g.us',
    { conversation: 'hello group' },
    { messageId: 'retry-group', participant: { jid: RETRY_PARTICIPANT, count: 2 } }
  );
});
