# Revisão antes do deploy: ambiente, persistência, WhatsApp, segredos e segurança

> Atualizado na Issue #51: o CRM não usa mais Firebase; acesso exclusivo do proprietário.

Base: `main` em `fb1eefb` (PRs #42, #46, #47 e #48 integrados). Data: 07/12/2026.
Escopo: só diagnóstico. Nenhum comportamento do CRM foi alterado neste PR; ele acrescenta
este documento, o inventário de variáveis (`.env.example`) e um teste que mantém esse
inventário em dia.

Decisões que já valem e foram respeitadas: sem envolver a TI do Sesc; dados copiados para
planilhas no OneDrive da conta de Pedro pelo fluxo "CRM - Armazenamento" (modo espelho);
sem deploy nesta fase; só Pedro faz merge e deploy.

## Resumo

| # | Gravidade | Tema | Achado | Proposta |
|---|---|---|---|---|
| S1 | **Alto** | Segurança | `/api/health` é público e devolve `lastConnectionDiagnosis`, com os 8 primeiros caracteres da `advSecretKey` e da chave de identidade do WhatsApp, além do motivo da última desconexão. | **Resolvido no PR S-A**: `/api/health` responde só `{ ok: true }`; o diagnóstico foi para `/api/whatsapp/status` (só administrador) e perdeu os prefixos de chaves. |
| S2 | **Alto** | WhatsApp | A pasta `.baileys_auth` (credenciais do número) é criada com permissão padrão (pasta 0755, arquivos 0644): qualquer usuário da máquina lê a sessão. | **Resolvido no PR S-A**: `process.umask(0o077)` e a árvore inteira fechada na partida (pastas 0700, arquivos 0600, recursivo, sem seguir links), inclusive o que já existia. |
| S3 | **Alto** | Persistência | Conversas e mensagens continuam só em memória (R3). Com o espelho ligado o histórico fica guardado na planilha, mas depois de reiniciar o CRM mostra a lista vazia até chegarem mensagens novas. | **Resolvido no PR P-B**: na partida o servidor lê Conversas e Mensagens da planilha (uma leitura de cada tabela, com prazo e 3 tentativas) e remonta a lista; o resultado aparece em `/api/storage/status` → `restore`. |
| S4 | **Alto** | Persistência | Tudo que o servidor grava fica em duas pastas (`CRM_DATA_DIR`, padrão `./data`, e `WHATSAPP_AUTH_DIR`, padrão `./.baileys_auth`). Em hospedagem com disco efêmero (Cloud Run sem volume) um novo deploy perde contatos, atribuições, anexos, o registro do espelho e a sessão do WhatsApp (exige novo QR). | Checklist de produção abaixo |
| S5 | **Alto** | Segurança | R2: sem Firestore acessível, login e cookie inventado derrubavam o processo. | **Resolvido na Issue #51** (Firebase removido; teste em `tests/characterization.test.mjs`) |
| S6 | Médio | Segurança | R7 resolvido na Issue #51 (429 após 5 erros). R9: CORS aberto no Express e no Socket.IO (`origin: true, credentials: true`). | **R9 resolvido no PR F1.3**: CORS fechado por padrão (só `CRM_ALLOWED_ORIGINS`), origem conferida no Socket.IO (`allowRequest`) e nas rotas `/api` que mudam dados. |
| S7 | Médio | Segredos | O log de partida do Baileys imprime `meId` (número do WhatsApp conectado) e prefixos de chaves; o mesmo diagnóstico de S1 vai para o log a cada mudança de conexão. Logs de hospedagem costumam ficar retidos e visíveis a mais gente. | **Resolvido no PR S-A**: logs sem `meId` e sem prefixos de chaves; erros do WhatsApp sanitizados (sem números nem jids); o QR Code só vai para administradores (antes ia para todos os sockets). |
| S8 | Médio | Persistência | `contacts.json` e `media-index.json` são gravados com permissão padrão (0644); só `conversation-assignments.json` e o registro do espelho usam 0600. A pasta `media/` também é criada aberta. | **Resolvido no PR S-A** (mesma correção de S2). |
| S9 | Médio | Segurança | Sem cabeçalhos de segurança (CSP, `X-Frame-Options`/`frame-ancestors`, `X-Content-Type-Options`, `Referrer-Policy`). `trust proxy` agora é configurável por `CRM_TRUST_PROXY` (Issue #51). | **Resolvido no PR F1.3** (cabeçalhos; CSP, `X-Frame-Options` e HSTS só em produção). |
| S10 | Médio | Persistência | Só uma instância pode rodar: duas instâncias abririam a mesma sessão do WhatsApp e brigariam pela conexão. A trava do espelho (`planilhas-espelho.lock`) usa o PID e só protege processos na mesma máquina. | Checklist: máximo 1 instância |
| S11 | Médio | Persistência | Se o registro do espelho (`planilhas-espelho.json`) se perder, a reconciliação relê a planilha. O fluxo lista no máximo 5000 linhas por tabela; acima disso a conferência fica incompleta. Hoje está longe do limite, mas Mensagens chega lá primeiro. | Acompanhar; tratar antes de 5000 mensagens |
| S12 | Baixo | Segredos | `firebase-applet-config.json` apontava para o projeto `relatorio-ouvidoria`, compartilhado com outro app. | **Resolvido na Issue #51** (arquivo removido; o CRM não usa Firebase) |
| S13 | Baixo | Segurança | `npm audit --omit=dev`: 3 vulnerabilidades altas em `ws` via `socket.io-client` (R12, inalterado). | **Resolvido no PR S13**: `overrides` no `package.json` força `ws ^8.23.1` em todo o projeto (o `engine.io-client` mais recente ainda fixa `~8.21`); `npm audit` zerado; teste impede o lockfile de voltar a ter cópia vulnerável. |
| S14 | Baixo | Segredos | Não existia `.env.example`, e o `.gitignore` (`.env.*`) ignoraria um. | **Tratado neste PR** |

O que já está bom e foi conferido: o bypass de login exige opt-in e é recusado em produção
(F1.1); o cookie de sessão é `HttpOnly`, `SameSite=Strict` e `Secure` em produção; senha do
proprietário só como hash `scrypt` com sal; token de sessão guardado só como hash; a URL do fluxo nunca é impressa
(`describeStorageConfig`) e erros do espelho não carregam dados pessoais; `.baileys_auth/`,
`data/` e `.env` estão no `.gitignore`; o `loggedOut` apaga a sessão local.

## 1. Persistência dos dados

Onde cada coisa vive hoje:

| Dado | Onde | Sobrevive a reinício? | Vai para a planilha? |
|---|---|---|---|
| Login do proprietário | variáveis de ambiente (hash da senha); sessão em memória | Credencial sim; sessão não (novo login) | Não |
| Contatos | `data/contacts.json` | Sim, se o disco persistir | Sim |
| Atribuição e status da conversa | `data/conversation-assignments.json` | Sim, se o disco persistir | Sim (na linha da conversa) |
| Conversas e mensagens | memória do processo | **Não** | Sim |
| Anexos | `data/media/` + `data/media-index.json` | Sim, se o disco persistir | Sim (`/CRM/Anexos`) |
| Registro do espelho e trava | `data/planilhas-espelho.json` e `.lock` | Sim, se o disco persistir | — |
| Sessão do WhatsApp | `.baileys_auth/` | Sim, se o disco persistir | Não (e não deve ir) |
| Kanban | `localStorage` de cada navegador (R8) | Só naquele navegador | Não |

Pontos de atenção:
- O espelho só acrescenta e atualiza; não apaga linhas da planilha quando a memória volta
  vazia depois de reiniciar. O histórico fica a salvo na planilha e, desde o PR P-B, volta para a
  tela na partida.
- Perder `data/` sem perder a planilha é recuperável para o espelho (reconcilia), mas perde
  contatos editados que ainda não tinham sido copiados e os arquivos de anexo locais.
- Perder `.baileys_auth/` só exige parear de novo pelo QR.

## 2. Sessões do WhatsApp (Baileys)

- A pasta da sessão equivale a estar logado no número: quem a copia envia e lê mensagens
  como o CRM. Tratar como segredo (S2), nunca copiar para planilha, OneDrive ou backup aberto.
- Usar **um número de teste** no ambiente de desenvolvimento. O número oficial só no ambiente
  de produção, para não haver duas máquinas disputando a mesma sessão.
- Só um processo por sessão (S10). Ao trocar de máquina: desconectar na antiga
  (`/api/whatsapp/disconnect`) antes de parear na nova.
- Baileys é não oficial e está em versão RC com patch no `postinstall` (R11): risco de
  bloqueio do número e de quebra quando o WhatsApp muda. Envio em massa continua desligado.

## 3. Variáveis e segredos

Inventário completo em [`.env.example`](../../.env.example); o teste
`tests/env-example.test.mjs` falha se o código passar a ler uma variável que não esteja lá,
ou se alguém colar um valor de segredo no arquivo.

Segredos de fato: `CRM_POWER_AUTOMATE_URL`, `CRM_OWNER_PASSWORD_HASH` (hash da senha
do proprietário; a senha em si não fica em lugar nenhum), `CRM_OWNER_TOTP_SECRET`
(segredo da verificação em duas etapas) e a pasta
`WHATSAPP_AUTH_DIR`. Onde guardar: segredos do Codespaces no ambiente de desenvolvimento e
o gerenciador de segredos da hospedagem em produção. Nunca em issue, PR, chat ou print.
Se a URL do fluxo vazar: no Power Automate, salvar o gatilho de novo gera outra URL
(a antiga para de funcionar) e atualizar a variável.

## 4. Checklist de produção (para quando houver deploy)

- [ ] `npm run build` e `npm start` (`NODE_ENV=production`); `CRM_DEV_AUTH_BYPASS` ausente.
- [ ] Node 22 ou superior.
- [ ] `CRM_DATA_DIR` e `WHATSAPP_AUTH_DIR` em volume persistente, só leitura do usuário do serviço.
- [ ] Exatamente **uma** instância (sem autoescala horizontal).
- [ ] Segredos no gerenciador da hospedagem, nunca em arquivo do repositório.
- [ ] HTTPS na frente; domínio definido para fechar CORS (F1.3).
- [ ] `CRM_TRUST_PROXY` igual ao número real de proxies na frente do servidor (0 se não houver).
- [ ] S1, S2, S6 (CORS) e S7 resolvidos antes de expor a URL.
- [ ] `CRM_OWNER_EMAIL` e `CRM_OWNER_PASSWORD_HASH` configurados (sem eles o servidor não sobe).
- [ ] `CRM_OWNER_TOTP_SECRET` configurado e testado no celular (verificação em duas etapas; obrigatória em produção, sem ela o servidor não sobe).
- [ ] Uma única instância do Node usando a pasta de dados: o registro do último código TOTP (`owner-totp.json`) não tem trava entre processos.
- [ ] Backup da pasta `data/` (sem `.baileys_auth`) além da planilha.
- [ ] Número de WhatsApp de produção diferente do de desenvolvimento.

## 5. Ambiente de desenvolvimento pelo navegador

Requisitos: Node 22, porta 3000 com WebSocket (Socket.IO), saída para a internet (WhatsApp e
Power Automate), disco que guarde `data/` e `.baileys_auth/` entre sessões, segredos fora do
repositório e acesso restrito a Pedro.

| Opção | Conta nova? | Custo | Prós | Contras |
|---|---|---|---|---|
| **GitHub Codespaces** (recomendado) | Não (usa o GitHub de Pedro) | Cota mensal gratuita da conta pessoal (120 horas-núcleo e 15 GB) | VS Code no navegador; segredos do Codespaces viram variáveis de ambiente; porta encaminhada é privada por padrão (só quem está logado como Pedro abre); disco do codespace guarda `data/` e a sessão enquanto ele existir; configuração versionada em `.devcontainer/` | Desliga após inatividade (o WhatsApp cai junto e volta ao religar); cota gratuita limitada a uma máquina de 2 núcleos por ~60 h/mês |
| Google AI Studio (já usado) | Não | Gratuito | Já conhece o fluxo | Não é ambiente de desenvolvimento completo (sem terminal, sem testes, sem git real); motivo do `bun.lock` ainda existir |
| Firebase Studio | Não | Gratuito | Integra com Firebase | **Sendo encerrado pelo Google** (prazo de migração em março de 2027); não vale começar nele |
| Máquina na nuvem própria (VM) | Sim | Pago | Fica ligada 24 h | Pedro administraria servidor, atualizações e firewall; é praticamente o deploy |

Proposta: Codespaces, configurado por um PR com `.devcontainer/devcontainer.json`
(Node 22, `npm ci`, porta 3000 privada, sem segredos no arquivo), com o número de teste e
`CRM_STORAGE_BACKEND=legacy` por padrão. O espelho para a planilha real só liga se Pedro
cadastrar `CRM_POWER_AUTOMATE_URL` nos segredos do Codespaces. Nenhuma conta é criada.

## 6. Próximos PRs propostos (um por etapa)

| PR | Conteúdo | Critério de aceite |
|---|---|---|
| **S-A** | Endurecer o que vaza: `/api/health` público responde só `ok` (diagnóstico vai para rota de admin); sessão do WhatsApp e `data/` com permissão 0700/0600; logs sem número e sem prefixo de chave. | Testes: health anônimo sem campos de diagnóstico; admin vê diagnóstico; arquivos criados com 0600. |
| **ENV** | `.devcontainer/` para Codespaces, conforme seção 5. | Codespace abre, `npm ci`, `npm test` e `npm run dev` funcionam; nenhum segredo no repositório. |
| ~~F1.2~~ | Substituído pela Issue #51 (remoção do Firebase). | — |
| **F1.3** | CORS por lista de origens e cabeçalhos de segurança (S6, S9). Limite de tentativas e `trust proxy` (`CRM_TRUST_PROXY`) já entraram na Issue #51. | Origem fora da lista recusada no HTTP e no Socket.IO; cabeçalhos presentes nas respostas. |
| **P-B** | Ler conversas e mensagens da planilha na partida (S3). | Reiniciar o servidor mantém o histórico visível. |

Perguntas registradas para Pedro e para o ChatGPT estão na descrição do PR.
