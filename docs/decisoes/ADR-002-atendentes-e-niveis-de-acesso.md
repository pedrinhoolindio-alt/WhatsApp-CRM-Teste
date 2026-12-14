# ADR-002 — Vários atendentes com nível de acesso próprio

- **Status:** proposto, com todas as perguntas de produto respondidas pelo Pedro (última em 08/12/2026, às 20:18).
  Passa a aceito com o merge deste PR. Nada aqui foi implementado.
- **Revisão 2:** incorpora o parecer técnico do PR #88 sobre a matriz sem presumir decisões, o supervisor, as contas,
  as transições, o Socket.IO, o armazenamento, o TOTP, a auditoria, o Kanban e a reordenação dos PRs.
- **Revisão 3:** detalha o que a reavaliação técnica pediu. São sete pontos: o [P4] condicionado à resposta, o envelope
  do TOTP cifrado, a lista fechada da auditoria que falha fechada, a desativação incrementando a versão, os critérios
  entre arquivo e banco, a prévia da fila minimizada e a identificação dos cartões na migração do Kanban.
- **Revisão 4:** registra as respostas do Pedro de 08/12, 20:10 (volume, TOTP dos atendentes, horário e limites dos
  alertas). Na mesma revisão, o parecer técnico de 20:12 pediu precisões: seção 11
  condicionada à 1b, valores de inatividade e de tentativas, relógio do TMA e validação e backup do `settings.json`.
- **Revisão 5:** 20:18, o Pedro respondeu a 1b: **só ele é o administrador geral.**
- **Revisão 6 (14/12/2026):** depois de testar os logins de atendente, o Pedro decidiu: *"a funcionalidade principal
  é atendimento e acompanhamento apenas dos seus resultados de vendas. Tudo relacionado a relatório será acessado
  apenas por admins"*. A caixa `reports.view` sai do catálogo e relatórios passam a ser exclusivos do administrador
  geral (seção 3A). Clientes e Atividades continuam para o atendente, só com o que é dele (escolha do Pedro, 02:00).
- **Respostas do Pedro (08/12):**
  - 20:05: responder em conversas de outros é permitido. Hoje isso é a caixa `conversations.reply_any`.
  - 20:05: o Pedro pediu alertas de tempo estourado (TME, TMA etc.), descritos na seção 8A.
  - 20:07: **dois tipos de acesso.** O administrador geral acessa tudo. Os demais usuários têm as permissões que o
    administrador marcar em caixas no cadastro. Essa decisão substitui os papéis fixos `agent` e `supervisor` (seções
    2 e 3).
  - 20:10 (revisão 4): (a) assumir sozinho da fila ou só receber conversas atribuídas fica a critério do
    administrador, definido por atendente no cadastro, o que já são as caixas `queue.view` e `queue.claim`; (b) o volume
    de atendimento ainda não é conhecido; (c) **os atendentes não usam TOTP**, login e senha bastam; (d) o horário de
    atendimento dos alertas é **configurado dentro do CRM**.
- **Base:** `main` após o #87. O inventário está em `docs/f18/inventario-autorizacao.md`.
- **Não autoriza:** Firebase, outro provedor de identidade, mudança de armazenamento, envio em massa nem deploy.

## 1. Contexto

Hoje o CRM tem um único usuário, o proprietário. Ele é configurado pelo ambiente, entra com senha (scrypt) e TOTP
obrigatório em produção, e a sessão fica em memória. O cadastro de usuários está desligado: `GET /api/users` devolve
`[]` e `POST /api/users` devolve 410. O código ainda tem os papéis `admin`, `supervisor` e `agent` e regras por
conversa, mas eles estão inalcançáveis (D4 do inventário) e nunca foram testados para uso real. O servidor **não
recebe** eventos do cliente pelo Socket.IO, só emite. Por isso, no tempo real, autorizar significa controlar a
**entrega** dos eventos.

## 2. Identidades e tipos de acesso (decisão do Pedro, 08/12 20:07)

Há **dois tipos de acesso**:

1. **Administrador geral:** acessa tudo. É o proprietário, configurado só pelo ambiente e com TOTP. A API e a interface
   não conseguem criar, editar, desativar nem rebaixar o proprietário. Ele é o **único** administrador geral e o único
   que gere contas (resposta do Pedro à 1b, 08/12 20:18). Nenhuma conta cadastrada pode receber acesso de
   administrador geral.
2. **Usuário com permissões marcadas:** cada pessoa cadastrada recebe as permissões que o administrador marcar em
   caixas de seleção. Não há papéis fixos: "supervisor" passa a ser só um nome para um conjunto de caixas marcadas.
   - No servidor, a conta guarda `permissions: string[]` com códigos do catálogo da seção 3. Um código desconhecido,
     ou uma tentativa de conceder algo exclusivo do administrador, recebe 400 e é registrada na auditoria.
   - **Modelos prontos:** "Atendente" e "Supervisor" vêm com caixas pré-marcadas, só para agilizar o cadastro. Depois
     de aplicado, o modelo não fica ligado à conta: o que vale são as caixas marcadas.
   - Não há autocadastro nem provedor externo.

**Gestão de contas (só o administrador geral):**
- Ele cria contas, edita o nome, marca ou desmarca permissões, desativa, reativa e redefine a senha.
- Para alterar permissões, redefinir a senha e reativar uma conta, ele precisa confirmar de novo a própria senha e o
  TOTP dele.
- Cada uma dessas operações incrementa a `credentialVersion` da conta. Isso derruba na hora as sessões e os sockets
  abertos. Assim, uma permissão retirada deixa de valer imediatamente, e não só no próximo login.
- **Desativar** também incrementa a `credentialVersion`, marca a conta como inativa, invalida as sessões e desconecta
  os sockets. **Reativar** incrementa de novo e nunca restaura sessões antigas.

## 3. Catálogo de permissões

**Base de todo usuário** (sempre ativa, sem caixa):
- ver as conversas atribuídas a ele;
- enviar mensagem e anexo nessas conversas;
- mudar o status delas (transições da seção 4);
- devolvê-las para a fila;
- ver os contatos e anexos delas.

**Caixas que o administrador pode marcar:**

| Código | Caixa na tela de cadastro | O que libera |
|---|---|---|
| `queue.view` | Ver a fila de espera | Ver a prévia das conversas sem responsável (só metadados, ver abaixo) |
| `queue.claim` | Assumir conversas da fila | Assumir da fila. Exige `queue.view` |
| `conversations.view_all` | Ver conversas de outros atendentes | Ver todas as conversas, com histórico, contato e anexos |
| `conversations.reply_any` | Responder em conversas de outros | Enviar em conversa de outra pessoa sem assumir, com `sentBy` registrado (antiga [P2]). Exige `conversations.view_all` |
| `conversations.assign` | Distribuir e transferir conversas | Atribuir da fila e transferir entre usuários ativos |
| `conversations.reopen` | Reabrir conversas encerradas | `closed` → `queue` |
| `contacts.view_all` | Ver todos os contatos | Lista completa de contatos |
| `contacts.edit` | Editar contatos | Editar nome e telefone dos contatos que ele vê |
| `alerts.view_all` | Ver alertas de todos | Alertas de tempo de todas as conversas, além dos alertas das conversas dele |

**Modelos pré-marcados:**
- **Atendente:** `queue.view` e `queue.claim`.
- **Supervisor:** todas as caixas acima.

**Exclusivo do administrador geral** (não pode ser concedido por caixa):
- conectar ou desconectar o WhatsApp e ver o QR;
- diagnósticos (health/details, storage, whatsapp/status);
- gerir contas e permissões;
- configurar os limites dos alertas;
- consultar a auditoria;
- **relatórios e BI** (revisão 6): Visão 360, mapa de calor dos encerramentos, análise de relatório por IA e
  relatórios de TME, TMA e TPR. Antes era a caixa `reports.view`, que foi retirada.

Se o Pedro quiser delegar algum desses itens, ele vira uma caixa nova numa revisão deste ADR.

### 3A. O que o atendente vê (revisão 6, 14/12/2026)

A função do atendente é **atender e acompanhar os próprios resultados de vendas**. Vale para qualquer conta que não
seja o administrador geral, inclusive a criada pelo modelo Supervisor.

| Menu | Atendente | Observação |
|---|---|---|
| Meus resultados (para o admin, "Visão geral") | sim | Resumo das conversas dele e "Minhas vendas": só negócios em que ele é o responsável e tarefas atribuídas a ele, sem ranking por atendente |
| Caixa de entrada | sim | Conversas dele e a fila, conforme as caixas |
| Atendimento (e Quadro de atendimentos) | sim | |
| Negócios | sim | Os dele; os de outros só com `deals.view_all` |
| Clientes | sim | Contatos das conversas dele; todos só com `contacts.view_all` |
| Atividades | sim | Tarefas e notas dos clientes que ele vê |
| Visão 360 (relatórios e BI) | **não** | Escondido no menu; `/api/reports/heatmap` e `/api/ai/report-analysis` respondem 403 |
| Automação | **não** | Escondido no menu |
| Configurações | **não** | Escondido no menu; as rotas `/api/admin/*` já eram só do administrador |

**Contas gravadas com `reports.view`:** o código é descartado na leitura do `users.json` (não invalida o arquivo) e
some na próxima gravação. Pelo cadastro e pela API, `reports.view` é recusado como permissão desconhecida (400).

**Prévia da fila (`queue.view` sem `conversations.view_all`):** mostra só metadados mínimos: nome de exibição ou
telefone mascarado (`+55 85 9••••-••01`), horário e tipo da última mensagem. O texto da mensagem **não aparece**,
porque pode conter dado pessoal. O histórico, o contato e os anexos só aparecem depois de assumir. Testes garantem que
nada disso sai pela API nem pelo Socket.IO antes da atribuição. Sem `queue.view`, o usuário só recebe o que for
atribuído a ele.

Regras gerais:
- **Recurso fora do escopo recebe 404, e não 403,** para não revelar que existe. Vale para conversa, contato, anexo e
  mídia.
- Listas, buscas, contagens, prévias e exportações usam o mesmo filtro. Cada uma tem um teste de não vazamento.
- **Socket.IO:**
  - Cada evento de conversa só vai para os sockets cujo usuário pode ver a conversa naquele momento. Numa
    transferência, o atendente anterior para de receber e o novo passa a receber.
  - O `whatsapp:history` é calculado por usuário.
  - Desativar a conta ou mudar a `credentialVersion` desconecta os sockets dela na hora, e a sessão antiga não
    consegue reconectar.

## 4. Atendimento: estados, transições e concorrência

**Estados e transições.** Os estados são `queue`, `in_progress`, `waiting` e `closed`. As transições válidas são:
- `queue` → `in_progress`, ao assumir;
- `in_progress` ⇄ `waiting`;
- `in_progress` ou `waiting` → `closed`;
- `closed` → `queue`, ao reabrir (administrador ou quem tem `conversations.reopen`);
- qualquer estado → `queue`, ao devolver.

Uma transição inválida recebe 409. Hoje qualquer transição é aceita, então isso muda o comportamento atual e tem
testes próprios.

**Concorrência.** Assumir e transferir são operações atômicas: quem assume primeiro fica com a conversa, e o segundo
recebe 409. O servidor confere a versão da atribuição e grava em disco antes de responder. A transferência registra a
origem e o destino.

**Destino da transferência.** Só um usuário ativo, ou a fila. Transferir exige `conversations.assign`.

## 5. Armazenamento, backup e segredos

**Contas em arquivo local, com uma única instância gravando.** As contas ficam em `data/users.json`. O ADR-001 e a
trava da F1.7 já pressupõem um único processo. Arquivo local não funciona com vários processos gravando ao mesmo
tempo.

A escolha entre arquivo e banco é fechada **antes** do PR de contas, com critérios que dá para medir. O arquivo local
só é usado se **todos** abaixo forem verdadeiros. Se algum falhar, o banco é escolhido num ADR próprio antes da
implementação:

| Critério | Limite para arquivo local |
|---|---|
| Instâncias que gravam | exatamente 1 (trava da sessão da F1.7) |
| Contas de atendente | até 20 |
| Atendentes ao mesmo tempo | até 10 |
| Gravações de estado (atribuição, status, auditoria) | até 5 por segundo em pico; até 50 mil eventos de auditoria por mês |
| Retenção da auditoria | até 12 meses em arquivos mensais |
| Backup e restauração de `data/` | até 5 minutos, conferidos no ensaio da F1.9 |

O Pedro ainda não sabe o volume (resposta de 08/12, 20:10). Por isso o arquivo local é adotado **com vigilância**: o
CRM recusa a 21ª conta, mede no `/api/health/details` (só administrador) o número de contas, de sessões simultâneas,
as gravações por segundo em pico e os eventos de auditoria do mês, e mostra um aviso ao administrador quando qualquer
medida passar de 80% do limite. Passar do limite não migra nada sozinho: abre a necessidade de um ADR de banco.

**Regras do arquivo, como na F1.6:**
- falha fechada: o CRM não sobe se o arquivo estiver corrompido ou fora do schema;
- schema versionado, criação exclusiva e gravação atômica com fsync;
- permissões 0600 no arquivo e 0700 no diretório;
- limite de tamanho e de número de contas.

**Senhas.** Hash scrypt com os parâmetros versionados dentro do próprio hash, como no `CRM_OWNER_PASSWORD_HASH`. Cada
senha tem sal próprio e a comparação é em tempo constante. Se os parâmetros mudarem, o hash é refeito no próximo
login.

**Sem TOTP para atendentes (decisão do Pedro, 08/12 20:10).** As contas de atendente não guardam segredo TOTP, então
não existe `CRM_USERS_TOTP_KEY` nem rotação de chave nesta etapa. O TOTP continua obrigatório para o administrador
geral, que é configurado pelo ambiente. Se um dia o TOTP de atendentes voltar, ele entra por um ADR próprio, com o
segredo cifrado em repouso (AES-256-GCM, chave fora do JSON e do backup), como proposto na revisão 3 deste documento.

**Backup.** O `users.json` entra no backup de `data/` com os hashes de senha. O procedimento vai para
`docs/operacao/backup-restauracao.md`.

## 6. Login e sessões dos atendentes

- **Primeiro acesso.** O proprietário cria a conta com uma senha temporária, que vale por 24 horas e uma vez só. No
  primeiro login, o atendente troca a senha. Até concluir isso, ele só vê a tela de troca de senha.
- **Sem TOTP, com estes controles obrigatórios** (o antigo [P4], respondido "não" pelo Pedro):
  - senha de no mínimo 12 caracteres, conferida contra uma lista local de senhas comuns;
  - limite de tentativas mais rígido por conta: 5 falhas seguidas em 15 minutos impõem espera crescente (1, 2, 4,
    8 e no máximo 15 minutos), zerada após um login válido;
  - sessão de até 8 horas, encerrada também após 30 minutos sem atividade;
  - aviso de novo login na auditoria, visível para o administrador;
  - o administrador pode encerrar as sessões de qualquer conta a qualquer momento.
- **Valores ajustáveis.** Os números acima (30 minutos, 5 falhas, esperas) são o padrão do PR de login, com testes, e
  só podem ser mudados para valores mais restritivos sem um novo ADR.
- **Tentativas de login.** O limite vale por conta e por origem, com espera crescente. Não existe bloqueio definitivo
  que um terceiro consiga causar sabendo só o e-mail. O proprietário pode desbloquear uma conta.
- **Sessões.** Ficam no servidor e guardam a `credentialVersion`. Sessão com versão antiga é recusada. Desativar uma
  conta revoga na hora as sessões e os sockets dela.

## 7. Auditoria

**O que é registrado:**
- login, logout e falhas de login e de TOTP;
- criação de conta, mudança de permissões (com a lista antes e depois), desativação, reativação, redefinição de senha e revogação de sessão;
- assumir, transferir, devolver, mudar status e reabrir;
- envio de mensagem e de anexo;
- recusas de autorização relevantes, como tentativa de acessar recurso fora do escopo ou de virar admin;
- conectar e desconectar o WhatsApp.

**Formato.** Uma linha JSON por evento, com os campos `id` (UUID), `at` (horário UTC), `actor` (id e tipo de acesso),
`action`, `target` (tipo e id), `phase`, `result`, `requestId` e `conversationId`, quando houver.

**Intenção e resultado.** Cada operação da lista de falha fechada gera duas linhas com o mesmo `requestId`:
1. `phase: "intent"` (`result: "pending"`), gravada com fsync **antes** de executar a ação;
2. `phase: "outcome"`, gravada depois, com `result` igual a `ok`, `denied` ou `error`.

Recusas de autorização geram uma única linha `outcome` com `result: "denied"`.

Para envio de mensagem e de anexo, o resultado é:
- `ok`, com o id da mensagem, quando o WhatsApp confirma;
- `error`, quando a falha é conhecida;
- `unknown`, quando a resposta não chega.

Uma `intent` sem `outcome` (por exemplo, queda do processo) é lida como resultado **incerto**, nunca como sucesso. A
consulta mostra esses casos marcados, e a partida do servidor registra um `outcome` `unknown` para cada `intent`
pendente. **Nunca**
entram senha, segredo TOTP, token, cookie, QR, texto de mensagem ou conteúdo de anexo.

**Arquivo.** `data/audit/audit-AAAA-MM.log`, com permissão 0600 em diretório 0700 e rotação mensal. Ele não é
servido pelas rotas de mídia nem de armazenamento. Só o proprietário consulta, e a consulta é paginada.

**Gravação antes da ação.** A linha de intenção é acrescentada e sincronizada com `fsync` **antes** de executar a
ação. Para cada operação da lista abaixo, se a gravação falhar (disco cheio, permissão, erro de E/S), a ação **não é
executada** e a resposta é 503:
- gestão de contas e de credenciais: criar, editar, alterar permissões, desativar, reativar, redefinir senha e
  revogar sessão;
- assumir, atribuir, transferir e devolver para a fila;
- mudar status e reabrir;
- enviar mensagem e enviar anexo;
- conectar e desconectar o WhatsApp.

O que **não** falha fechado, e por quê:
- **login e logout**, para que o proprietário consiga entrar e resolver o problema do disco; a falha fica registrada
  no log e no health/details;
- **leituras** (listar, abrir conversa, baixar anexo), que não mudam estado;
- **mensagens recebidas do WhatsApp**, que não dependem de ação de um usuário; perdê-las causaria dano maior.

**Rotação.** No início do mês é criado um arquivo novo. Se essa criação falhar, a gravação continua no arquivo do mês
anterior e o problema aparece no health/details. Se também não for possível gravar no arquivo anterior, vale a regra
de falha fechada acima.

## 8. Kanban

O servidor passa a ser a fonte da verdade e não haverá uma segunda máquina de estados. As etapas do Kanban viram uma
visão do status do servidor:

| Status do servidor | Etapa do Kanban |
|---|---|
| `queue` | novo |
| `in_progress` | andamento |
| `waiting` | aguardando |
| `closed` | finalizado |

Mover um cartão chama a mesma rota de status, com as mesmas regras de transição e permissão.

**Migração do `localStorage`:**
- Acontece uma vez por navegador e só é oferecida ao proprietário.
- Ela mostra as diferenças entre o quadro local e o servidor e não sobrescreve nada sem confirmação.
- Cada cartão local é casado com uma conversa do servidor **pelo telefone normalizado** (só dígitos, de 10 a 15) e só
  quando há **exatamente uma** conversa com aquele número. Ficam de fora, numa lista para decisão manual:
  - cartão sem telefone;
  - telefone que casa com mais de uma conversa;
  - telefone que não casa com nenhuma (por exemplo, número trocado depois do cartão).
- **Versão por cartão.** A partir do PR do Kanban, cada mudança local de etapa guarda `movedAt` (UTC). O servidor já
  tem `assignedAt` e passa a manter `statusVersion` (inteiro que sobe a cada mudança) e `statusChangedAt`. Na
  migração, o cliente envia para cada cartão `movedAt` e o `statusVersion` que viu na última leitura. Se a versão do
  servidor for maior que a vista, ou se `statusChangedAt` for posterior a `movedAt`, o status do servidor prevalece e o
  cartão vira divergência para decisão. Cartões antigos sem `movedAt` não sobrescrevem nada e só aparecem como
  sugestão.
- A migração é idempotente:
  - grava no servidor um registro da migração com hash do conteúdo local, data e quem confirmou;
  - repetir a migração com o mesmo conteúdo não muda nada;
  - nenhum cartão sobrescreve um status do servidor que tenha sido alterado depois da última mudança local;
  - esse caso conta como divergência e aparece para decisão.
- A chave local só é apagada depois que o servidor confirma a migração e a tela relê os status. Até isso acontecer, ela
  continua disponível para voltar atrás.

## 8A. Alertas de tempo de atendimento (pedido do Pedro em 08/12)

**Indicadores**, calculados no servidor a partir dos horários que ele já registra:
- **TME (tempo de espera):** do momento em que a conversa entra na fila (primeira mensagem do cliente ou devolução)
  até ser assumida.
- **TMA (tempo de atendimento):** do momento em que a conversa é assumida até ser encerrada. O tempo em `waiting`
  (aguardando o cliente) **conta** no TMA, e o relatório mostra à parte quanto dele foi em `waiting`. Se a conversa
  voltar para a fila, o atendimento em curso termina ali e a próxima atribuição abre um novo intervalo; o TMA da
  conversa é a soma dos intervalos.
- **TPR (tempo da primeira resposta):** da mensagem do cliente até a primeira resposta de um usuário do CRM.
- **Cliente sem resposta:** tempo desde a última mensagem do cliente sem resposta, numa conversa em `in_progress`
  ou `waiting`.

**Como os intervalos são contados:** cada indicador é a soma, em segundos, só dos trechos que caem dentro do horário
de atendimento. Uma mudança no horário configurado vale a partir dela e não recalcula tempos já fechados.

**Limites e horário configurados dentro do CRM** (decisão do Pedro, 08/12 20:10). Só o administrador geral altera,
numa tela de configurações, e cada alteração entra na auditoria. Os valores ficam em `data/settings.json`, com as
mesmas regras de arquivo da seção 5. Cada indicador tem um nível de atenção e um nível estourado. Os valores iniciais
abaixo são só um ponto de partida, para o Pedro ajustar no próprio CRM:

| Indicador | Atenção | Estourado |
|---|---|---|
| TME | 5 min | 15 min |
| TPR | 2 min | 5 min |
| TMA | 30 min | 60 min |
| Cliente sem resposta | 5 min | 15 min |

**Horário de atendimento:** dias da semana com início e fim (por exemplo, segunda a sexta, 8h às 18h), mais uma
lista de datas sem expediente, no fuso `America/Fortaleza`.

**Validação no servidor** (a interface não é a única camada): dias de 0 a 6 sem repetição; horários `HH:MM` com início
antes do fim; datas `AAAA-MM-DD` válidas, no máximo 366; limites em minutos, inteiros de 1 a 1.440, com a atenção
menor que o estouro. Um valor fora disso recebe 400 e nada é gravado. O `data/settings.json` segue as regras de
arquivo da seção 5 (falha fechada, schema versionado, gravação atômica, 0600) e **entra** no backup e na restauração
de `data/`. Os tempos só correm dentro do horário: uma mensagem que
chega às 22h começa a contar na abertura do dia seguinte. Fora do horário nenhum alerta é disparado. Enquanto o
horário não for configurado, o padrão é 24 horas por dia.

**Alertas:**
- aparecem na tela em tempo real, por meio de um evento Socket.IO `crm:sla-alert`, e destacam a conversa na lista e no
  Kanban;
- a entrega segue as permissões: cada usuário vê os alertas das conversas dele, e o administrador e quem tem
  `alerts.view_all` veem todos;
- cada alerta é disparado uma vez por conversa e nível, e é limpo quando a situação se resolve;
- o servidor verifica os tempos a cada 30 segundos;
- não envia nada para o cliente e não depende do WhatsApp;
- alertas por e-mail ou som ficam para uma etapa posterior.

**Relatório:** médias e percentis de TME, TMA e TPR por período e por atendente. Só o administrador geral tem acesso
(revisão 6).

**Persistência:** os horários de cada etapa (entrada na fila, assumida, primeira resposta, encerrada) ficam na
atribuição da conversa, com gravação durável como na F1.6, para que os tempos sobrevivam a um reinício.

## 9. Perguntas em aberto (decisões de produto do Pedro)

1. ~~Níveis~~ **Respondida (20:07):** dois tipos de acesso, com permissões marcadas em caixas (seções 2 e 3).
   - ~~1b~~ **Respondida (20:18): só o Pedro** é administrador geral.
2. ~~[P1]~~ Virou as caixas `queue.view` e `queue.claim`, marcadas por pessoa, e não precisa mais de resposta.
3. ~~Volume~~ **Respondida (20:10):** ainda não se sabe. Arquivo local com vigilância dos limites (seção 5).
4. ~~[P4]~~ **Respondida (20:10): não.** Atendentes entram com e-mail e senha, com os controles da seção 6.
5. ~~[P2]~~ **Respondida: sim** (seção 3).
6. ~~Alertas~~ **Respondida (20:10):** horário de atendimento e limites configuráveis no CRM pelo administrador,
   com valores iniciais na seção 8A.

## 10. Plano em PRs pequenos (reordenado)

1. **Contrato de domínio e de autorização.** Uma tabela executável com o catálogo de permissões, visibilidade, transições e o escopo de
   cada rota e evento. Testes de contrato, positivos e negativos, marcam onde o código atual diverge. As contas ainda
   não são ativadas. Implementado em `src/domain/access-contract.ts` e `tests/f18-contrato-permissoes.test.mjs`; as
   divergências do código atual ficam em `CURRENT_DIVERGENCES` (C1–C6). Achado: o id da conversa é o JID, que contém o
   telefone completo, então a prévia da fila usa um id opaco (`queuePreviewId`, HMAC com chave gerada a cada partida).
2. **Contas.** O `data/users.json` com schema, gravação atômica, backup e restauração, a CLI `npm run user:add` e a
   gestão só pelo proprietário (cadastro com caixas de permissão e modelos), com confirmação da senha e do TOTP do proprietário. As operações de conta já entram na auditoria.
3. **Login por conta.** Senha com política mínima, troca obrigatória da senha temporária, limite de tentativas, sessões com `credentialVersion`, revogação e desconexão dos
   sockets.
4. **Permissões aplicadas.** Em todas as rotas e entregas do Socket.IO, incluindo anexos, contatos, buscas, contagens e
   caminhos indiretos. Recurso fora do escopo recebe 404. Entram também a concorrência ao assumir e transferir e a
   auditoria de cada operação sensível.
5. **Auditoria em operação.** Consulta paginada pelo proprietário, rotação, tratamento de disco cheio e testes de não
   vazamento.
6. **Kanban e interface.** A migração controlada, a tela de cadastro com caixas e as telas conforme as permissões, usando só capacidades já protegidas no
   servidor.
7. **Tempos e alertas (seção 8A).** Horários de cada etapa persistidos, cálculo de TME, TMA e TPR, tela de
   configurações com horário de atendimento e limites, alerta em tempo real filtrado pelas permissões e relatório só para o administrador geral (revisão 6).

Cada PR precisa de CI verde no HEAD exato e de revisão independente. Nenhum PR faz deploy.

## 11. Consequências

- O modo proprietário da Issue #51 deixa de ser exclusivo, mas o proprietário continua sendo o único administrador
  geral e o único que gere contas (1b). Ter outro administrador geral no futuro exige um novo ADR.
- Com mais contas, a superfície de ataque aumenta. Sem TOTP nos atendentes, a política de senha, o limite de tentativas, as sessões curtas, a revogação, a auditoria e
  os testes negativos fazem parte do aceite de cada PR.
- Nenhum PR de implementação começa antes das respostas da seção 9 e do merge deste ADR.
