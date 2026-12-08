# ADR-002 — Vários atendentes com nível de acesso próprio

- **Status:** proposto. A direção foi confirmada pelo Pedro em 08/12/2026, às 19:44 ("Sim, planejar agora"). Os
  detalhes dependem das perguntas da seção 9 e da revisão técnica. Nada aqui foi implementado.
- **Revisão 2:** incorpora o parecer técnico do PR #88 sobre a matriz sem presumir decisões, o supervisor, as contas,
  as transições, o Socket.IO, o armazenamento, o TOTP, a auditoria, o Kanban e a reordenação dos PRs.
- **Base:** `main` após o #87. O inventário está em `docs/f18/inventario-autorizacao.md`.
- **Não autoriza:** Firebase, outro provedor de identidade, mudança de armazenamento, envio em massa nem deploy.

## 1. Contexto

Hoje o CRM tem um único usuário, o proprietário. Ele é configurado pelo ambiente, entra com senha (scrypt) e TOTP
obrigatório em produção, e a sessão fica em memória. O cadastro de usuários está desligado: `GET /api/users` devolve
`[]` e `POST /api/users` devolve 410. O código ainda tem os papéis `admin`, `supervisor` e `agent` e regras por
conversa, mas eles estão inalcançáveis (D4 do inventário) e nunca foram testados para uso real. O servidor **não
recebe** eventos do cliente pelo Socket.IO, só emite. Por isso, no tempo real, autorizar significa controlar a
**entrega** dos eventos.

## 2. Identidades e papéis

1. **O proprietário é a única identidade `admin`.** Ele continua configurado só pelo ambiente, com TOTP. A API e a
   interface não conseguem criar, editar, desativar nem rebaixar o proprietário.
2. **Contas locais só podem ter o papel `agent` ou `supervisor`.** Um payload com `role: "admin"` ou com papel
   desconhecido recebe 400 e é registrado na auditoria. Não há autocadastro nem provedor externo.
3. **Gestão de contas, exclusiva do proprietário:**
   - Ele pode criar contas, editar o nome, trocar o papel entre `agent` e `supervisor`, desativar, reativar e
     redefinir a senha ou o TOTP.
   - As operações de credencial (redefinir senha ou TOTP, trocar papel e reativar) exigem que ele confirme de novo a
     senha e o TOTP.
   - Cada uma delas incrementa a `credentialVersion` da conta. Isso derruba na hora as sessões e os sockets que
     estiverem abertos.

## 3. Matriz de acesso

✔ permitido · ✖ recusado no servidor · **[P1]**, **[P2]** = dependem das perguntas da seção 9.

| Ação | Proprietário | Supervisor | Atendente |
|---|---|---|---|
| Conectar ou desconectar o WhatsApp, ver o QR | ✔ | ✖ | ✖ |
| Diagnósticos (health/details, storage, whatsapp/status) | ✔ | ✖ | ✖ |
| Gerir contas (seção 2) | ✔ | ✖ | ✖ |
| Consultar a auditoria | ✔ | ✖ | ✖ |
| Ver as conversas atribuídas a si | ✔ | ✔ | ✔ |
| Ver a fila (sem responsável) | ✔ | ✔ | **[P1]** |
| Ver conversas atribuídas a outros | ✔ | ✔ | ✖ |
| Assumir uma conversa da fila | ✔ | ✔ | ✔ (se vê a fila) |
| Transferir para outro usuário ativo | ✔ | ✔ | ✖ |
| Devolver para a fila | ✔ | ✔ | só as dele |
| Mudar status (transições da seção 4) | ✔ | ✔ | só nas dele |
| Reabrir uma conversa encerrada | ✔ | ✔ | ✖ |
| Enviar mensagem ou anexo | ✔ | ✔ **[P2]** | só nas atribuídas a ele |
| Contatos | todos | todos | só os das conversas que ele vê |
| Anexos | todos | todos | só os das conversas que ele vê |

**[P1]** Se o atendente vê a fila, ele vê só a prévia: nome ou telefone mascarado, horário e as primeiras palavras da
última mensagem. O histórico, o contato e os anexos só aparecem depois que ele assume. Se não vê, a fila é distribuída
pelo supervisor ou pelo proprietário.

**[P2]** A recomendação é que o supervisor não envie em conversa de outra pessoa. Ele assume ou transfere primeiro,
para ficar claro quem respondeu.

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
- `closed` → `queue`, ao reabrir (só o proprietário ou o supervisor);
- qualquer estado → `queue`, ao devolver.

Uma transição inválida recebe 409. Hoje qualquer transição é aceita, então isso muda o comportamento atual e tem
testes próprios.

**Concorrência.** Assumir e transferir são operações atômicas: quem assume primeiro fica com a conversa, e o segundo
recebe 409. O servidor confere a versão da atribuição e grava em disco antes de responder. A transferência registra a
origem e o destino.

**Destino da transferência.** Só um usuário ativo com papel `agent` ou `supervisor`, ou a fila.

## 5. Armazenamento, backup e segredos

**Contas em arquivo local, com uma única instância gravando.** As contas ficam em `data/users.json`. O ADR-001 e a
trava da F1.7 já pressupõem um único processo. Arquivo local não funciona com vários processos gravando ao mesmo
tempo. Se a pergunta 3 indicar mais carga, ou mais de uma instância, o banco será escolhido **antes** da implementação,
em um ADR próprio.

**Regras do arquivo, como na F1.6:**
- falha fechada: o CRM não sobe se o arquivo estiver corrompido ou fora do schema;
- schema versionado, criação exclusiva e gravação atômica com fsync;
- permissões 0600 no arquivo e 0700 no diretório;
- limite de tamanho e de número de contas.

**Senhas.** Hash scrypt com os parâmetros versionados dentro do próprio hash, como no `CRM_OWNER_PASSWORD_HASH`. Cada
senha tem sal próprio e a comparação é em tempo constante. Se os parâmetros mudarem, o hash é refeito no próximo
login.

**Segredo TOTP.** Fica cifrado em repouso com AES-256-GCM, e a chave fica no ambiente (`CRM_USERS_TOTP_KEY`), nunca no
JSON nem no backup. Sem a chave, nenhuma conta com TOTP consegue entrar. Depois de trocar a chave, o proprietário
redefine o TOTP de cada conta.

**Backup.** O `users.json` entra no backup de `data/` com os hashes e os segredos TOTP cifrados. A chave não entra.
Se uma restauração acontecer sem a chave, o proprietário redefine o TOTP das contas. O procedimento vai para
`docs/operacao/backup-restauracao.md`.

## 6. Login, sessões e TOTP dos atendentes

- **Primeiro acesso.** O proprietário cria a conta com uma senha temporária. No primeiro login, o atendente troca a
  senha e cadastra o TOTP, que é mostrado uma única vez. Até concluir isso, ele só vê a tela de configuração. Em
  produção, nenhuma conta com TOTP pendente usa o CRM (**[P4]**).
- **TOTP.** O servidor aceita um passo a mais ou a menos de diferença. Cada código vale uma vez só, porque o último
  passo aceito fica gravado por conta. Só o proprietário redefine o TOTP de uma conta.
- **Tentativas de login.** O limite vale por conta e por origem, com espera crescente. Não existe bloqueio definitivo
  que um terceiro consiga causar sabendo só o e-mail. O proprietário pode desbloquear uma conta.
- **Sessões.** Ficam no servidor e guardam a `credentialVersion`. Sessão com versão antiga é recusada. Desativar uma
  conta revoga na hora as sessões e os sockets dela.

## 7. Auditoria

**O que é registrado:**
- login, logout e falhas de login e de TOTP;
- criação de conta, mudança de papel, desativação, reativação, redefinição de senha ou TOTP e revogação de sessão;
- assumir, transferir, devolver, mudar status e reabrir;
- envio de mensagem e de anexo;
- recusas de autorização relevantes, como tentativa de acessar recurso fora do escopo ou de virar admin;
- conectar e desconectar o WhatsApp.

**Formato.** Uma linha JSON por evento, com os campos `id` (UUID), `at` (horário UTC), `actor` (id e papel),
`action`, `target` (tipo e id), `result` (ok, negado ou erro), `requestId` e `conversationId`, quando houver. **Nunca**
entram senha, segredo TOTP, token, cookie, QR, texto de mensagem ou conteúdo de anexo.

**Arquivo.** `data/audit/audit-AAAA-MM.log`, com permissão 0600 em diretório 0700 e rotação mensal. Ele não é
servido pelas rotas de mídia nem de armazenamento. Só o proprietário consulta, e a consulta é paginada.

**Falha ao gravar** (por exemplo, disco cheio). As ações sensíveis falham fechadas e devolvem 503: gestão de contas,
transferir, reabrir, conectar e desconectar. As demais continuam, e o problema aparece no log e no health/details.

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
- Cartões sem telefone ou duplicados ficam de fora e aparecem numa lista.
- A chave local só é apagada depois da confirmação, para permitir voltar atrás.

## 9. Perguntas em aberto (decisões de produto do Pedro)

1. Serão dois níveis (proprietário e atendente) ou três, com supervisor?
2. **[P1]** O atendente vê a prévia da fila e assume sozinho, ou recebe só o que for atribuído a ele?
3. Quantos atendentes e quantas conversas por dia, mais ou menos? Isso decide entre arquivo local e banco.
4. **[P4]** O TOTP é obrigatório também para os atendentes? A recomendação é que sim.
5. **[P2]** O supervisor pode enviar em conversas atribuídas a outros? A recomendação é que não.

## 10. Plano em PRs pequenos (reordenado)

1. **Contrato de domínio e de autorização.** Uma tabela executável com papéis, visibilidade, transições e o escopo de
   cada rota e evento. Testes de contrato, positivos e negativos, marcam onde o código atual diverge. As contas ainda
   não são ativadas.
2. **Contas.** O `data/users.json` com schema, gravação atômica, backup e restauração, a CLI `npm run user:add` e a
   gestão só pelo proprietário, com confirmação de senha e TOTP. As operações de conta já entram na auditoria.
3. **Login por conta.** TOTP cifrado, limite de tentativas, sessões com `credentialVersion`, revogação e desconexão dos
   sockets.
4. **Matriz aplicada.** Em todas as rotas e entregas do Socket.IO, incluindo anexos, contatos, buscas, contagens e
   caminhos indiretos. Recurso fora do escopo recebe 404. Entram também a concorrência ao assumir e transferir e a
   auditoria de cada operação sensível.
5. **Auditoria em operação.** Consulta paginada pelo proprietário, rotação, tratamento de disco cheio e testes de não
   vazamento.
6. **Kanban e interface.** A migração controlada e as telas por papel, usando só capacidades já protegidas no
   servidor.

Cada PR precisa de CI verde no HEAD exato e de revisão independente. Nenhum PR faz deploy.

## 11. Consequências

- O modo proprietário da Issue #51 deixa de ser exclusivo, mas o proprietário continua sendo o único administrador.
- Com mais contas, a superfície de ataque aumenta. Por isso o TOTP, o limite de tentativas, a revogação, a auditoria e
  os testes negativos fazem parte do aceite de cada PR.
- Nenhum PR de implementação começa antes das respostas da seção 9 e do merge deste ADR.
