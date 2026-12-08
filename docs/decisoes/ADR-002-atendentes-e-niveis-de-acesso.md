# ADR-002 — Vários atendentes com nível de acesso próprio

- **Status:** proposto. Direção confirmada pelo Pedro em 08/12, 19:44 ("Sim, planejar agora"); os detalhes aguardam as respostas abaixo e a revisão técnica. Nada aqui foi implementado.
- **Data:** 08/12/2026.
- **Origem:** resposta do Pedro (08/12, 19:44) à pergunta da F1.8 sobre "proprietário único ou vários atendentes": o CRM
  terá atendentes e cada um terá o seu nível de acesso.
- **Base:** `main` após #87. O inventário está em `docs/f18/inventario-autorizacao.md`.
- **Não autoriza:** Firebase, outro provedor de identidade, mudança de armazenamento, envio em massa ou deploy.

## Contexto

Hoje o CRM tem um único usuário, o proprietário. Ele é configurado só por variáveis de ambiente, entra com senha
(scrypt) e código TOTP obrigatório em produção, e a sessão fica em memória. O cadastro de usuários está desligado
(`GET /api/users` → `[]`, `POST /api/users` → 410).

O código ainda tem os papéis `admin`, `supervisor` e `agent`, e regras por conversa: `canViewConversation`, assumir,
transferir e status. Hoje esses ramos não são alcançáveis (D4 do inventário). Eles são o ponto de partida, mas não
foram desenhados nem testados para uso real.

## Decisão proposta

1. **Proprietário continua como hoje.** As credenciais seguem no ambiente, com TOTP, e ele é o único administrador.
   O proprietário não pode ser criado, desativado nem rebaixado pela interface.
2. **Atendentes são contas locais do CRM, criadas pelo proprietário.** Não há autocadastro nem provedor externo.
   - Senha com hash scrypt, igual à do proprietário, e TOTP próprio, obrigatório em produção.
   - Os dados ficam em `data/users.json`, que segue as mesmas regras dos outros arquivos: fail-closed, gravação
     atômica, modo 0600 e inclusão no backup.
   - Desativar um atendente encerra as sessões dele na hora, na API e no Socket.IO.
3. **Níveis de acesso, no servidor:**

| Ação | Proprietário (admin) | Supervisor | Atendente (agent) |
|---|---|---|---|
| Conectar ou desconectar o WhatsApp, ver o QR | sim | não | não |
| Diagnósticos (health/details, storage, whatsapp/status) | sim | não | não |
| Criar, editar e desativar atendentes | sim | não | não |
| Ver conversas | todas | todas | da fila e as atribuídas a ele |
| Assumir conversa da fila | sim | sim | sim |
| Transferir ou devolver para a fila | sim | sim | só as dele, devolvendo para a fila |
| Mudar status | sim | sim | só nas dele |
| Enviar mensagem ou anexo | sim | sim | só nas atribuídas a ele |
| Ver e editar contatos | todos | todos | só os das conversas que ele vê |
| Ver anexos | todos | todos | só os das conversas que ele vê |

   O papel "supervisor" é opcional. Se o Pedro quiser só dois níveis, ele sai da tabela.
4. **Auditoria:** login, logout, falhas de login, criação e alteração de atendente, assumir, transferir, mudar
   status e envio. Cada registro guarda quem, o quê, quando e qual conversa, sem o texto das mensagens. Fica num
   arquivo local só de acréscimo, `data/audit.log`, com rotação.
5. **Estado compartilhado no servidor:** o Kanban sai do `localStorage` e passa a usar o status do servidor ou um
   campo próprio no backend. Assim todos os atendentes veem o mesmo quadro (item 4 da F1.8 no roadmap).

## Plano em PRs pequenos (cada um com testes e revisão)

1. **Contas:**
   - `data/users.json`, criar, editar e desativar (só admin) e senha com hash;
   - script `npm run user:add` para o primeiro uso;
   - testes de 401/403 para cada nível.
2. **Login de atendente:** senha e TOTP por usuário, limite de tentativas por conta e por origem, sessões por
   usuário e encerramento ao desativar.
3. **Permissões por rota e evento:** aplicar a tabela acima. Para cada rota e evento Socket.IO, um teste positivo e um
   negativo (amplia `tests/f18-autorizacao.test.mjs`).
4. **Auditoria:** `data/audit.log` e consulta pelo admin.
5. **Kanban no servidor:** migração dos dados do `localStorage` na primeira abertura, sem perda.
6. **Tela de equipe:** gestão de atendentes para o proprietário e interface por nível.

## Perguntas em aberto para o Pedro

- Os níveis serão dois (proprietário e atendente) ou três (com supervisor)?
- O atendente pode ver a fila inteira, ou só o que for atribuído a ele?
- Quantos atendentes, mais ou menos? A resposta define se arquivo local basta ou se precisaremos de banco (ADR-001,
  item 5).
- TOTP obrigatório também para os atendentes? A recomendação é sim.

## Consequências

- O "modo proprietário" da Issue #51 deixa de ser exclusivo. O proprietário continua sendo o único administrador.
- A decisão aumenta a superfície de ataque, porque passa a haver mais contas. Por isso o TOTP, o limite de tentativas,
  a auditoria e os testes negativos fazem parte do aceite.
- Nenhum PR de implementação começa antes das respostas às perguntas em aberto e do merge deste ADR.
