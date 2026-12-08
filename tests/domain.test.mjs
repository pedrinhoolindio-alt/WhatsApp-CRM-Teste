// Regras de negócio puras (src/domain). Fixam o comportamento que antes vivia dentro de
// src/campaigns/engine.ts e as novas regras de envio e autorização.
// Executado com o loader tsx (ver script "test" no package.json).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  normalizePhone, validPhone, phoneKey, isOptOutMessage, campaignRecipientId, isWithinFortalezaSendWindow, evaluateSend
} from '../src/domain/send-policy.ts';
import { canViewConversation, canTransferConversation, canManageUsers, assertSameOrganization } from '../src/domain/authorization.ts';

describe('telefone', () => {
  test('acrescenta 55 a números com 10 ou 11 dígitos e remove máscara', () => {
    assert.equal(normalizePhone('(85) 99999-0000'), '5585999990000');
    assert.equal(normalizePhone('8533330000'), '558533330000');
    assert.equal(normalizePhone('+55 85 99999-0000'), '5585999990000');
    assert.equal(normalizePhone(''), '');
  });
  test('valida de 10 a 15 dígitos', () => {
    assert.equal(validPhone('123456789'), false);
    assert.equal(validPhone('5585999990000'), true);
    assert.equal(validPhone('1234567890123456'), false);
  });
  test('phoneKey é sha256 do telefone (mesmo id usado pelo motor de campanhas antigo)', () => {
    assert.equal(phoneKey('5585999990000'), createHash('sha256').update('5585999990000').digest('hex'));
  });
  test('campaignRecipientId é determinístico por campanha + telefone', () => {
    assert.equal(campaignRecipientId('c1', '5585999990000'), campaignRecipientId('c1', '5585999990000'));
    assert.notEqual(campaignRecipientId('c1', '5585999990000'), campaignRecipientId('c2', '5585999990000'));
  });
});

describe('opt-out por mensagem recebida', () => {
  for (const text of ['SAIR', 'sair', 'Parar.', 'stop', 'Cancelar agora', 'remover', 'Não quero', 'nao me envie mais', 'NÃO QUERO RECEBER']) {
    test(`reconhece "${text}"`, () => assert.equal(isOptOutMessage(text), true));
  }
  for (const text of ['Quero saber mais', 'Pode parar de ligar à tarde?', 'saindo do trabalho', 'oi']) {
    test(`não reconhece "${text}"`, () => assert.equal(isOptOutMessage(text), false));
  }
});

describe('janela de envio de campanhas (America/Fortaleza, UTC-3)', () => {
  test('segunda 08:30 abre, 08:29 fechado', () => {
    assert.equal(isWithinFortalezaSendWindow(new Date('2026-12-07T11:30:00Z')), true);
    assert.equal(isWithinFortalezaSendWindow(new Date('2026-12-07T11:29:00Z')), false);
  });
  test('18:29 aberto, 18:30 fechado', () => {
    assert.equal(isWithinFortalezaSendWindow(new Date('2026-12-07T21:29:00Z')), true);
    assert.equal(isWithinFortalezaSendWindow(new Date('2026-12-07T21:30:00Z')), false);
  });
  test('sábado fechado', () => {
    assert.equal(isWithinFortalezaSendWindow(new Date('2026-12-12T14:00:00Z')), false);
  });
});

describe('evaluateSend: decisão única para todas as rotas de envio', () => {
  const open = new Date('2026-12-07T14:00:00Z');
  const base = { phone: '85999990000', optedOut: false, hasConsent: true, alreadySent: false, now: open };
  test('campanha com consentimento, sem opt-out, na janela: permitido', () => {
    assert.deepEqual(evaluateSend({ ...base, kind: 'campaign' }), { allowed: true });
  });
  test('opt-out bloqueia campanha e automação', () => {
    assert.deepEqual(evaluateSend({ ...base, kind: 'campaign', optedOut: true }), { allowed: false, reason: 'opted_out' });
    assert.deepEqual(evaluateSend({ ...base, kind: 'automation', optedOut: true }), { allowed: false, reason: 'opted_out' });
  });
  test('sem consentimento bloqueia campanha e automação, mas não resposta manual', () => {
    assert.deepEqual(evaluateSend({ ...base, kind: 'automation', hasConsent: false }), { allowed: false, reason: 'missing_consent' });
    assert.deepEqual(evaluateSend({ ...base, kind: 'manual_reply', hasConsent: false }), { allowed: true });
  });
  test('resposta manual com opt-out: permitida por padrão, bloqueada se a organização decidir', () => {
    assert.deepEqual(evaluateSend({ ...base, kind: 'manual_reply', optedOut: true }), { allowed: true });
    assert.deepEqual(evaluateSend({ ...base, kind: 'manual_reply', optedOut: true, blockManualRepliesOnOptOut: true }), { allowed: false, reason: 'opted_out' });
  });
  test('envio repetido (mesma chave de idempotência) é sempre bloqueado', () => {
    for (const kind of ['campaign', 'automation', 'manual_reply']) {
      assert.deepEqual(evaluateSend({ ...base, kind, alreadySent: true }), { allowed: false, reason: 'duplicate' });
    }
  });
  test('campanha fora da janela é bloqueada; resposta manual não', () => {
    const night = new Date('2026-12-08T02:00:00Z');
    assert.deepEqual(evaluateSend({ ...base, kind: 'campaign', now: night }), { allowed: false, reason: 'outside_window' });
    assert.deepEqual(evaluateSend({ ...base, kind: 'manual_reply', now: night }), { allowed: true });
  });
  test('telefone inválido é bloqueado', () => {
    assert.deepEqual(evaluateSend({ ...base, kind: 'manual_reply', phone: '123' }), { allowed: false, reason: 'invalid_phone' });
  });
});

describe('autorização', () => {
  const agent = { id: 'u1', role: 'agent' };
  test('atendente vê conversa sem responsável ou atribuída a ele, não a de outro', () => {
    assert.equal(canViewConversation(agent, undefined), true);
    assert.equal(canViewConversation(agent, { assignedTo: null }), true);
    assert.equal(canViewConversation(agent, { assignedTo: 'u1' }), true);
    assert.equal(canViewConversation(agent, { assignedTo: 'u2' }), false);
  });
  test('supervisor e admin veem todas', () => {
    assert.equal(canViewConversation({ id: 's', role: 'supervisor' }, { assignedTo: 'u2' }), true);
    assert.equal(canViewConversation({ id: 'a', role: 'admin' }, { assignedTo: 'u2' }), true);
  });
  test('só supervisor/admin transferem; só admin gerencia usuários', () => {
    assert.equal(canTransferConversation(agent), false);
    assert.equal(canTransferConversation({ role: 'supervisor' }), true);
    assert.equal(canManageUsers({ role: 'supervisor' }), false);
    assert.equal(canManageUsers({ role: 'admin' }), true);
  });
  test('registro de outra organização é recusado', () => {
    const ctx = { organizationId: 'senac-ce', actor: { id: 'a', role: 'admin' } };
    assert.doesNotThrow(() => assertSameOrganization(ctx, { organizationId: 'senac-ce' }));
    assert.throws(() => assertSameOrganization(ctx, { organizationId: 'sesc-ce' }), { name: 'CrossOrganizationAccessError' });
  });
});
