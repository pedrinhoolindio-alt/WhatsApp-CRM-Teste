# Registro do comportamento atual (Fase 0)

**Data:** 07/12/2026 · **Commit auditado:** `5a0742f` (main) · **Ambiente:** Node 22, sem credenciais Google/Firestore, sem sessão do WhatsApp, dados temporários.

Este documento descreve o que o sistema **faz hoje**, observado executando o servidor real, e não o que deveria fazer. Nada foi alterado no código do aplicativo. Os itens marcados ⚠️ parecem falhas e estão detalhados no relatório (`relatorio-fase0.md`), aguardando decisão antes de qualquer correção.

Os testes automáticos em `tests/characterization.test.mjs` reproduzem cada linha marcada com ✅.

## Como foi observado

```bash
npm ci && npm run lint && npm run build        # Node 22; todos passam
npm test                                        # 21 testes passam, 1 pendente (todo)
```

O servidor foi iniciado com `CRM_DATA_DIR` e `WHATSAPP_AUTH_DIR` apontando para pastas temporárias. Nenhuma conexão com o WhatsApp foi iniciada e nenhuma mensagem foi enviada.

## Modo desenvolvimento (qualquer `NODE_ENV` diferente de `production`)

| Chamada | Resultado observado | Teste |
|---|---|---|
| `GET /api/health` | 200, público, `connected:false` | ✅ |
| `GET /api/auth/me` | 200 com usuário fixo "Administrador (preview)", **sem login** ⚠️ | ✅ |
| `GET /api/conversations` | 200, `[]` (conversas ficam só em memória) | ✅ |
| `GET /api/contacts` | 200, `[]` | ✅ |
| `POST /api/messages/send` sem WhatsApp | 409 "WhatsApp não está conectado." | ✅ |
| `POST /api/messages/send-media` sem WhatsApp | 409 | ✅ |
| `POST /api/contacts/start` sem WhatsApp | 409 | ✅ |
| `PUT /api/contacts/:id` sem trocar telefone | 200, grava `data/contacts.json` | ✅ |
| `PUT /api/contacts/:id` com telefone curto | 400 | ✅ |
| `POST /api/conversations/:id/claim│assign│status` inexistente | 404 | ✅ |
| `GET /api/media/abc` / id desconhecido | 400 / 404 | ✅ |
| `POST /api/campaigns` | 404: **rotas de campanha não estão ligadas** ⚠️ | ✅ |
| `POST /api/whatsapp/disconnect` sem sessão | 200 `{ok:true}` | ✅ |
| Rota fora de `/api` | 200, página do app (Vite em modo middleware) | ✅ |
| Socket.IO sem cookie | **aceito**; recebe `whatsapp:status` e `whatsapp:history` ⚠️ | ✅ |
| `GET /api/users` sem credenciais do Firestore | **processo do servidor encerra** ⚠️ | não automatizado (derruba o processo) |
| `POST /api/users` sem credenciais do Firestore | **processo do servidor encerra** ⚠️ | idem |
| `POST /api/auth/login` sem credenciais do Firestore | **processo do servidor encerra** ⚠️ | idem |

No frontend, `import.meta.env.DEV` também pula a tela de login e usa o mesmo usuário de preview.

## Modo produção (`NODE_ENV=production`)

| Chamada | Resultado observado | Teste |
|---|---|---|
| `GET /api/health` | 200, público | ✅ |
| `GET /api/auth/me` sem cookie | 401 `{user:null}` | ✅ |
| `GET /api/conversations`, `/api/contacts` sem cookie | 401 "Sessão expirada. Entre novamente." | ✅ |
| Socket.IO sem cookie | recusado com "Não autenticado" | ✅ |
| Qualquer rota `/api` com **qualquer** cookie `conversacrm_session`, sem Firestore disponível | **processo do servidor encerra** ⚠️ | não automatizado |

## Onde cada dado fica hoje

| Dado | Onde | Sobrevive a reinício? |
|---|---|---|
| Conversas e mensagens | memória (`Map`) | **não** |
| Contatos | `data/contacts.json` | sim, se o disco persistir |
| Atribuição e status do atendimento | `data/conversation-assignments.json` | sim, se o disco persistir |
| Anexos e índice | `data/media/` + `data/media-index.json` | sim, se o disco persistir |
| Etapa do Kanban | `localStorage` **de cada navegador** | só naquele navegador; não é compartilhada entre atendentes |
| Usuários e sessões | Firestore (`crm_users`, `crm_sessions`) | sim |
| Sessão do WhatsApp | `.baileys_auth/` local | sim, se o disco persistir |

## Telas do frontend

| Tela | Estado real |
|---|---|
| Login | funcional (Firestore); pulada em modo dev |
| Tempo real (inbox/chat) | funcional: texto, anexos, status de entrega |
| Clientes / Contatos | funcional: listar, editar, iniciar conversa |
| Negócios / Kanban | funcional, 4 etapas fixas, salvo só no navegador |
| Dashboard | contadores calculados no navegador |
| Relatórios | 4 contadores; sem relatório analítico |
| Tarefas | **apenas texto de "próxima etapa"** |
| Etiquetas, filtro "Não lidas" | **botões mostram aviso de "próxima etapa"** |
| Configurações | estado do WhatsApp e cadastro de usuários (admin) |
| Atribuição / transferência / status | funcional, com regras por papel |
