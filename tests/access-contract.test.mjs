import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  PERMISSION_CATALOG, ATTENDANT_PRESET, SUPERVISOR_PRESET, OWNER_ONLY_CAPABILITIES,
  validatePermissions, hasPermission, canUseOwnerCapability, conversationAccess,
  canClaimQueue, canReplyInConversation, canAssignConversation, canEditContact,
  isValidConversationTransition, canTransitionConversation,
  ROUTE_ACCESS_CONTRACT, SOCKET_EVENT_ACCESS_CONTRACT,
} from '../src/domain/access-contract.ts';

describe('contrato de permissões ADR-002', () => {
  test('catálogo contém exatamente as permissões delegáveis do ADR', () => {
    assert.deepEqual(Object.keys(PERMISSION_CATALOG), [
      'queue.view', 'queue.claim', 'conversations.view_all', 'conversations.reply_any',
      'conversations.assign', 'conversations.reopen', 'contacts.view_all', 'contacts.edit',
      'reports.view', 'alerts.view_all',
    ]);
  });

  test('modelos são apenas presets e não concedem administração geral', () => {
    assert.deepEqual(ATTENDANT_PRESET, ['queue.view', 'queue.claim']);
    assert.deepEqual(SUPERVISOR_PRESET, Object.keys(PERMISSION_CATALOG));
    assert.ok(OWNER_ONLY_CAPABILITIES.length > 0);
    assert.equal(validatePermissions(['accounts.manage']).valid, false);
  });

  test('recusa permissões desconhecidas e dependências incompletas', () => {
    assert.deepEqual(validatePermissions(['queue.claim']), {
      valid: false, unknown: ['queue.claim requires queue.view'],
    });
    assert.deepEqual(validatePermissions(['conversations.reply_any']), {
      valid: false, unknown: ['conversations.reply_any requires conversations.view_all'],
    });
    assert.deepEqual(validatePermissions(['queue.view', 'queue.view', 'queue.claim']), {
      valid: true, permissions: ['queue.view', 'queue.claim'],
    });
    assert.equal(validatePermissions(['not.real']).valid, false);
  });

  test('owner é único administrador geral; conta inativa não tem permissão', () => {
    const owner = { kind: 'owner', id: 'owner' };
    const inactive = { kind: 'user', id: 'u1', active: false, permissions: ['queue.view'] };
    assert.equal(hasPermission(owner, 'reports.view'), true);
    assert.equal(canUseOwnerCapability(owner, 'accounts.manage'), true);
    assert.equal(canUseOwnerCapability(inactive, 'accounts.manage'), false);
    assert.equal(hasPermission(inactive, 'queue.view'), false);
  });
});

describe('escopo de conversas e fila', () => {
  const attendant = { kind: 'user', id: 'u1', active: true, permissions: ['queue.view', 'queue.claim'] };
  const peer = { kind: 'user', id: 'u2', active: true, permissions: [] };
  const supervisor = { kind: 'user', id: 's1', active: true, permissions: ['conversations.view_all', 'conversations.reply_any'] };

  test('fila dá prévia, nunca acesso ao conteúdo antes de assumir', () => {
    const queued = { assignedTo: null, status: 'queue' };
    assert.equal(conversationAccess(attendant, queued), 'queue_preview');
    assert.equal(conversationAccess(peer, queued), 'none');
    assert.equal(canReplyInConversation(attendant, queued), false);
  });

  test('atendente vê integralmente só o que está atribuído a ele', () => {
    assert.equal(conversationAccess(attendant, { assignedTo: 'u1', status: 'in_progress' }), 'full');
    assert.equal(conversationAccess(attendant, { assignedTo: 'u2', status: 'in_progress' }), 'none');
  });

  test('view_all libera leitura integral; reply_any libera resposta sem assumir', () => {
    const others = { assignedTo: 'u2', status: 'in_progress' };
    assert.equal(conversationAccess(supervisor, others), 'full');
    assert.equal(canReplyInConversation(supervisor, others), true);
    assert.equal(canReplyInConversation(attendant, others), false);
  });

  test('assumir fila exige view + claim', () => {
    assert.equal(canClaimQueue(attendant), true);
    assert.equal(canClaimQueue(peer), false);
    assert.equal(canClaimQueue({ kind: 'user', id: 'u3', active: true, permissions: ['queue.claim'] }), false);
  });

  test('atribuição exige permissão específica; edição de contato exige visibilidade', () => {
    assert.equal(canAssignConversation(attendant), false);
    assert.equal(canAssignConversation({ ...attendant, permissions: ['conversations.assign'] }), true);
    assert.equal(canEditContact(attendant, false), false);
    assert.equal(canEditContact({ ...attendant, permissions: ['contacts.edit'] }, true), true);
  });
});

describe('transições do atendimento', () => {
  const cases = [
    ['queue', 'in_progress', true],
    ['in_progress', 'waiting', true],
    ['waiting', 'in_progress', true],
    ['in_progress', 'closed', true],
    ['waiting', 'closed', true],
    ['closed', 'queue', true],
    ['queue', 'closed', false],
    ['closed', 'waiting', false],
  ];
  for (const [from, to, valid] of cases) {
    test(`transição ${from} -> ${to}: ${valid ? 'válida' : 'inválida'}`, () => {
      assert.equal(isValidConversationTransition(from, to), valid);
    });
  }

  test('fechada só reabre com permissão; atendente altera apenas conversa atribuída', () => {
    const user = { kind: 'user', id: 'u1', active: true, permissions: [] };
    assert.equal(canTransitionConversation(user, { from: 'closed', to: 'queue', assignedTo: 'u1' }), false);
    assert.equal(canTransitionConversation({ ...user, permissions: ['conversations.reopen'] }, { from: 'closed', to: 'queue', assignedTo: 'u2' }), true);
    assert.equal(canTransitionConversation(user, { from: 'in_progress', to: 'waiting', assignedTo: 'u1' }), true);
    assert.equal(canTransitionConversation(user, { from: 'in_progress', to: 'waiting', assignedTo: 'u2' }), false);
  });
});

describe('inventário executável de rotas e eventos', () => {
  test('rotas críticas estão cobertas sem abrir capacidades exclusivas do owner', () => {
    const find = (method, path) => ROUTE_ACCESS_CONTRACT.find(item => item.method === method && item.path === path)?.access;
    assert.equal(find('POST', '/api/whatsapp/connect'), 'owner');
    assert.equal(find('GET', '/api/users'), 'owner');
    assert.equal(find('POST', '/api/conversations/:id/claim'), 'queue.claim');
    assert.equal(find('POST', '/api/conversations/:id/assign'), 'conversations.assign');
    assert.equal(find('POST', '/api/messages/send'), 'conversation_reply');
  });

  test('eventos com dados de conversa são escopados; QR é exclusivo do owner', () => {
    const access = event => SOCKET_EVENT_ACCESS_CONTRACT.find(item => item.event === event)?.access;
    assert.equal(access('whatsapp:qr'), 'owner');
    assert.equal(access('whatsapp:history'), 'conversation_scope');
    assert.equal(access('whatsapp:message'), 'conversation_scope');
    assert.equal(access('whatsapp:message-status'), 'conversation_scope');
  });
});
