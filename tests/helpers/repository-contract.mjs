// Contrato executável das interfaces de src/persistence/repositories.ts.
//
// Todo adaptador (arquivos locais, planilhas, SharePoint/Graph ou outro aprovado) deve passar por
// esta mesma suíte, chamando runRepositoryContract(nome, fábrica). A fábrica devolve um
// CrmRepositories novo e vazio. Adaptadores remotos só rodam em ambiente de homologação
// autorizado e com dados fictícios; nunca contra dados reais.
import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { campaignRecipientId, phoneKey } from '../../src/domain/send-policy.ts';

const ORG_A = 'org-a-teste';
const ORG_B = 'org-b-teste';
const ctxA = { organizationId: ORG_A, actor: { id: 'admin-a', role: 'admin' }, correlationId: 'corr-1' };
const ctxB = { organizationId: ORG_B, actor: { id: 'admin-b', role: 'admin' } };
const now = '2026-12-07T12:00:00.000Z';
const consent = { granted: true, at: now, source: 'formulario-teste' };

const contact = (id, phone) => ({ id, phone, jid: null, whatsappName: '', crmName: 'Contato fictício', consent, updatedAt: now });
const conversation = (id, extra = {}) => ({
  id, channel: 'whatsapp', contactId: null, phone: '5585999990000', name: 'Contato fictício',
  assignedTo: null, assignedName: null, assignedAt: null, status: 'queue', pipelineStage: null,
  lastMessagePreview: '', lastActivityAt: now, ...extra
});
const recipient = (campaignId, phone, extra = {}) => ({
  id: campaignRecipientId(campaignId, phone), campaignId, phone, name: 'Fictício', consent,
  status: 'pending', attempts: 0, scheduledFor: now, leaseOwner: null, leaseUntil: 0,
  externalMessageId: null, createdAt: now, updatedAt: now, ...extra
});

export function runRepositoryContract(name, factory) {
  describe(`contrato de repositórios: ${name}`, () => {
    let repos;
    beforeEach(async () => { repos = await factory(); });

    describe('isolamento entre organizações', () => {
      test('contato da organização A não é visível nem localizável pela B', async () => {
        await repos.contacts.save(ctxA, contact('c1', '5585999990000'));
        assert.equal(await repos.contacts.get(ctxB, 'c1'), null);
        assert.equal(await repos.contacts.findByPhone(ctxB, '5585999990000'), null);
        assert.deepEqual((await repos.contacts.list(ctxB)).items, []);
        assert.equal((await repos.contacts.get(ctxA, 'c1')).organizationId, ORG_A);
      });
      test('mesmo id em organizações diferentes são registros independentes', async () => {
        await repos.conversations.save(ctxA, conversation('chat-1', { name: 'A' }));
        await repos.conversations.save(ctxB, conversation('chat-1', { name: 'B' }));
        assert.equal((await repos.conversations.get(ctxA, 'chat-1')).name, 'A');
        assert.equal((await repos.conversations.get(ctxB, 'chat-1')).name, 'B');
      });
      test('opt-out é por organização (controlador de dados)', async () => {
        await repos.optOuts.record(ctxA, { phoneKey: phoneKey('5585999990000'), source: 'whatsapp_inbound', createdAt: now });
        assert.equal(await repos.optOuts.isOptedOut(ctxA, phoneKey('5585999990000')), true);
        assert.equal(await repos.optOuts.isOptedOut(ctxB, phoneKey('5585999990000')), false);
      });
      test('anexo da organização A não é lido pela B', async () => {
        await repos.attachments.put(ctxA, { id: 'f1', kind: 'document', originalName: 'teste.pdf', mimetype: 'application/pdf' }, new Uint8Array([1, 2, 3]));
        assert.equal(await repos.attachments.getMetadata(ctxB, 'f1'), null);
        assert.equal(await repos.attachments.read(ctxB, 'f1'), null);
        const meta = await repos.attachments.getMetadata(ctxA, 'f1');
        assert.equal(meta.size, 3);
        assert.match(meta.sha256, /^[0-9a-f]{64}$/);
      });
      test('usuários e auditoria não vazam entre organizações', async () => {
        await repos.users.create(ctxA, { id: 'u1', externalId: 'oid-1', name: 'Atendente', email: 'Atendente@Exemplo.invalid', role: 'agent', active: true });
        assert.equal(await repos.users.findByEmail(ctxB, 'atendente@exemplo.invalid'), null);
        assert.equal((await repos.users.findByExternalId(ctxA, 'oid-1')).id, 'u1');
        await repos.audit.record(ctxA, { action: 'contact.update', entityType: 'contact', entityId: 'c1', outcome: 'success' });
        assert.deepEqual((await repos.audit.list(ctxB)).items, []);
        const [event] = (await repos.audit.list(ctxA)).items;
        assert.equal(event.actorId, 'admin-a');
        assert.equal(event.correlationId, 'corr-1');
      });
    });

    describe('concorrência otimista', () => {
      test('atualizar com versão antiga gera VersionConflictError em vez de sobrescrever', async () => {
        const created = await repos.conversations.save(ctxA, conversation('chat-1'));
        const first = await repos.conversations.save(ctxA, conversation('chat-1', { assignedTo: 'u1', status: 'in_progress' }), created.version);
        await assert.rejects(
          repos.conversations.save(ctxA, conversation('chat-1', { assignedTo: 'u2', status: 'in_progress' }), created.version),
          { name: 'VersionConflictError' }
        );
        assert.equal((await repos.conversations.get(ctxA, 'chat-1')).assignedTo, 'u1');
        assert.notEqual(first.version, created.version);
      });
      test('criar por cima de registro existente sem versão é conflito', async () => {
        await repos.contacts.save(ctxA, contact('c1', '5585999990000'));
        await assert.rejects(repos.contacts.save(ctxA, contact('c1', '5585999990001')), { name: 'VersionConflictError' });
      });
      test('e-mail duplicado na mesma organização é recusado', async () => {
        await repos.users.create(ctxA, { id: 'u1', externalId: null, name: 'A', email: 'a@exemplo.invalid', role: 'agent', active: true });
        await assert.rejects(repos.users.create(ctxA, { id: 'u2', externalId: null, name: 'B', email: 'A@exemplo.invalid', role: 'agent', active: true }), { name: 'VersionConflictError' });
      });
    });

    describe('idempotência', () => {
      test('mensagem repetida do canal não duplica', async () => {
        const msg = { id: 'm1', conversationId: 'chat-1', externalId: 'WA-1', direction: 'inbound', text: 'oi', attachmentId: null, status: 'received', createdAt: now };
        assert.equal((await repos.messages.append(ctxA, msg)).created, true);
        assert.equal((await repos.messages.append(ctxA, { ...msg, id: 'm2' })).created, false);
        assert.equal((await repos.messages.listByConversation(ctxA, 'chat-1')).items.length, 1);
      });
      test('listAll devolve só a organização do contexto, em ordem de gravação', async () => {
        const base = { externalId: '', direction: 'inbound', text: 'oi', attachmentId: null, status: 'received' };
        await repos.messages.append(ctxA, { ...base, id: 'b', conversationId: 'chat-2', externalId: 'b', createdAt: '2026-01-02T00:00:00.000Z' });
        await repos.messages.append(ctxA, { ...base, id: 'a', conversationId: 'chat-1', externalId: 'a', createdAt: '2026-01-01T00:00:00.000Z' });
        await repos.messages.append(ctxB, { ...base, id: 'c', conversationId: 'chat-1', externalId: 'c', createdAt: '2026-01-01T00:00:00.000Z' });
        assert.deepEqual((await repos.messages.listAll(ctxA)).map(m => m.id), ['a', 'b']);
        assert.deepEqual((await repos.messages.listAll(ctxB)).map(m => m.id), ['c']);
      });
      test('chave de idempotência repetida dentro do prazo é duplicata; expirada pode recomeçar', async () => {
        const t = Date.parse(now);
        assert.equal(await repos.idempotency.begin(ctxA, 'flow:new-lead:123', t, 60_000), 'started');
        assert.equal(await repos.idempotency.begin(ctxA, 'flow:new-lead:123', t + 1_000, 60_000), 'duplicate');
        assert.equal(await repos.idempotency.begin(ctxB, 'flow:new-lead:123', t + 1_000, 60_000), 'started');
        assert.equal(await repos.idempotency.begin(ctxA, 'flow:new-lead:123', t + 61_000, 60_000), 'started');
      });
      test('destinatário repetido na campanha é ignorado', async () => {
        await repos.campaigns.create(ctxA, { id: 'camp-1', name: 'Teste', message: 'Olá', status: 'active', pauseReason: null, createdAt: now, updatedAt: now });
        const r = recipient('camp-1', '5585999990000');
        assert.deepEqual(await repos.campaigns.addRecipients(ctxA, [r, r]), { inserted: 1, duplicates: 1 });
      });
    });

    describe('fila de campanha', () => {
      const t = Date.parse(now) + 1_000;
      const noOptOut = async () => false;
      beforeEach(async () => {
        await repos.campaigns.create(ctxA, { id: 'camp-1', name: 'Teste', message: 'Olá', status: 'active', pauseReason: null, createdAt: now, updatedAt: now });
      });

      test('dois claims simultâneos nunca recebem o mesmo destinatário', async () => {
        await repos.campaigns.addRecipients(ctxA, [recipient('camp-1', '5585999990001'), recipient('camp-1', '5585999990002')]);
        const [a, b] = await Promise.all([
          repos.campaigns.claimNextRecipient(ctxA, { owner: 'w1', now: t, leaseMs: 60_000, isOptedOut: noOptOut }),
          repos.campaigns.claimNextRecipient(ctxA, { owner: 'w2', now: t, leaseMs: 60_000, isOptedOut: noOptOut })
        ]);
        assert.ok(a && b);
        assert.notEqual(a.id, b.id);
        assert.equal(await repos.campaigns.claimNextRecipient(ctxA, { owner: 'w3', now: t, leaseMs: 60_000, isOptedOut: noOptOut }), null);
      });
      test('destinatário com opt-out é cancelado e nunca reservado', async () => {
        await repos.campaigns.addRecipients(ctxA, [recipient('camp-1', '5585999990001')]);
        const optedOut = async key => key === phoneKey('5585999990001');
        assert.equal(await repos.campaigns.claimNextRecipient(ctxA, { owner: 'w1', now: t, leaseMs: 60_000, isOptedOut: optedOut }), null);
        const [row] = (await repos.campaigns.listRecipients(ctxA, 'camp-1')).items;
        assert.equal(row.status, 'cancelled_optout');
      });
      test('campanha pausada não libera destinatários', async () => {
        const camp = await repos.campaigns.get(ctxA, 'camp-1');
        await repos.campaigns.setStatus(ctxA, 'camp-1', 'paused', camp.version, 'manual');
        await repos.campaigns.addRecipients(ctxA, [recipient('camp-1', '5585999990001')]);
        assert.equal(await repos.campaigns.claimNextRecipient(ctxA, { owner: 'w1', now: t, leaseMs: 60_000, isOptedOut: noOptOut }), null);
      });
      test('outra organização não reserva destinatários da A', async () => {
        await repos.campaigns.addRecipients(ctxA, [recipient('camp-1', '5585999990001')]);
        assert.equal(await repos.campaigns.claimNextRecipient(ctxB, { owner: 'w1', now: t, leaseMs: 60_000, isOptedOut: noOptOut }), null);
      });
      test('só o dono do lease conclui o envio', async () => {
        await repos.campaigns.addRecipients(ctxA, [recipient('camp-1', '5585999990001')]);
        const claimed = await repos.campaigns.claimNextRecipient(ctxA, { owner: 'w1', now: t, leaseMs: 60_000, isOptedOut: noOptOut });
        await assert.rejects(repos.campaigns.completeRecipient(ctxA, claimed.id, { owner: 'w2', status: 'sent' }), { name: 'VersionConflictError' });
        const done = await repos.campaigns.completeRecipient(ctxA, claimed.id, { owner: 'w1', status: 'sent', externalMessageId: 'WA-9' });
        assert.equal(done.status, 'sent');
        assert.equal(done.attempts, 1);
      });
      test('opt-out recebido cancela pendências do telefone', async () => {
        await repos.campaigns.addRecipients(ctxA, [recipient('camp-1', '5585999990001'), recipient('camp-1', '5585999990002')]);
        assert.equal(await repos.campaigns.cancelPendingForPhone(ctxA, '5585999990001', 'cancelled_optout'), 1);
        assert.equal(await repos.campaigns.cancelPendingForPhone(ctxB, '5585999990002', 'cancelled_optout'), 0);
      });
    });

    describe('sessões', () => {
      test('sessão expirada não é devolvida; logout de todas as sessões do usuário', async () => {
        const t = Date.parse(now);
        await repos.sessions.create(ctxA, { tokenHash: 'a'.repeat(64), userId: 'u1', expiresAt: t + 1000, createdAt: now });
        await repos.sessions.create(ctxA, { tokenHash: 'b'.repeat(64), userId: 'u1', expiresAt: t + 1000, createdAt: now });
        assert.equal((await repos.sessions.findByTokenHash('a'.repeat(64), t)).organizationId, ORG_A);
        assert.equal(await repos.sessions.findByTokenHash('a'.repeat(64), t + 1000), null);
        assert.equal(await repos.sessions.deleteAllForUser(ctxB, 'u1'), 0);
        assert.equal(await repos.sessions.deleteAllForUser(ctxA, 'u1'), 1);
      });
    });

    describe('paginação', () => {
      test('listas grandes vêm em páginas com cursor', async () => {
        for (let i = 0; i < 7; i++) await repos.contacts.save(ctxA, contact('c' + i, '55859999900' + String(i).padStart(2, '0')));
        const first = await repos.contacts.list(ctxA, { limit: 5 });
        assert.equal(first.items.length, 5);
        assert.ok(first.nextCursor);
        const second = await repos.contacts.list(ctxA, { limit: 5, cursor: first.nextCursor });
        assert.equal(second.items.length, 2);
        assert.equal(second.nextCursor, null);
      });
    });
  });
}
