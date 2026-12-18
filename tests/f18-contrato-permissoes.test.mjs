// F1.8 — PR 1 do plano do ADR-002: contrato de domínio e de autorização. Testes positivos e
// negativos das funções puras de src/domain/access-contract.ts, e guardas de que o contrato
// cobre todas as rotas e eventos do código. Nada aqui liga o contrato às rotas. Dados fictícios.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  PERMISSIONS, PERMISSION_LABELS, PERMISSION_REQUIRES, PERMISSION_TEMPLATES, ADMIN_ONLY_CAPABILITIES,
  InvalidPermissionsError, normalizePermissions, userActor, has, canUseAdminCapability,
  conversationAccess, canReply, canClaim, canAssign, canViewAllContacts, canEditContact, canViewReports, canSeeAlert,
  STATUSES, transitionKind, decideTransition, maskPhone, queuePreview, queuePreviewId,
  ROUTE_CONTRACT, SOCKET_EVENT_CONTRACT, shouldDeliverConversationEvent, CURRENT_DIVERGENCES
} from '../src/domain/access-contract.ts';

const ADMIN = { kind: 'admin', id: 'owner' };
const none = userActor('u-none', []);
const atendente = userActor('u-at', PERMISSION_TEMPLATES.atendente);
const supervisor = userActor('u-sup', PERMISSION_TEMPLATES.supervisor);
const viewAll = userActor('u-view', ['conversations.view_all']);
const assigner = userActor('u-assign', ['conversations.assign']);

const QUEUE = { assignedTo: null, status: 'queue' };
const mine = actor => ({ assignedTo: actor.id, status: 'in_progress' });
const OTHERS = { assignedTo: 'u-outro', status: 'in_progress' };

describe('catálogo e cadastro de permissões', () => {
  test('o catálogo tem as caixas do ADR-002, todas com texto (sem relatórios: só admin, revisão 6)', () => {
    assert.equal(PERMISSIONS.length, 11);
    assert.ok(!PERMISSIONS.includes('reports.view'));
    for (const p of PERMISSIONS) assert.ok(PERMISSION_LABELS[p], p);
    assert.deepEqual(Object.keys(PERMISSION_LABELS).sort(), [...PERMISSIONS].sort());
  });

  test('modelos: Atendente = fila; Supervisor = todas as caixas', () => {
    assert.deepEqual([...PERMISSION_TEMPLATES.atendente], ['queue.view', 'queue.claim']);
    assert.deepEqual([...PERMISSION_TEMPLATES.supervisor], [...PERMISSIONS]);
    for (const template of Object.values(PERMISSION_TEMPLATES)) assert.deepEqual(normalizePermissions([...template]), [...template]);
  });

  test('normaliza: remove repetição e segue a ordem do catálogo', () => {
    assert.deepEqual(normalizePermissions(['alerts.view_all', 'queue.view', 'alerts.view_all']), ['queue.view', 'alerts.view_all']);
    assert.deepEqual(normalizePermissions([]), []);
  });

  test('recusa código desconhecido, valor que não é texto e lista inválida', () => {
    for (const bad of [['admin'], ['queue.*'], [1], [null], ['QUEUE.VIEW'], ['reports.view']]) {
      assert.throws(() => normalizePermissions(bad), InvalidPermissionsError, JSON.stringify(bad));
    }
    for (const bad of [undefined, null, 'queue.view', { 'queue.view': true }]) {
      assert.throws(() => normalizePermissions(bad), InvalidPermissionsError);
    }
  });

  test('capacidade exclusiva do administrador não vira caixa', () => {
    for (const capability of ADMIN_ONLY_CAPABILITIES) {
      assert.throws(() => normalizePermissions([capability]), InvalidPermissionsError, capability);
    }
  });

  test('dependências: assumir exige ver a fila; responder em outras exige ver todas; editar negócios de outros exige vê-los', () => {
    assert.deepEqual(PERMISSION_REQUIRES, { 'queue.claim': 'queue.view', 'conversations.reply_any': 'conversations.view_all', 'deals.manage': 'deals.view_all' });
    assert.throws(() => normalizePermissions(['deals.manage']), /exige "Ver negócios de outros atendentes"/);
    assert.throws(() => normalizePermissions(['queue.claim']), /exige "Ver a fila de espera"/);
    assert.throws(() => normalizePermissions(['conversations.reply_any']), /exige "Ver conversas de outros atendentes"/);
    assert.deepEqual(normalizePermissions(['queue.claim', 'queue.view']), ['queue.view', 'queue.claim']);
  });

  test('userActor valida as caixas da conta', () => {
    assert.throws(() => userActor('x', ['queue.claim']), InvalidPermissionsError);
    assert.ok(has(atendente, 'queue.view'));
    assert.throws(() => userActor('x', ['reports.view']), InvalidPermissionsError);
  });
});

describe('administrador geral', () => {
  test('tem todas as caixas e as capacidades exclusivas', () => {
    for (const p of PERMISSIONS) assert.ok(has(ADMIN, p), p);
    for (const c of ADMIN_ONLY_CAPABILITIES) assert.ok(canUseAdminCapability(ADMIN, c), c);
  });

  test('nenhum usuário com caixas usa capacidade exclusiva, nem o supervisor', () => {
    for (const actor of [none, atendente, supervisor]) {
      for (const c of ADMIN_ONLY_CAPABILITIES) assert.equal(canUseAdminCapability(actor, c), false, `${actor.id} ${c}`);
    }
  });

  test('vê, responde, assume da fila e muda qualquer conversa', () => {
    for (const a of [QUEUE, OTHERS, undefined]) {
      assert.equal(conversationAccess(ADMIN, a), 'full');
      assert.ok(canReply(ADMIN, a));
    }
    assert.ok(canClaim(ADMIN, QUEUE));
    assert.ok(canAssign(ADMIN));
  });
});

describe('visibilidade das conversas', () => {
  test('base: a própria conversa é sempre completa', () => {
    for (const actor of [none, atendente, viewAll]) assert.equal(conversationAccess(actor, mine(actor)), 'full');
  });

  test('sem caixas: não vê a fila nem a conversa de outro (404)', () => {
    assert.equal(conversationAccess(none, QUEUE), 'none');
    assert.equal(conversationAccess(none, undefined), 'none');
    assert.equal(conversationAccess(none, OTHERS), 'none');
  });

  test('queue.view: a fila é só prévia; conversa de outro continua invisível', () => {
    assert.equal(conversationAccess(atendente, QUEUE), 'preview');
    assert.equal(conversationAccess(atendente, undefined), 'preview');
    assert.equal(conversationAccess(atendente, OTHERS), 'none');
  });

  test('conversations.view_all: vê tudo por completo', () => {
    assert.equal(conversationAccess(viewAll, QUEUE), 'full');
    assert.equal(conversationAccess(viewAll, OTHERS), 'full');
  });

  test('conta desativada não vê, não responde, não assume e não muda nada', () => {
    const off = userActor('u-off', PERMISSION_TEMPLATES.supervisor, false);
    for (const a of [QUEUE, OTHERS, mine(off), undefined]) {
      assert.equal(conversationAccess(off, a), 'none');
      assert.equal(canReply(off, a), false);
      assert.equal(canClaim(off, a), false);
      assert.equal(shouldDeliverConversationEvent(off, a), false);
      assert.equal(canSeeAlert(off, a), false);
    }
    for (const p of PERMISSIONS) assert.equal(has(off, p), false, p);
    assert.equal(canAssign(off), false);
    assert.deepEqual(decideTransition(off, mine(off), 'closed'), { ok: false, reason: 'not_allowed' });
    assert.deepEqual(decideTransition(off, { assignedTo: 'x', status: 'closed' }, 'queue'), { ok: false, reason: 'not_allowed' });
  });

  test('conversa sem responsável mas fora do status queue não aparece como fila', () => {
    for (const status of ['closed', 'waiting', 'in_progress']) {
      const odd = { assignedTo: null, status };
      assert.equal(conversationAccess(atendente, odd), 'none', status);
      assert.equal(canClaim(atendente, odd), false, status);
      assert.equal(canClaim(ADMIN, odd), false, status);
    }
    // Registro sem status (legado) continua sendo fila.
    assert.equal(conversationAccess(atendente, { assignedTo: null }), 'preview');
    assert.ok(canClaim(atendente, { assignedTo: null }));
  });

  test('responsável com id vazio não dá acesso a ninguém', () => {
    const blank = userActor('', []);
    assert.equal(conversationAccess(blank, { assignedTo: '', status: 'queue' }), 'none');
    assert.equal(canReply(blank, { assignedTo: '', status: 'in_progress' }), false);
  });

  test('eventos de conversa só vão para quem tem acesso completo', () => {
    assert.ok(shouldDeliverConversationEvent(atendente, mine(atendente)));
    assert.equal(shouldDeliverConversationEvent(atendente, QUEUE), false, 'prévia não recebe mensagem em tempo real');
    assert.equal(shouldDeliverConversationEvent(atendente, OTHERS), false);
    assert.ok(shouldDeliverConversationEvent(viewAll, OTHERS));
  });

  test('transferência: o anterior para de receber e o novo passa a receber', () => {
    const outro = userActor('u-outro', []);
    const after = { assignedTo: atendente.id, status: 'in_progress' };
    assert.equal(shouldDeliverConversationEvent(outro, after), false);
    assert.ok(shouldDeliverConversationEvent(atendente, after));
  });
});

describe('ações sobre conversas', () => {
  test('responder: própria sim; de outro só com reply_any + view_all', () => {
    assert.ok(canReply(none, mine(none)));
    assert.equal(canReply(atendente, OTHERS), false);
    assert.equal(canReply(atendente, QUEUE), false, 'responder na fila exige assumir antes');
    assert.equal(canReply(viewAll, OTHERS), false, 'ver todas não basta para responder');
    assert.ok(canReply(supervisor, OTHERS));
  });

  test('assumir: exige queue.view + queue.claim e conversa sem responsável', () => {
    assert.ok(canClaim(atendente, QUEUE));
    assert.ok(canClaim(atendente, undefined));
    assert.equal(canClaim(atendente, OTHERS), false);
    assert.equal(canClaim(atendente, mine(atendente)), false);
    assert.equal(canClaim(none, QUEUE), false);
    assert.equal(canClaim(userActor('u-v', ['queue.view']), QUEUE), false, 'só ver a fila não assume');
    assert.equal(canClaim(ADMIN, OTHERS), false, 'trocar de responsável é transferência');
  });

  test('distribuir, contatos, relatórios', () => {
    assert.ok(canAssign(assigner));
    assert.equal(canAssign(atendente), false);
    assert.equal(canViewAllContacts(atendente), false);
    assert.ok(canViewAllContacts(supervisor));
    assert.equal(canEditContact(atendente), false);
    assert.ok(canEditContact(supervisor));
    assert.equal(canViewReports(atendente), false);
    // Revisão 6 (14/12/2026): relatórios só do administrador geral, nem o Supervisor com todas as caixas.
    assert.equal(canViewReports(supervisor), false);
    assert.equal(canViewReports(userActor('s', [...PERMISSIONS])), false);
    assert.ok(canViewReports({ kind: 'admin', id: 'owner' }));
  });

  test('alertas: os das próprias conversas; todos só com alerts.view_all', () => {
    assert.ok(canSeeAlert(atendente, mine(atendente)));
    assert.equal(canSeeAlert(atendente, OTHERS), false);
    assert.equal(canSeeAlert(atendente, QUEUE), false);
    assert.ok(canSeeAlert(userActor('al', ['alerts.view_all']), OTHERS));
    assert.ok(canSeeAlert(ADMIN, QUEUE));
  });
});

describe('transições de status (seção 4)', () => {
  const VALID = {
    'queue>in_progress': 'claim',
    'in_progress>waiting': 'status',
    'waiting>in_progress': 'status',
    'in_progress>closed': 'close',
    'waiting>closed': 'close',
    'closed>queue': 'reopen',
    // Reabrir direto com quem reabre: depois de finalizar, só se envia mensagem reabrindo.
    'closed>in_progress': 'reopen',
    'in_progress>queue': 'return',
    'waiting>queue': 'return'
  };

  test('tabela completa: válidas exatamente as do ADR, o resto é 409', () => {
    for (const from of STATUSES) for (const to of STATUSES) {
      assert.equal(transitionKind(from, to), VALID[`${from}>${to}`] ?? null, `${from} → ${to}`);
    }
  });

  test('transição inválida é recusada até para o administrador', () => {
    for (const [from, to] of [['queue', 'closed'], ['queue', 'waiting'], ['closed', 'waiting'], ['waiting', 'waiting']]) {
      assert.deepEqual(decideTransition(ADMIN, { assignedTo: 'x', status: from }, to), { ok: false, reason: 'invalid_transition' }, `${from} → ${to}`);
    }
  });

  test('sem registro de atendimento, o estado é a fila', () => {
    assert.deepEqual(decideTransition(atendente, undefined, 'in_progress'), { ok: true, kind: 'claim' });
    assert.deepEqual(decideTransition(ADMIN, undefined, 'closed'), { ok: false, reason: 'invalid_transition' });
  });

  test('base: o responsável muda o status, encerra e devolve a própria conversa', () => {
    const own = mine(none);
    assert.ok(decideTransition(none, own, 'waiting').ok);
    assert.ok(decideTransition(none, { ...own, status: 'waiting' }, 'in_progress').ok);
    assert.ok(decideTransition(none, own, 'closed').ok);
    assert.ok(decideTransition(none, own, 'queue').ok);
  });

  test('não mexe na conversa de outro sem caixa', () => {
    for (const to of ['waiting', 'closed', 'queue']) {
      assert.deepEqual(decideTransition(atendente, OTHERS, to), { ok: false, reason: 'not_allowed' }, to);
    }
  });

  test('quem distribui devolve ou encerra a de outro, mas não troca o status de trabalho', () => {
    assert.ok(decideTransition(assigner, OTHERS, 'queue').ok);
    assert.ok(decideTransition(assigner, OTHERS, 'closed').ok);
    assert.deepEqual(decideTransition(assigner, OTHERS, 'waiting'), { ok: false, reason: 'not_allowed' });
  });

  test('reabrir exige conversations.reopen, mesmo para quem era o responsável', () => {
    const closedMine = { assignedTo: atendente.id, status: 'closed' };
    assert.deepEqual(decideTransition(atendente, closedMine, 'queue'), { ok: false, reason: 'not_allowed' });
    assert.ok(decideTransition(userActor('re', ['conversations.reopen']), { assignedTo: 'x', status: 'closed' }, 'queue').ok);
  });

  test('assumir pela troca de status segue canClaim', () => {
    assert.ok(decideTransition(atendente, QUEUE, 'in_progress').ok);
    assert.deepEqual(decideTransition(none, QUEUE, 'in_progress'), { ok: false, reason: 'not_allowed' });
  });
});

describe('prévia da fila', () => {
  test('máscara do telefone', () => {
    assert.equal(maskPhone('5585999990001'), '+55 85 9••••-••01');
    assert.equal(maskPhone('+55 (85) 3333-0001'), '+55 85 3••••-••01');
    assert.equal(maskPhone('14155550123'), '+14 ••••-••23');
    assert.equal(maskPhone(''), '••••');
    assert.equal(maskPhone(null), '••••');
    assert.equal(maskPhone('123'), '••••');
  });

  const conversation = {
    id: '5585999990001@s.whatsapp.net',
    name: 'Cliente Fictício',
    phone: '5585999990001',
    lastMessage: 'meu CPF é 000.000.000-00',
    time: '10:00',
    unread: 2,
    assignedName: 'Fulano',
    messages: [
      { id: 'm1', fromMe: false, text: 'olá', time: '09:59' },
      { id: 'm2', fromMe: false, text: 'meu CPF é 000.000.000-00', time: '10:00', attachment: { kind: 'image', url: '/api/media/x', originalName: 'doc.jpg' } }
    ]
  };

  const KEY = randomBytes(32);
  const pid = queuePreviewId(conversation.id, KEY);

  test('id opaco: estável com a mesma chave, muda com outra, sem dígitos do telefone', () => {
    assert.match(pid, /^q_[A-Za-z0-9_-]{32}$/);
    assert.equal(queuePreviewId(conversation.id, KEY), pid);
    assert.notEqual(queuePreviewId(conversation.id, randomBytes(32)), pid);
    assert.notEqual(queuePreviewId('5585999990002@s.whatsapp.net', KEY), pid);
    assert.ok(!pid.includes('999990001'));
    assert.throws(() => queuePreviewId(conversation.id, randomBytes(16)), /32 bytes/);
  });

  test('só os campos da lista fechada, sem texto nem telefone', () => {
    const preview = queuePreview(conversation, pid);
    assert.deepEqual(Object.keys(preview).sort(), ['displayName', 'id', 'lastMessageType', 'status', 'time']);
    assert.deepEqual(preview, { id: pid, displayName: 'Cliente Fictício', time: '10:00', lastMessageType: 'image', status: 'queue' });
    const serialized = JSON.stringify(preview);
    for (const secret of ['CPF', '000.000', 'olá', '/api/media', 'doc.jpg', '999990001', 's.whatsapp.net', 'Fulano']) {
      assert.ok(!serialized.includes(secret), secret);
    }
  });

  test('nome que é o próprio telefone vira telefone mascarado', () => {
    assert.equal(queuePreview({ ...conversation, name: '5585999990001' }, pid).displayName, '+55 85 9••••-••01');
    assert.equal(queuePreview({ ...conversation, name: '+55 85 99999-0001' }, pid).displayName, '+55 85 9••••-••01');
    assert.equal(queuePreview({ ...conversation, name: '' }, pid).displayName, '+55 85 9••••-••01');
  });

  test('tipo da última mensagem', () => {
    assert.equal(queuePreview({ ...conversation, messages: [] }, pid).lastMessageType, 'none');
    assert.equal(queuePreview({ ...conversation, messages: [{ text: 'oi' }] }, pid).lastMessageType, 'text');
    assert.equal(queuePreview({ ...conversation, messages: [{ attachment: { kind: 'audio' } }] }, pid).lastMessageType, 'audio');
    assert.equal(queuePreview({ ...conversation, messages: [{ attachment: { kind: 'estranho' } }] }, pid).lastMessageType, 'text');
  });
});

describe('o contrato cobre o código', () => {
  test('toda rota /api registrada está no contrato, e vice-versa', () => {
    const files = ['server.ts', 'src/accounts/routes.ts', 'src/accounts/companies-routes.ts', 'src/ops/audit-routes.ts', ...fs.readdirSync('src/crm/routes').map(f => path.join('src/crm/routes', f))];
    const found = new Set();
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8');
      for (const match of source.matchAll(/\b(?:app|router)\.(get|post|put|patch|delete)\(\s*'(\/api[^']*)'/g)) found.add(`${match[1].toUpperCase()} ${match[2]}`);
    }
    assert.deepEqual([...found].sort(), Object.keys(ROUTE_CONTRACT).sort(), 'rota nova precisa de escopo em ROUTE_CONTRACT');
  });

  test('todo evento emitido pelo servidor está no contrato, e vice-versa', () => {
    const files = ['server.ts', ...['src/crm', 'src/crm/routes', 'src/whatsapp', 'src/accounts'].flatMap(dir => fs.readdirSync(dir).filter(f => f.endsWith('.ts')).map(f => path.join(dir, f)))];
    const found = new Set();
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8');
      for (const match of source.matchAll(/\b(?:emit|emitConversationEvent|emitAdminEvent|emitToAdmins\([^,]+,|emitLineEvent\([^,]+,)\s*\(?\s*'(whatsapp:[a-z-]+)'/g)) found.add(match[1]);
    }
    assert.deepEqual([...found].sort(), Object.keys(SOCKET_EVENT_CONTRACT).sort(), 'evento novo precisa de público em SOCKET_EVENT_CONTRACT');
  });

  test('rotas de diagnóstico e do WhatsApp são exclusivas do administrador', () => {
    for (const route of ['GET /api/health/details', 'GET /api/storage/status', 'GET /api/whatsapp/status', 'POST /api/whatsapp/connect', 'POST /api/whatsapp/disconnect']) {
      assert.equal(ROUTE_CONTRACT[route].access, 'admin', route);
    }
    // PR 4: a lista de transferência é de quem distribui (canAssign), só com id e nome.
    assert.equal(ROUTE_CONTRACT['GET /api/users'].access, 'scoped');
    assert.equal(SOCKET_EVENT_CONTRACT['whatsapp:qr'].audience, 'admin');
  });

  test('toda rota de conversa, contato, mídia e envio tem regra por recurso', () => {
    for (const [route, scope] of Object.entries(ROUTE_CONTRACT)) {
      if (/\/api\/(conversations|contacts|media|messages)/.test(route)) assert.equal(scope.access, 'scoped', route);
    }
  });

  test('divergências atuais têm id único e passo do plano', () => {
    const ids = CURRENT_DIVERGENCES.map(d => d.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const d of CURRENT_DIVERGENCES) {
      assert.ok(d.where && d.today && d.contract, d.id);
      assert.ok([2, 3, 4, 5, 6, 7].includes(d.fixedInPlanStep), d.id);
    }
  });

  test('PR 4: o contrato está ligado às rotas e não restam divergências', () => {
    assert.equal(CURRENT_DIVERGENCES.length, 0);
    const conversationsSource = fs.readFileSync('src/crm/routes/conversations.ts', 'utf8');
    for (const fn of ['decideTransition', 'canClaim', 'canAssign']) assert.ok(conversationsSource.includes(fn), fn);
    const accessSource = fs.readFileSync('src/crm/access.ts', 'utf8');
    for (const fn of ['conversationAccess', 'queuePreview', 'canReply']) assert.ok(accessSource.includes(fn), fn);
    // Nenhuma rota decide mais pelo papel antigo 'agent'.
    for (const file of fs.readdirSync('src/crm/routes')) {
      assert.ok(!/role\s*[!=]==\s*'agent'/.test(fs.readFileSync(path.join('src/crm/routes', file), 'utf8')), file);
    }
  });
});
