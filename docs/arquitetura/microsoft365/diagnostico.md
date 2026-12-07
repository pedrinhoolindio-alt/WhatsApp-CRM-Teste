# Diagnóstico técnico atualizado: dependências de Firebase e persistência

Base: `main` em `b541309`. Comando de inventário reproduzível: `grep -rnE "firebase|firestore" server.ts src package.json` e o teste automático `tests/firebase-dependencies.test.mjs` (PR M365-P1), que falha se um arquivo novo passar a importar Firebase.

## 1. Dependências diretas de Firebase/Firestore

| Local | O que usa | Observação |
|---|---|---|
| `package.json` | `firebase-admin@^14.5.1` | Única dependência Firebase declarada. |
| `src/auth.ts:4-5` | `firebase-admin/app`, `firebase-admin/firestore` | Coleções `crm_users` e `crm_sessions`; `runTransaction` no login, na criação de usuário, no bootstrap do admin e na migração do `crm-auth.json` legado. |
| `src/auth.ts:68-91` | `getDb()` | Lê `FIREBASE_PROJECT_ID`, `GOOGLE_CLOUD_PROJECT`, `GCLOUD_PROJECT`, `FIRESTORE_DATABASE_ID`, `FIREBASE_SERVICE_ACCOUNT_JSON` e `firebase-applet-config.json`. |
| `src/campaigns/engine.ts:1` | `@google-cloud/firestore` | **Não está no `package.json`**: chega só como dependência transitiva do `firebase-admin` (`npm ls` mostra 9.4.1). Se o `firebase-admin` sair, este import quebra. |
| `src/campaigns/engine.ts:16-23` | 8 coleções `crmCampaign*` + `crmCampaignSystem/dispatchWorker` | Transações, `batch`, `getAll`, `FieldValue.increment`, lock com lease e contador diário. O motor **não está ligado ao `server.ts`** (nenhum import), então hoje não roda. |
| `server.ts:20` | importa `src/auth.ts` | Indireto. Mensagens de log citam Firestore em `server.ts:1188`, `:1478`, `:1496`. |
| `firebase-applet-config.json` | ids do projeto Firebase/AI Studio | Contém `apiKey` web e `oAuthClientId`. Chaves web do Firebase não são segredo de servidor, mas devem sair do repositório junto com o Firebase. |
| `firebase-blueprint.json`, `firestore.rules` | metadados do AI Studio e regras deny-by-default | Manter até a retirada do Firebase (etapa final). |

Nenhum arquivo do frontend (`src/App.tsx`, `src/main.tsx`) usa Firebase.

## 2. Módulos que precisam de persistência

| Domínio | Hoje | Problema | Interface proposta (PR M365-P1) |
|---|---|---|---|
| Usuários | Firestore `crm_users`, senha scrypt | Senha local; sem organização | `UserRepository` (com `externalId` = `oid` do Entra ID) |
| Sessões | Firestore `crm_sessions` (hash do token) | Falha do Firestore derruba o processo (R2) | `SessionRepository` |
| Contatos | `data/contacts.json` (`server.ts:229-280`) | Arquivo local, gravação síncrona, sem concorrência | `ContactRepository` |
| Atribuições/status | `data/conversation-assignments.json` (`server.ts:112-130`) | Última gravação vence | `ConversationRepository.save(..., expectedVersion)` |
| Conversas e mensagens | `Map` em memória (`server.ts:111`) | Perdidas no reinício | `ConversationRepository`, `MessageRepository` (idempotente por id do canal) |
| Anexos | `data/media/` + `media-index.json` (`server.ts:230-316`) | Disco local, sem retenção | `AttachmentStore` (biblioteca SharePoint) |
| Etapa do Kanban | `localStorage` (`src/App.tsx:114`, `:141`) | Cada navegador vê um funil diferente | Campo `pipelineStage` em `ConversationRecord` |
| Campanhas, destinatários, opt-out, conversões | Firestore direto em `engine.ts` | Acoplado ao SDK; depende de transação multi-documento | `CampaignRepository`, `OptOutRepository`, `IdempotencyStore` |
| Auditoria | inexistente | Sem trilha | `AuditLog` |
| Sessão Baileys | `.baileys_auth/` | Segredo do canal; **não** vai para SharePoint | Fica fora do escopo das listas: secret store do host |

## 3. Riscos encontrados (novos ou reconfirmados)

| Id | Severidade | Risco | Tratamento proposto |
|---|---|---|---|
| M1 | Alta | O motor de campanhas depende de transação multi-documento (claim + contador diário + lock). SharePoint Lists não oferecem transação entre itens. | Claim por item com `If-Match` (ETag) + lease; contador diário em item próprio também com ETag; teste de contrato "dois claims nunca pegam o mesmo destinatário" já escrito. Prova de capacidade obrigatória antes de ligar campanhas. |
| M2 | Alta | `/api/messages/send` e `/api/messages/send-media` **não consultam opt-out**. Só o motor de campanhas consulta. | `evaluateSend()` (PR M365-P1) passa a ser chamada por todas as rotas de envio no PR M365-P4. Decisão de negócio pendente: opt-out de marketing bloqueia também resposta manual? Padrão proposto: não bloqueia. |
| M3 | Alta | Acesso institucional bloqueado por `AADSTS50105` (usuário não atribuído ao app no Entra ID, com "atribuição obrigatória" ligada). | Só a TI resolve: atribuir usuários/grupos ao app. Não contornar. Até lá, nenhum adaptador M365 pode ser testado de verdade. |
| M4 | Média | `@google-cloud/firestore` importado sem estar declarado. | Resolver junto com a migração do motor (P6) ou declarar a dependência se o motor for ligado antes. |
| M5 | Média | Nenhuma entidade tem `organizationId`; o sistema é de organização única. | As interfaces exigem `ActorContext.organizationId` desde já; o adaptador legado usará uma organização fixa (`CRM_DEFAULT_ORGANIZATION_ID`). |
| M6 | Média | Limites do SharePoint: consultas sem coluna indexada falham acima de 5.000 itens; Graph aplica throttling (HTTP 429 com `Retry-After`). | Índices definidos antes de criar as listas; paginação obrigatória nas interfaces; retry com `Retry-After`; teste de carga com dados sintéticos. |
| M7 | Média | Power Automate com gatilho HTTP é conector premium e depende de licença; a conexão Outlook pertence a uma conta. | Contratos assíncronos e idempotentes; conta/caixa institucional definida pela TI. |
| M8 | Baixa | Os logs de sucesso já evitam telefone e JID, mas vários logs de erro imprimem o objeto de erro inteiro (ex.: `server.ts:1188`, `src/auth.ts:422`), que pode trazer dados do provedor. Com Graph, respostas de erro podem conter URLs e ids internos do tenant. | Logger único com redação de campos no PR de auditoria (P3). |

Riscos já conhecidos da Fase 0 continuam valendo: R2 (falha do Firestore derruba o servidor), conversas em memória, Kanban no `localStorage`. O bypass de login (R1) foi fechado na F1.1.
