# Notas e atividades do Cliente (PR 5, issue #128)

Cada cliente pode ter **notas internas** e **atividades de acompanhamento** (tarefas). As duas ficam ligadas ao cliente pelo telefone (ou pelo jid do WhatsApp quando não há telefone, como em `contactKey`). Ligar a um **negócio** é opcional, e o negócio precisa ser do mesmo cliente. Nada é enviado ao cliente: a tarefa só lembra o atendente.

- **Tarefa:** título, descrição, responsável **obrigatório** (conta ativa; padrão = quem cria; `null` é recusado), prazo opcional e estado pendente ou concluída. **Atrasada não é gravada**: a API devolve `overdue`, calculado pelo prazo na hora da leitura.
- **Nota:** título e texto (com quebras de linha), sem prazo, sem responsável e sem estado.
- **Cadência do Guia de Vendas Senac 2027.1:** cria 5 tarefas com prazo a partir do início (padrão: agora): **T0, D+1, D+3, D+5 e D+7**. Só uma cadência em andamento por cliente e negócio.

## Quem vê e quem mexe

| Ação | Quem pode |
| --- | --- |
| Ver e registrar notas e tarefas | quem já vê o cliente: contato/conversa visível (mesma regra de `GET /api/contacts`) ou negócio visível do mesmo telefone; o administrador geral vê tudo |
| Editar título, texto, prazo e responsável | quem criou, ou o administrador geral |
| Concluir e reabrir tarefa | o responsável, quem criou, ou o administrador geral |
| Excluir nota | quem escreveu, ou o administrador geral (tarefa não é excluída: é concluída) |

Cliente fora do alcance = **404**, também por chamada direta à API, com uma linha `access.denied` quando há algo daquele cliente no CRM (id inventado não vira linha de auditoria).

## Rotas

| Rota | O que faz |
| --- | --- |
| `GET /api/activities[?client=]` | notas e tarefas dos clientes visíveis; pendentes primeiro, por prazo; cada uma com `overdue` |
| `POST /api/clients/:key/activities` | `{ kind: 'task' \| 'note', title, body?, dueAt?, dealId?, assigneeId? }` |
| `POST /api/clients/:key/cadence` | `{ start?, dealId?, assigneeId? }`; 409 `cadence_open` se já houver uma em andamento |
| `PUT /api/activities/:id` | `{ expectedVersion, fields?: { title, body, dueAt }, assigneeId?, done? }`; versão velha = 409 |
| `DELETE /api/activities/:id` | `{ expectedVersion }`; só nota |

## Dados e auditoria

- `data/activities.json` (versão 1), separado de `deals.json` e das atribuições de conversa. Gravação atômica, permissão 0600 e falha fechada na partida. Entra no backup e na restauração de `data/`.
- Auditoria fail-closed (a intenção é gravada antes; sem auditoria = 503 e nada muda): `activities.create`, `activities.update` (nomes dos campos e se foi concluída ou reaberta), `activities.delete` e `activities.cadence`. O título e o texto **nunca** vão para a auditoria.
