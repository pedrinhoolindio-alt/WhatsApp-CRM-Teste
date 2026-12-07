# Relatório técnico da Fase 0: auditoria e rede de segurança

**Data:** 07/12/2026 · **Repositório:** `pedrinhoolindio-alt/WhatsApp-CRM-Teste` · **Commit auditado:** `5a0742f` (main)
**Referência consultada:** `pedrinhoolindio-alt/WhatsApp-CRM` (`34c34c5`)
**Briefing:** `CRM_Inteligente_Handoff_Claude_Code_v1.md`

---

## Resumo no formato da seção 10

- **Objetivo:** auditar o código atual sem alterar funcionalidades, registrar o comportamento real e criar uma rede de segurança (testes + CI) para as próximas etapas.
- **Arquivos alterados:** nenhum arquivo do aplicativo. Adicionados `tests/`, `docs/auditoria/`, script `test` no `package.json` e `package-lock.json`; `.github/workflows/validate.yml` passa a rodar em todo PR e na main, com Node 22, `npm ci`, lint, build e testes.
- **Banco/migrações:** nenhuma.
- **Segurança:** nenhum controle novo nesta etapa. 1 risco crítico e 5 altos registrados (seção 3), nenhum corrigido, aguardando autorização.
- **Testes:** `npm test` → 21 passam, 0 falham, 1 pendente (todo do risco R2). Duração ~14 s.
- **Build:** `npm run lint` ok (tsc sem erros); `npm run build` ok (vite, 1606 módulos, JS 242 kB).
- **Pendências:** decisões da seção 6; destino dos 7 PRs abertos antigos (seção 5); F0.1 (remoção do `bun.lock` após validar o AI Studio).
- **Commit:** ver o PR desta etapa.
- **Próxima etapa recomendada:** Fase 1, tarefa F1.1 (fechar o bypass de autenticação), depois da revisão deste relatório.

---

## 1. Mapa da arquitetura atual

```
Navegador (React 18 + Vite 6, um único componente App.tsx com 860 linhas)
   │  fetch /api/*  (cookie HttpOnly conversacrm_session)
   │  Socket.IO     (eventos whatsapp:*)
   ▼
server.ts (Express 4 + Socket.IO, 1531 linhas, um único processo)
   ├─ src/auth.ts ────────► Firestore (crm_users, crm_sessions) via firebase-admin
   ├─ Baileys 7.0.0-rc14 ─► WhatsApp Web (sessão em .baileys_auth/)
   ├─ Map em memória ─────► conversas e mensagens
   ├─ data/*.json ────────► contatos, atribuições, índice de anexos
   └─ data/media/ ────────► arquivos de anexos
src/campaigns/engine.ts ─► Firestore (crmCampaigns...)  ⚠️ não é importado por ninguém
```

- **Stack confirmada:** React 18.3, Vite 6.4, TypeScript 5.9 (strict), Express 4.22, Socket.IO 4.8, Baileys 7.0.0-rc14 (com patch no `postinstall`), firebase-admin 14, pino, qrcode, Tailwind 3 (instalado; o CSS é escrito à mão em `index.css`).
- **Execução:** `npm start` = `tsx server.ts`. Em modo dev, o Vite roda como middleware dentro do Express; em produção, serve `dist/`.
- **Deploy:** a documentação aponta Cloud Run + Firestore (`roles/datastore.user`). Não há Dockerfile nem configuração de deploy no repositório.
- **Firebase:** `firebase-applet-config.json` aponta para o projeto `relatorio-ouvidoria` (banco nomeado do AI Studio). O `apiKey` web não é segredo, mas o projeto parece ser compartilhado com outro sistema.
- **Lockfile:** no commit auditado havia só `bun.lock`, e o CI usava `npm install` sem lock. **Estado após este PR:** `package-lock.json` é o lockfile oficial do npm e do CI, o workflow usa `npm ci` em Node 22, e o `bun.lock` permanece temporariamente, sem ser usado pelo workflow, até a compatibilidade com o Google AI Studio ser validada (tarefa F0.1, ver R13).

## 2. Inventário de funcionalidades

Detalhe completo, com o que foi observado executando o servidor, em [`comportamento-atual.md`](comportamento-atual.md).

| Funcionalidade | Estado |
|---|---|
| Login individual, papéis admin / supervisor / atendente | funcional (Firestore), sessão de 12 h, um login derruba as outras sessões do mesmo usuário |
| Cadastro de usuários (admin) | funcional |
| Conexão WhatsApp por QR (admin) | funcional (não testada aqui para não parear um número) |
| Inbox em tempo real: texto, anexos de entrada e saída, status de entrega | funcional, mas **só em memória** |
| Contatos: listar, editar, iniciar conversa | funcional, em JSON local |
| Atribuição, assumir, transferir, status do atendimento | funcional, em JSON local |
| Kanban de 4 etapas | funcional, mas **salvo no navegador de cada pessoa** |
| Dashboard e Relatórios | contadores simples no navegador |
| Tarefas, Etiquetas, filtro "Não lidas" | **apenas placeholders** |
| Campanhas (motor com consentimento, opt-out, limites, KPIs) | **código presente, mas desligado do servidor** |

**Repositório de referência (`WhatsApp-CRM`):** é uma versão anterior e menor (Baileys 6.7, 500 linhas de servidor, sem login, anexos ou equipes). Tudo que ele tem já existe no Teste. Não há nada a reaproveitar dele no momento.

## 3. Riscos e problemas

Ordenados por gravidade. Nenhum foi corrigido.

| # | Gravidade | Problema | Evidência |
|---|---|---|---|
| R1 | **Crítico** | O bypass de login vale para **qualquer** `NODE_ENV` diferente de `production`. O script `npm start` não define `NODE_ENV`, e o Cloud Run também não define. Um deploy que esqueça essa variável fica aberto para qualquer pessoa como administrador, inclusive para conectar o WhatsApp e ler todas as conversas. O bypass cobre HTTP, Socket.IO, `/api/auth/me` e o frontend. | `server.ts:40-49`, `server.ts:1469`, `App.tsx:796`; testes "COMPORTAMENTO ATUAL" |
| R2 | **Alto** | Se o Firestore não estiver acessível (sem credencial), login, `/api/users` e qualquer requisição com **qualquer** cookie de sessão **encerram o processo inteiro**. Em produção, basta alguém enviar um cookie inventado para derrubar o servidor nesse cenário. Não foi verificado se falhas transitórias de rede com credencial válida têm o mesmo efeito. | reproduzido com `curl`; erro não tratado vindo de `google-gax` |
| R3 | **Alto** | Conversas e mensagens existem só em memória: um reinício ou novo deploy apaga todo o histórico. | `server.ts:108` |
| R4 | **Alto** | Contatos, atribuições e anexos em arquivos JSON locais, regravados inteiros a cada mudança, sem trava. No Cloud Run o disco é efêmero e não é compartilhado entre instâncias. | `server.ts:109-127`, `225-312` |
| R5 | **Alto** | Não existe conceito de organização (`organization_id`) em nenhuma entidade. O isolamento Senac / SESC / Fecomércio do briefing teria de ser construído do zero. | todo o código |
| R6 | **Alto** | Não há trilha de auditoria de ações (login, transferência, edição de contato, conexão do WhatsApp). | todo o código |
| R7 | Médio | Login sem limite de tentativas (força bruta). | `auth.ts:321` |
| R8 | Médio | Kanban salvo no `localStorage`: cada atendente vê um funil diferente, e os dados se perdem ao limpar o navegador. | `App.tsx:73-142` |
| R9 | Médio | CORS liberado: Express com `cors()` (qualquer origem) e Socket.IO com `origin:true, credentials:true`. O cookie `SameSite=Lax` reduz o risco, mas a configuração deveria listar as origens permitidas. | `server.ts:34-36` |
| R10 | Médio | O motor de campanhas e `docs/CAMPAIGNS_API.md` descrevem uma API que **não está ativa**. O commit `21bb083`, intitulado "remove development preview authentication", também removeu a ligação das campanhas e a dependência `@google-cloud/firestore` (o `engine.ts` só compila porque o pacote vem junto com o firebase-admin). | `git show 21bb083` |
| R11 | Médio | Baileys é uma biblioteca não oficial, em versão *release candidate*, com patch aplicado no `postinstall`. Existe risco de bloqueio do número e de quebra quando o WhatsApp mudar. | `package.json`, `scripts/` |
| R12 | Baixo | `npm audit`: 3 vulnerabilidades altas em `ws` via `socket.io-client` (usado só no navegador; impacto real baixo). | `npm audit --omit=dev` |
| R13 | Baixo | Builds não reproduzíveis (sem `package-lock.json`; o CI usava `npm install` e o repositório só tinha `bun.lock`). **Tratado neste PR (decisão do proprietário no PR #42):** npm é o gerenciador oficial do CI e dos comandos documentados; `package-lock.json` é o lockfile usado pelo `npm ci`; `bun.lock` permanece temporariamente por compatibilidade não verificada com o Google AI Studio e não é usado pelo workflow. A remoção fica para a tarefa F0.1. | `.github/workflows/validate.yml` |
| R14a | Médio | `firebase-admin` 14 exige **Node 22 ou superior**, mas o README e o CI usavam Node 20. Em Node 20 a verificação de tipos falha em `src/auth.ts` (8 erros). Corrigido neste PR no CI e no README (Node 22); o ambiente de produção precisa ser conferido. | log do CI do PR #42, primeira execução |
| R14 | Baixo | O README está desatualizado (o requisito de Node já foi corrigido neste PR): cita a porta 3001, o script `npm run server` (que não existe) e o arquivo `data/crm-auth.json` (substituído pelo Firestore). | `README.md` |
| R15 | Baixo | Todo o frontend está em um único componente de 860 linhas, o que dificulta testar e evoluir as telas. | `src/App.tsx` |

### Divergências entre o briefing e o código

1. O briefing lista "Tarefas" e "Relatórios" como funcionalidades existentes. Tarefas é só um placeholder e Relatórios mostra apenas 4 contadores.
2. O briefing cita "documentação inicial de campanhas". A documentação existe, mas o motor está desligado (R10).
3. O briefing descreve o bypass "em `requireAuth`". Ele também está no Socket.IO, em `/api/auth/me` e no frontend (R1).
4. O briefing não menciona o Firestore como base de usuários. Ela já está em uso, em um projeto Firebase chamado `relatorio-ouvidoria`.

## 4. Proposta de arquitetura-alvo multi-organização

Evolução incremental do mesmo repositório, sem reescrita:

1. **Uma base relacional** com `organization_id` obrigatório em toda tabela operacional. O isolamento é garantido no servidor por um contexto de requisição (`req.ctx = { userId, organizationId, role, permissions }`) montado a partir da sessão, nunca do que o frontend envia.
2. **Camada de repositórios** (`src/server/repos/*`) que recebe sempre o `organizationId` do contexto. As rotas deixam de mexer em `Map` e arquivos diretamente. É isso que permite migrar uma entidade por vez.
3. **Autorização por permissão** (`leads:read`, `conversations:assign`…) mapeada a partir dos papéis atuais, verificada em middleware.
4. **Auditoria** em tabela própria (`audit_log`: quem, organização, ação, entidade, quando, IP), gravada pela camada de repositórios.
5. **Separar `server.ts`** em módulos (auth, whatsapp, conversas, contatos, mídia), sem mudar comportamento, protegido pelos testes de caracterização.
6. **WhatsApp** continua no Baileys durante o piloto, isolado atrás de uma interface de "canal", para permitir trocar depois pela API oficial (Cloud API) sem mexer no CRM.

## 5. Banco de dados e estratégia de migração

**Decisão preliminar (revisão do PR #42): PostgreSQL.** Provedor e ADR ficam para a F1.5.

**Recomendação: PostgreSQL gerenciado** (Cloud SQL, por já estarmos no Google Cloud, ou Supabase / Neon), com migrações versionadas e reversíveis em SQL.

Por quê:
- Os dados do CRM são relacionais: leads, funil, etapas, tarefas, atribuições, campanhas e auditoria se cruzam o tempo todo.
- O BI da seção 5.6 (conversão por etapa, SLA, custo por matrícula) é natural em SQL e caro de fazer no Firestore.
- Transações e chaves estrangeiras protegem a integridade; o *Row Level Security* do Postgres serve como segunda barreira de isolamento entre organizações.
- O PR aberto #39 já explorava Supabase, o que indica que a direção não é estranha ao projeto.

Alternativa: continuar no Firestore. Evita infraestrutura nova, mas complica relatórios, consultas com junções e isolamento por organização. **Essa decisão é sua e do ChatGPT** (seção 13 do briefing). Até lá, a camada de repositórios (item 4.2) pode ser construída sem depender da escolha.

**Migração (uma entidade por vez, cada uma em um PR):**
1. Usuários e sessões (hoje Firestore) → tabela `users`/`sessions` com `organization_id`. Script de importação idempotente.
2. Contatos (`contacts.json`) → `contacts`. Script de importação; leitura do JSON desligada depois de validar.
3. Atribuições (`conversation-assignments.json`) → `conversation_assignments`.
4. Conversas e mensagens (memória) → `conversations`/`messages`. Primeira vez que o histórico sobrevive a reinício.
5. Kanban (`localStorage`) → etapas no servidor, já no modelo do funil de 7 etapas.
6. Anexos → armazenamento de objetos (Cloud Storage) com metadados no banco.

### PRs abertos antigos

Há 7 PRs abertos de novembro: #29 e #30 (persistência e SQLite, empilhados sobre branches antigas), #33 (remover login local), #35 (campanhas, com conflito), #39 (Supabase), #40 (bot de resposta automática), #41 (endurecimento de anexos; CI falhando). Recomendo **não fazer merge de nenhum agora**, decidir caso a caso depois desta revisão e fechar os que forem substituídos pelo novo plano.

## 6. Plano de execução da Fase 1 (Fundação segura)

Cada tarefa é um PR pequeno; todos passam pelo CI e pela revisão do ChatGPT antes do seu merge.

| Tarefa | Depende de | Critério de aceite |
|---|---|---|
| **F1.1** Fechar o bypass nos **três caminhos**: middleware HTTP/API (incluindo `/api/auth/me`), Socket.IO e frontend (`import.meta.env.DEV`). O bypass só liga com `CRM_DEV_AUTH_BYPASS=true` explícito, e o servidor **recusa iniciar** se essa variável estiver ligada junto com `NODE_ENV=production`. Scripts separados e explícitos: `dev` (Vite como middleware, como hoje) e `start` / `start:prod` (`NODE_ENV=production`, serve `dist/`), sem mudar o fluxo local. | — | Testes: (a) sem a variável, em qualquer `NODE_ENV`, rotas `/api`, `/api/auth/me` e Socket.IO exigem login; (b) o build do frontend só pula o login se a mesma flag estiver ligada no build de desenvolvimento; (c) flag + produção impede o servidor de subir; (d) os dois scripts são exercitados no CI (dev serve a SPA pelo Vite; prod serve `dist/`). Os testes "COMPORTAMENTO ATUAL" de bypass são atualizados no mesmo PR. |
| **F1.2** Tratar falha do Firestore sem derrubar o processo (R2) | — | O `todo` de R2 vira teste isolado (servidor próprio): login, `/api/users` e cookie inventado com Firestore indisponível respondem 503, e o processo continua vivo e respondendo `/api/health` depois. |
| **F1.3** Limite de tentativas no login e CORS com lista de origens | F1.1 | Testes de 429 após N tentativas e de origem recusada. |
| **F1.4** Separar `server.ts` em módulos, sem mudar comportamento | F1.1 | Todos os testes de caracterização continuam passando sem alteração. |
| **F1.5** Decisão de banco registrada em ADR + infraestrutura local de testes (Postgres em container no CI) | sua decisão | ADR aprovado; CI sobe o banco e roda as migrações para cima e para baixo. |
| **F1.6** Tabelas `organizations`, `users`, `memberships`, `audit_log`, com migrações reversíveis | F1.5 | Migração aplica e reverte no CI. |
| **F1.7** Contexto de organização + autorização por permissão no servidor | F1.6 | Testes de isolamento: um usuário da organização A não lê nem altera nada da organização B, mesmo enviando o id de B. |
| **F1.8** Migrar contatos, atribuições e conversas para o banco (um PR por entidade) | F1.7 | O histórico sobrevive a reinício; os scripts de importação são idempotentes; os testes de caracterização equivalentes continuam passando. |
| **F1.9** Auditoria das ações principais | F1.7 | Login, transferência, edição de contato e conexão do WhatsApp geram registro consultável pelo admin. |

### Tarefa separada da Fase 0

| Tarefa | Depende de | Critério de aceite |
|---|---|---|
| **F0.1** Remover o `bun.lock` em PR próprio | validação do fluxo real do AI Studio sem o arquivo | Importação, instalação de dependências e inicialização do app no AI Studio funcionam sem `bun.lock`, com o resultado documentado no PR. |

## 7. Informações e credenciais necessárias mais adiante

Não solicitadas agora. Nenhum segredo foi lido ou exposto nesta etapa.

- Decisão de banco e hospedagem (Cloud SQL, Supabase ou outro) e quem será o dono da conta.
- Um projeto Firebase/GCP **dedicado** ao CRM, ou confirmação de que `relatorio-ouvidoria` pode continuar sendo usado.
- Conta de serviço com acesso ao banco escolhido, para homologação.
- Número de WhatsApp **de teste** para validar a conexão em homologação.
- Domínio e URL de homologação, para configurar CORS e cookies.
- Mais adiante: app Meta (Lead Ads, Instagram, Messenger), acesso ao VS Omnia, se houver API.
