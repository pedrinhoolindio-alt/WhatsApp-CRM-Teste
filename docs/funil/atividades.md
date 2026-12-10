# Atividades do funil: tarefas, notas e cadência (PR 5)

Cada negócio do funil pode ter **tarefas** (com prazo opcional, marcadas como feitas) e **notas** (registro do atendimento, sem prazo). Nada é enviado ao cliente: a tarefa só lembra o atendente.

## Cadência do Guia de Vendas Senac 2027.1

O botão de cadência cria 5 tarefas com prazo a partir do início escolhido (padrão: agora): **T0, D+1, D+3, D+5 e D+7**. Os títulos são sugestões e podem ser editados. Só existe uma cadência aberta por negócio: outra só pode ser criada depois que todas as tarefas da anterior forem marcadas como feitas.

## Quem vê e quem mexe

Não há permissão nova. Vale a regra do negócio:

- quem **vê** o negócio vê as atividades dele (`canViewDeal`: os próprios; todos com `deals.view_all`);
- quem **edita** o negócio cria tarefas e notas, edita e marca como feita (`canEditDeal`: os próprios; todos com `deals.manage`);
- negócio fora do alcance = 404, com uma linha `access.denied` na auditoria.

## Rotas

| Rota | O que faz |
| --- | --- |
| `GET /api/activities[?dealId=]` | atividades dos negócios visíveis; tarefas abertas primeiro, por prazo |
| `POST /api/deals/:id/activities` | `{ kind: 'task' \| 'note', title, body?, dueAt? }` |
| `POST /api/deals/:id/cadence` | `{ start? }` (ISO com fuso); cria as 5 tarefas; 409 `cadence_open` se já houver uma aberta |
| `PUT /api/activities/:id` | `{ expectedVersion, fields?: { title, body, dueAt }, done?: boolean }`; versão velha = 409 |

Não há exclusão: a tarefa é marcada como feita e a nota fica como registro.

## Dados e auditoria

- `data/activities.json` (versão 1), gravação atômica, permissão 0600 e falha fechada na partida. Entra no backup de `data/`.
- Auditoria: `activities.create` (tipo), `activities.update` (nomes dos campos e se foi feita ou reaberta) e `activities.cadence`. O título e o texto da nota **nunca** vão para a auditoria.
