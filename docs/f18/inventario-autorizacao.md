# F1.8 — Inventário de rotas, eventos e matriz de autorização

Issue: #83. Escopo: documentação e testes de caracterização, sem mudança funcional.
Retrato do código da `main` em 08/12/2026 (após #82). Testes: `tests/f18-autorizacao.test.mjs`.

## 1. Modelo de acesso vigente

- Um único usuário: o **proprietário**, configurado só por variáveis de ambiente
  (`CRM_OWNER_EMAIL`, `CRM_OWNER_NAME`, `CRM_OWNER_PASSWORD_HASH`, `CRM_OWNER_TOTP_SECRET`).
  O papel dele no código é `admin`.
- Sessão em memória, cookie HttpOnly; novo login invalida a sessão anterior; logout invalida a sessão.
- Multioperador desativado: `GET /api/users` devolve `[]`, `POST /api/users` devolve 410.
  (Atualização PR 4 do ADR-002: `GET /api/users` lista os destinos de transferência para quem tem `conversations.assign`.)
  Os ramos de código para `agent`/`supervisor` continuam no código, mas nenhum usuário com esses papéis pode existir.
- Bypass de desenvolvimento (`CRM_DEV_AUTH_BYPASS=true`) só vale com `NODE_ENV=development`; em produção é ignorado.

### Ordem das camadas (server.ts)

1. `securityHeaders` → CORS (`CRM_ALLOWED_ORIGINS`) → `originGuard` em `/api`
   (POST/PUT/PATCH/DELETE com `Origin` não permitida = 403, mesmo com sessão).
2. `express.json` → checagem `storesUnavailable` (503 se os stores locais não carregaram).
3. Rotas públicas de autenticação.
4. `/api/users` com `requireAuth`.
5. Guarda global em `/api`: tudo exige sessão, exceto `/health`, `/health/ready` e `/auth/*`.
   Rota inexistente sob `/api` também responde 401 sem sessão.
6. Socket.IO: `allowRequest` confere a origem; `io.use(authenticateSocket)` exige o cookie de sessão.

## 2. Rotas Express

| Método | Rota | Acesso | Onde é verificado |
|---|---|---|---|
| GET | /api/auth/options | público | — |
| POST | /api/auth/login | público (limite de tentativas, TOTP em produção) | src/auth |
| POST | /api/auth/logout | público (sem sessão: nada a encerrar) | src/auth |
| GET | /api/auth/me | sessão (401 sem sessão) | whoAmI |
| POST | /api/auth/change-password | sessão de conta de usuário (proprietário: 400); senha atual + política; auditada (PR 3) | src/auth |
| POST | /api/auth/company | admin (administrador geral escolhe a empresa em uso; multiempresa) | server.ts |
| GET | /api/health | público, resposta mínima | server.ts |
| GET | /api/health/ready | público, só prontidão | src/ops/health.ts |
| GET | /api/health/details | sessão + admin | src/ops/health.ts |
| GET | /api/storage/status | sessão + admin | src/storage/status-route.ts |
| GET | /api/whatsapp/status | sessão + admin | src/whatsapp/hardening.ts |
| POST | /api/whatsapp/connect | sessão + admin | server.ts |
| POST | /api/whatsapp/disconnect | sessão + admin | server.ts |
| GET | /api/whatsapp/lines | sessão + admin | server.ts (vários números) |
| POST | /api/whatsapp/lines | sessão + admin | server.ts |
| PATCH | /api/whatsapp/lines/:id | sessão + admin | server.ts |
| POST | /api/whatsapp/lines/:id/on | sessão + admin | server.ts |
| POST | /api/whatsapp/lines/:id/off | sessão + admin | server.ts |
| DELETE | /api/whatsapp/lines/:id | sessão + admin | server.ts |
| GET | /api/whatsapp/line-names | sessão | server.ts (só id e nome dos números) |
| GET | /api/users | sessão + `conversations.assign` (403 sem a caixa); id e nome do administrador geral e das contas ativas (PR 4) | server.ts |
| POST | /api/users | sessão; sempre 410 | createUser |
| GET | /api/conversations | sessão; filtra por `canViewConversation` | routes/conversations.ts |
| POST | /api/conversations/:id/claim | sessão | routes/conversations.ts |
| POST | /api/conversations/:id/assign | sessão; agent 403; destino precisa ser agent ativo ou `''` | routes/conversations.ts |
| POST | /api/conversations/:id/status | sessão; status em lista fechada | routes/conversations.ts |
| PUT | /api/conversations/:id/observations | sessão; somente acesso completo à conversa; até 2.000 caracteres | routes/conversations.ts |
| GET | /api/media/:id | sessão; id precisa ser UUID (400) e conhecido (404) | routes/media.ts |
| GET | /api/contacts | sessão | routes/contacts.ts |
| POST | /api/contacts/start | sessão | routes/contacts.ts |
| PUT | /api/contacts/:id | sessão; id precisa ser contato, conversa ou endereço PN/LID (404) | routes/contacts.ts |
| POST | /api/messages/send | sessão; jid precisa ser válido (422) e do CRM (403); `to` de outra conversa 409 | routes/messages.ts |
| POST | /api/messages/send-media | sessão; mesmas regras de destino | routes/messages.ts |
| GET | /api/admin/users | sessão + admin (403 e auditoria para outra sessão) | src/accounts/routes.ts |
| POST | /api/admin/users | admin + confirmação de senha e TOTP; auditada | src/accounts/routes.ts |
| PUT | /api/admin/users/:id/name | admin; auditada | src/accounts/routes.ts |
| PUT | /api/admin/users/:id/permissions | admin + confirmação; auditada | src/accounts/routes.ts |
| POST | /api/admin/users/:id/deactivate | admin (sem confirmação, para cortar acesso rápido); auditada | src/accounts/routes.ts |
| POST | /api/admin/users/:id/reactivate | admin + confirmação; auditada | src/accounts/routes.ts |
| POST | /api/admin/users/:id/reset-password | admin + confirmação; auditada | src/accounts/routes.ts |
| POST | /api/admin/users/:id/revoke-sessions | admin (sem confirmação, corta acesso); auditada (PR 3) | src/accounts/routes.ts |
| POST | /api/admin/users/:id/unlock | admin + confirmação (zera a espera de tentativas); auditada (PR 3) | src/accounts/routes.ts |
| PUT | /api/admin/users/:id/company-admin | só o administrador geral + confirmação (liga/desliga o administrador da empresa); auditada | src/accounts/routes.ts |
| GET | /api/admin/companies | admin (lista de empresas com contas e números de cada uma) | src/accounts/companies-routes.ts |
| POST | /api/admin/companies | admin (cadastra empresa); auditada | src/accounts/companies-routes.ts |
| PUT | /api/admin/companies/:id/name | admin (renomeia empresa); auditada | src/accounts/companies-routes.ts |
| POST | /api/admin/companies/:id/deactivate | admin (suspende a empresa e encerra as sessões das contas dela); auditada | src/accounts/companies-routes.ts |
| POST | /api/admin/companies/:id/reactivate | admin + confirmação (reativa a empresa); auditada | src/accounts/companies-routes.ts |
| GET | /api/company | sessão (nome e logo da empresa da pessoa, para o topo) | src/accounts/companies-routes.ts |
| PUT | /api/admin/company | admin da empresa em uso (geral) ou administrador da empresa: nome e logo; auditada | src/accounts/companies-routes.ts |
| POST | /api/kanban-migration/preview | admin (compara o Kanban antigo do navegador; não grava) | src/crm/routes/kanban-migration.ts |
| POST | /api/kanban-migration/confirm | admin (registra a migração; idempotente); auditada (PR 6c) | src/crm/routes/kanban-migration.ts |
| GET | /api/admin/audit | admin (consulta paginada da auditoria; recusa vira `audit.view` denied) | src/ops/audit-routes.ts |
| GET | /api/admin/customer-wait | admin (lembrete e sugestão de encerramento por falta de resposta do cliente) | server.ts |
| PUT | /api/admin/customer-wait | admin; validação no servidor (400 sem gravar) | server.ts |
| GET | /api/admin/knowledge | admin (base de tipos, produtos e notas) | server.ts |
| PUT | /api/admin/knowledge | admin; normalização no servidor | server.ts |
| GET | /api/admin/settings | admin (horário de atendimento e limites dos alertas) | src/crm/routes/settings.ts |
| PUT | /api/admin/settings | admin; validação no servidor (400 sem gravar); auditada `settings.update` (PR 7a) | src/crm/routes/settings.ts |
| GET | /api/conversations/:id/photo | sessão; foto só com acesso completo à conversa, senão `url: null` | server.ts |
| GET | /api/admin/welcome | admin (mensagem automática fora do expediente) | server.ts |
| PUT | /api/admin/welcome | admin; texto limitado no servidor; auditada | server.ts |
| GET | /api/reports/heatmap | sessão; só o administrador geral, senão 403 (ADR-002 revisão 6) | server.ts |
| GET | /api/sla/clocks | sessão; todos com `alerts.view_all` ou admin, demais só conversas com acesso completo | server.ts |
| POST | /api/conversations/:id/read | sessão; `canViewConversation`, senão 404 | src/crm/routes/contacts.ts |
| GET | /api/deals | sessão; só os negócios visíveis (`canViewDeal`: os próprios, todos com `deals.view_all`) | src/crm/routes/deals.ts |
| POST | /api/deals | sessão; `canCreateDeal`; responsável = quem cria, outra conta só com `deals.manage`; auditada `deals.create` | src/crm/routes/deals.ts |
| PUT | /api/deals/:id | sessão; `canEditDeal` + `expectedVersion` (409); fora do alcance = 404; auditada `deals.update` | src/crm/routes/deals.ts |
| POST | /api/deals/:id/stage | sessão; `canEditDeal` + `expectedVersion` (409); 7 etapas do Senac; auditada `deals.stage` | src/crm/routes/deals.ts |
| GET | /api/activities | sessão; só de clientes visíveis (contato/conversa visível ou negócio visível do mesmo telefone); `?client` fora do alcance = 404 | src/crm/routes/activities.ts |
| POST | /api/clients/:key/activities | sessão; cliente visível; negócio opcional visível e do mesmo cliente; responsável = conta ativa; auditada `activities.create` | src/crm/routes/activities.ts |
| POST | /api/clients/:key/cadence | sessão; cliente visível; 5 tarefas T0 a D+7; uma em andamento por cliente e negócio (409); auditada `activities.cadence` | src/crm/routes/activities.ts |
| PUT | /api/activities/:id | sessão; cliente visível + `expectedVersion` (409); dados: autor ou admin; concluir/reabrir: responsável, autor ou admin; auditada `activities.update` | src/crm/routes/activities.ts |
| DELETE | /api/activities/:id | sessão; só nota; autor ou admin; `expectedVersion` (409); auditada `activities.delete` | src/crm/routes/activities.ts |

O teste "inventário" lê `server.ts`, `src/accounts/routes.ts` e `src/crm/routes/*.ts` e falha se aparecer rota `/api` que não esteja nesta tabela.

## 3. Eventos Socket.IO

O servidor **não recebe** eventos do cliente: só emite.

| Evento | Público | Conteúdo / sensibilidade |
|---|---|---|
| whatsapp:status | todos os sockets autenticados | `{connected, connecting}` |
| whatsapp:connected | todos | sem dados |
| whatsapp:disconnected | todos | motivo (texto) |
| whatsapp:error | todos (QR: só admin) | texto fixo, sem detalhe técnico (D5 corrigida) |
| whatsapp:qr | só admin | QR de pareamento (sensível) |
| whatsapp:line-qr | só admin | QR de pareamento de um número `{lineId, qr}` |
| whatsapp:lines | só admin | números, telefone e estado de cada um |
| whatsapp:history | cada socket, filtrado por usuário | conversas visíveis; na conexão e a cada mudança |
| whatsapp:message | sockets que podem ver a conversa | mensagem |
| whatsapp:message-updated | idem | atualização de mensagem |
| whatsapp:contact-updated | idem | dados do contato |
| whatsapp:message-status | idem | status de entrega |
| whatsapp:connecting | — | o cliente escuta, o servidor nunca emite (D6) |

## 4. Matriz de autorização (estado atual)

| Ação | Sem sessão | Proprietário | Origem não permitida | Cookie forjado/antigo |
|---|---|---|---|---|
| Ler dados (`GET /api/*` não público) | 401 | 200 | 200 em GET (só mutações são barradas) | 401 |
| Alterar dados (POST/PUT) | 401 | 200 / 4xx de validação | 403 | 401 |
| Diagnósticos (health/details, storage, whatsapp/status) | 401 | 200 | — | 401 |
| Conectar/desconectar WhatsApp | 401 | 200 | 403 | 401 |
| Cadastrar atendente | 401 | 410 | 403 | 401 |
| Transferir para outro usuário | 401 | 400 (não há atendentes) | 403 | 401 |
| Socket.IO | recusado | conecta e recebe `whatsapp:history` | recusado | recusado |

## 5. Status de atendimento

- Valores: `queue`, `in_progress`, `waiting`, `closed`. Qualquer transição é aceita; valor fora da lista = 400.
- `claim` grava `in_progress` com `assignedTo` = usuário atual.
- `assign` com `userId: ''` devolve para a fila; outro `userId` precisa ser atendente ativo, então
  `'owner'` (papel admin) e ids desconhecidos dão 400.
- Persistência: `data/conversation-assignments.json` (gravação durável, F1.6).

## 6. Kanban e localStorage

- O Kanban (`src/App.tsx`) tem etapas próprias: `novo`, `andamento`, `aguardando`, `finalizado`.
- A etapa fica só no navegador: `localStorage['conversacrm-kanban-v1']`, objeto `{telefone: etapa}`
  (chave = dígitos do telefone, 10–15 dígitos).
- Não tem relação com o `status` do servidor: mover um cartão não chama a API, e mudar o status no servidor não move o cartão.
- Consequências: outro navegador, aba anônima ou limpeza de dados perde o Kanban; não entra no backup
  de `data/` nem no espelho das planilhas; não há controle de acesso nem auditoria sobre ele;
  os indicadores "Em andamento"/"Aguardando cliente" do painel vêm do localStorage, não do servidor.
- Migrar o Kanban para o backend está fora do escopo da #83.
- **Atualização (ADR-002, seção 8):** o Kanban passou a ser uma visão do status do servidor
  (`src/ui/kanban.ts`: novo = `queue`, andamento = `in_progress`, aguardando = `waiting`,
  finalizado = `closed`). Mover um cartão chama `POST /api/conversations/:id/status` com
  `expectedVersion`; o servidor mantém `statusVersion` e `statusChangedAt` em
  `data/conversation-assignments.json` e responde 409 (`stale_version`, sem gravar) se outra pessoa
  mudou o atendimento depois. A tela não lê nem grava mais `conversacrm-kanban-v1`; a chave fica
  intacta para a migração assistida (PR seguinte).
- **Migração assistida (ADR-002, seção 8, PR 6c):** só o administrador geral vê o aviso no Kanban
  quando o navegador ainda tem `conversacrm-kanban-v1`. `POST /api/kanban-migration/preview`
  compara o quadro com o servidor (telefone normalizado, exatamente uma conversa) sem gravar nada;
  sem par (sem telefone, ambíguo, sem conversa) fica numa lista para decisão manual. O quadro
  antigo nunca guardou `movedAt`, então, pela seção 8, **todo cartão é só sugestão**: nada é
  aplicado sozinho; o proprietário marca as que quer e cada uma vai pela rota de status com a
  versão vista (regras, 409 e auditoria de sempre). `POST /api/kanban-migration/confirm` grava em
  `data/kanban-migrations.json` (hash do quadro, data, quem, contagens; sem telefones; schema
  versionado, 0600, falha fechada) e audita `kanban.migrate`. Repetir com o mesmo quadro devolve o
  registro sem gravar de novo. A chave local só é apagada depois da confirmação e da releitura da
  lista. Conta de atendente recebe 403 e uma linha `access.denied`.

## 6A. Auditoria das operações (ADR-002, PR 5)

Registro em `data/audit/audit-AAAA-MM.log` (`src/ops/audit-log.ts`), uma linha JSON por evento,
pasta 0700 e arquivos 0600. Detalhes passam por lista fechada: nunca texto de mensagem, legenda,
nome de arquivo, senha, token, cookie ou QR.

| Rota / evento | Ação auditada | Intenção antes? | Detalhes do resultado |
| --- | --- | --- | --- |
| POST /api/conversations/:id/claim | conversations.claim | sim (503 sem ela) | assignedBefore/After |
| POST /api/conversations/:id/assign | conversations.assign | sim, depois de validar o destino | assignedBefore/After |
| POST /api/conversations/:id/status | conversations.status | sim | statusBefore/After, assignedBefore/After |
| POST /api/messages/send | messages.send | sim, depois de conferir o acesso | messageId |
| POST /api/messages/send-media | messages.send_media | sim, antes de gravar o arquivo | kind, messageId |
| POST /api/whatsapp/connect | whatsapp.connect | sim | code em erro (session_locked, start_failed) |
| POST /api/whatsapp/disconnect | whatsapp.disconnect | sim | code logout_failed se o logout falhar |
| Recusas de escopo (404/403 em conversa, anexo ou contato que existe) | access.denied | não (uma linha) | route |

- Sem intenção gravada, a operação responde 503 e não acontece (falha fechada).
- Na partida, intenção sem resultado (queda no meio) ganha resultado `unknown`
  (`no_outcome_before_restart`), nunca sucesso; olha o mês atual e o anterior.
- Linha incompleta deixada por queda não estraga a seguinte: a gravação começa numa linha nova.
- Testes: `tests/f18-auditoria.test.mjs`.

## 7. Divergências encontradas (registradas, não corrigidas aqui)

- **D1** A issue cita `assignments.json`; o arquivo real é `data/conversation-assignments.json`.
- **D2** `PUT /api/contacts/:id` com id desconhecido criava o contato (upsert). **Corrigida** em PR
  próprio: id que não é contato, conversa (id, alias ou telefone) nem endereço PN/LID responde 404 sem
  gravar. Conversa sem cadastro interno e endereço PN/LID continuam editáveis, como caracterizado na
  Fase 0 (`tests/f18-contato-desconhecido.test.mjs`).
- **D3** Em `POST /api/messages/send`, se `jid` aponta para a conversa A e `to` para o telefone de B,
  a conversa vinculada é A, mas o envio vai para o jid resolvido de B. Problema de integridade
  (mensagem registrada na conversa errada). **Corrigida** em PR separado: quando `jid` indica uma
  conversa e `to` traz outro telefone, `send` e `send-media` respondem 409 sem enviar nem gravar nada
  (`tests/f18-envio-destino.test.mjs`).
- **D4** Ramos de código para `agent`/`supervisor` continuam ativos no código (inalcançáveis hoje).
  Ficam até a decisão sobre multioperador; não foram removidos para não misturar escopo.
- **D5** `whatsapp:error` ia para todos os sockets com `err.message` cru. **Corrigida** em PR próprio:
  o evento (e a resposta 500 de `POST /api/whatsapp/connect`) leva texto fixo de
  `src/whatsapp/public-error.ts`; o detalhe fica só no log. Exceção: o aviso da trava da sessão,
  que já é escrito para o usuário (`tests/f18-erros-whatsapp.test.mjs`).
- **D6** O cliente escuta `whatsapp:connecting`, que o servidor não emite (o estado vem em `whatsapp:status`).
- **D7** `GET` com origem não permitida não é barrado pelo `originGuard` (só mutações). O CORS impede
  o navegador de ler a resposta, e o cookie é `SameSite`; registrado para conhecimento.

## 8. Limites deste inventário

- Testes rodam com o dublê do Baileys e dados fictícios (`5585999990001`); nenhuma conta real.
- Não cobre o frontend além do Kanban, nem as planilhas/Power Automate.
- O inventário em si não muda comportamento; D2, D3 e D5 foram corrigidas em PRs próprios, cada um com teste de regressão.
