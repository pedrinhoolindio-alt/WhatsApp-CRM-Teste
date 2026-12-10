import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

const baileysMessagesPath = path.resolve(
  'node_modules/@whiskeysockets/baileys/lib/Socket/messages-send.js'
);

test('Baileys retry patch is installed and validates the participant session once', async () => {
  const source = await fs.readFile(baileysMessagesPath, 'utf8');

  assert.match(source, /CRM_BAILEYS_RETRY_SINGLE_ENCRYPTION_PATCH/);
  assert.match(source, /await assertSessions\(\[participant\.jid\]\);/);

  // The original duplicate fan-out block must no longer be present.
  assert.doesNotMatch(
    source,
    /if \(participant\) \{\s*if \(!isGroup && !isStatus\)[\s\S]{0,260}?devices\.push\(\{\s*user,\s*device,\s*jid: participant\.jid/
  );
});
