// F1.4 parte 6: sincronização de contatos, limpeza do nome da própria conta e status de
// mensagens extraídos do startWhatsApp para src/whatsapp/contact-sync.ts.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { syncWhatsAppContacts, clearOwnWhatsAppName, handleMessageStatusUpdates } from '../src/whatsapp/contact-sync.ts';

const JID = '5585999990001@s.whatsapp.net';
function makeDeps() {
  const events = []; let persisted = 0;
  return {
    contacts: new Map(),
    conversations: new Map([[JID, { id: JID, name: 'Antigo', phone: '5585999990001', lastMessage: '', time: '', unread: 0, messages: [{ id: 'M1', fromMe: true, text: 'oi', time: '' }] }]]),
    persistContacts: () => { persisted++; },
    emitConversationEvent: (event, payload, chatId) => events.push({ event, payload, chatId }),
    events, persisted: () => persisted
  };
}

describe('sincronização de contatos do WhatsApp', () => {
  test('usa só "name" (agenda), atualiza conversa e grava uma vez', () => {
    const deps = makeDeps();
    syncWhatsAppContacts([{ id: JID, name: ' Ana ', notify: 'ignorado' }, { id: '1@lid', notify: 'só pushName' }], deps);
    assert.deepEqual([...deps.contacts.keys()], ['5585999990001']);
    assert.equal(deps.contacts.get('5585999990001').whatsappName, 'Ana');
    assert.equal(deps.conversations.get(JID).name, 'Ana');
    assert.equal(deps.persisted(), 1);
    assert.equal(deps.events[0].event, 'whatsapp:contact-updated');
  });

  test('preserva id e nome do CRM; lista vazia não grava', () => {
    const deps = makeDeps();
    deps.contacts.set('X', { id: 'X', jid: JID, phone: '5585999990001', whatsappName: '', crmName: 'Cliente', updatedAt: '' });
    syncWhatsAppContacts([{ id: JID, name: 'Ana' }], deps);
    assert.equal(deps.contacts.get('X').crmName, 'Cliente');
    syncWhatsAppContacts([], deps);
    assert.equal(deps.persisted(), 1);
  });
});

describe('nome da própria conta', () => {
  test('apaga o nome igual ao da conta (sem diferenciar maiúsculas) e volta ao nome do CRM', () => {
    const deps = makeDeps();
    deps.contacts.set('5585999990001', { id: '5585999990001', jid: JID, phone: '5585999990001', whatsappName: 'PEDRO', crmName: 'Cliente', updatedAt: '' });
    clearOwnWhatsAppName({ name: 'Pedro' }, deps);
    assert.equal(deps.contacts.get('5585999990001').whatsappName, '');
    assert.equal(deps.conversations.get(JID).name, 'Cliente');
    assert.equal(deps.events[0].payload.clearWhatsappName, true);
    assert.equal(deps.persisted(), 1);
  });

  test('sem nome da conta nada muda', () => {
    const deps = makeDeps();
    clearOwnWhatsAppName(undefined, deps);
    assert.equal(deps.persisted(), 0);
  });
});

describe('status das mensagens', () => {
  test('repassa status conhecido à conversa dona; falha leva os códigos do stub', () => {
    const deps = makeDeps();
    handleMessageStatusUpdates([
      { key: { id: 'M1' }, update: { status: 3 } },
      { key: { id: 'M1' }, update: { status: 0, messageStubParameters: [463] } },
      { key: { id: 'OUTRA' }, update: { status: 4 } },
      { key: { id: 'M1' }, update: {} }
    ], deps);
    assert.deepEqual(deps.events.map(e => [e.event, e.payload.statusName, e.payload.errorCode, e.chatId]), [
      ['whatsapp:message-status', 'delivered', null, JID],
      ['whatsapp:message-status', 'failed', '463', JID]
    ]);
  });
});
