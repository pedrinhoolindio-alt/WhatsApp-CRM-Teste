// F1.4: funções extraídas do server.ts para src/whatsapp/messages.ts e retry-cache.ts.
// Estes testes registram o comportamento que já existia (nenhuma regra mudou na extração).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  phoneFromJid, validRecipientJid, unwrapMessage, extractText, sanitizeIncomingFilename, normalizeIncomingMimeType,
  extensionForIncomingMedia, getIncomingMediaDescriptor, toPublicMediaAttachment, isViewOnceMessage, isEphemeralMessage
} from '../src/whatsapp/messages.ts';
import { msgRetryCounterCache, cacheMessageForRetry, getCachedMessageForRetry } from '../src/whatsapp/retry-cache.ts';

describe('identificadores do WhatsApp', () => {
  test('telefone só sai de jid de número (PN ou hosted), nunca de LID ou grupo', () => {
    assert.equal(phoneFromJid('5585999990000@s.whatsapp.net'), '5585999990000');
    assert.equal(phoneFromJid('5585999990000:12@s.whatsapp.net'), '5585999990000');
    assert.equal(phoneFromJid('5585999990000@hosted'), '5585999990000');
    assert.equal(phoneFromJid('123456789@lid'), '');
    assert.equal(phoneFromJid('120363000000000000@g.us'), '');
  });

  test('destinatário válido: PN, LID e hosted; grupo e texto livre não', () => {
    for (const ok of ['5585999990000@s.whatsapp.net', '5585999990000:3@s.whatsapp.net', '123456789@lid', '5585999990000@hosted', '123456789@hosted.lid']) assert.equal(validRecipientJid(ok), true, ok);
    for (const bad of ['120363000000000000@g.us', 'abc@s.whatsapp.net', '1234@s.whatsapp.net', '5585999990000', '']) assert.equal(validRecipientJid(bad), false, bad);
  });
});

describe('conteúdo das mensagens', () => {
  test('desembrulha mensagens temporárias, de visualização única e documento com legenda', () => {
    const inner = { conversation: 'oi' };
    assert.deepEqual(unwrapMessage({ message: { ephemeralMessage: { message: { viewOnceMessageV2: { message: inner } } } } }), inner);
    assert.deepEqual(unwrapMessage({}), {});
  });

  test('texto da mensagem ou rótulo do tipo de mídia', () => {
    assert.equal(extractText({ message: { conversation: '  olá  ' } }), 'olá');
    assert.equal(extractText({ message: { extendedTextMessage: { text: 'link' } } }), 'link');
    assert.equal(extractText({ message: { imageMessage: { caption: 'foto' } } }), 'foto');
    assert.equal(extractText({ message: { imageMessage: {} } }), '[Imagem recebida]');
    assert.equal(extractText({ message: { audioMessage: {} } }), '[Áudio recebido]');
    assert.equal(extractText({ message: { locationMessage: {} } }), '[Localização recebida]');
    assert.equal(extractText({ message: { protocolMessage: {} } }), '[Mensagem não textual]');
  });

  test('visualização única e mensagem temporária são reconhecidas', () => {
    assert.equal(isViewOnceMessage({ message: { viewOnceMessageV2: { message: {} } } }), true);
    assert.equal(isViewOnceMessage({ message: { ephemeralMessage: { message: { viewOnceMessage: { message: {} } } } } }), true);
    assert.equal(isViewOnceMessage({ message: { conversation: 'oi' } }), false);
    assert.equal(isEphemeralMessage({ message: { ephemeralMessage: { message: {} } } }), true);
    assert.equal(isEphemeralMessage({ message: { conversation: 'oi' } }), false);
  });
});

describe('anexos recebidos', () => {
  test('nome de arquivo sem caminho, sem caracteres proibidos e sem ponto inicial', () => {
    assert.equal(sanitizeIncomingFilename('../../etc/passwd', 'x.bin'), 'passwd');
    assert.equal(sanitizeIncomingFilename('C:\\\\pasta\\\\nota<1>.pdf', 'x.bin'), 'nota_1_.pdf');
    assert.equal(sanitizeIncomingFilename('.oculto', 'x.bin'), 'oculto');
    assert.equal(sanitizeIncomingFilename('', 'padrao.bin'), 'padrao.bin');
    assert.equal(sanitizeIncomingFilename('a'.repeat(300), 'x.bin').length, 120);
    const bidi = String.fromCharCode(0x202e);
    assert.equal(sanitizeIncomingFilename('relatorio' + bidi + '.pdf', 'x.bin'), 'relatorio.pdf');
    const unicode = sanitizeIncomingFilename('a'.repeat(119) + '📎' + '.pdf', 'x.bin');
    assert.equal(Array.from(unicode).length, 120);
  });

  test('tipo MIME só da lista permitida; documento só PDF', () => {
    assert.equal(normalizeIncomingMimeType('image/JPEG; charset=x', 'image'), 'image/jpeg');
    assert.equal(normalizeIncomingMimeType('text/html', 'image'), 'application/octet-stream');
    assert.equal(normalizeIncomingMimeType('application/pdf', 'document'), 'application/pdf');
    assert.equal(normalizeIncomingMimeType('application/zip', 'document'), 'application/octet-stream');
  });

  test('extensão pelo tipo; documento mantém extensão simples do nome', () => {
    assert.equal(extensionForIncomingMedia('image', 'image/png', 'x'), '.png');
    assert.equal(extensionForIncomingMedia('audio', 'application/octet-stream', 'x.ogg'), '.bin');
    assert.equal(extensionForIncomingMedia('document', 'application/octet-stream', 'planilha.XLSX'), '.xlsx');
    assert.equal(extensionForIncomingMedia('document', 'application/octet-stream', 'sem-extensao'), '.bin');
  });

  test('descritor de mídia recebida', () => {
    assert.deepEqual(getIncomingMediaDescriptor({ message: { imageMessage: { mimetype: 'image/jpeg' } } }), { kind: 'image', originalName: 'imagem.jpg', mimetype: 'image/jpeg', extension: '.jpg' });
    assert.deepEqual(getIncomingMediaDescriptor({ message: { imageMessage: { mimetype: 'image/jpeg', fileLength: 2048 } } }), { kind: 'image', originalName: 'imagem.jpg', mimetype: 'image/jpeg', extension: '.jpg', fileLength: 2048 });
    assert.deepEqual(getIncomingMediaDescriptor({ message: { documentMessage: { mimetype: 'application/zip', fileName: 'a.zip' } } }), { kind: 'document', originalName: 'a.zip', mimetype: 'application/octet-stream', extension: '.zip' });
    assert.equal(getIncomingMediaDescriptor({ message: { conversation: 'oi' } }), null);
  });

  test('versão pública do anexo não expõe o nome no disco', () => {
    const stored = { id: 'a', kind: 'image', originalName: 'f.jpg', mimetype: 'image/jpeg', size: 1, url: '/api/media/a', createdAt: 'x', storageName: 'segredo.jpg' };
    assert.equal('storageName' in toPublicMediaAttachment(stored), false);
  });
});

describe('caches de reenvio', () => {
  test('contador de retry guarda número e apaga', () => {
    msgRetryCounterCache.set('k', 3);
    assert.equal(msgRetryCounterCache.get('k'), 3);
    msgRetryCounterCache.del('k');
    assert.equal(msgRetryCounterCache.get('k'), undefined);
  });

  test('mensagem recente é achada pelo jid principal ou alternativo', () => {
    const message = { key: { id: 'ID1', remoteJid: '123@lid', remoteJidAlt: '5585999990000@s.whatsapp.net' }, message: { conversation: 'oi' } };
    cacheMessageForRetry(message);
    assert.deepEqual(getCachedMessageForRetry({ id: 'ID1', remoteJid: '123@lid' }), { conversation: 'oi' });
    assert.deepEqual(getCachedMessageForRetry({ id: 'ID1', remoteJid: '5585999990000@s.whatsapp.net' }), { conversation: 'oi' });
    assert.equal(getCachedMessageForRetry({ id: 'NAO', remoteJid: '123@lid' }), undefined);
  });
});
