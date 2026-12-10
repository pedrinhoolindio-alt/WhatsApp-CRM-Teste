# Negócios do funil comercial (PR 2 do novo layout)

O negócio (lead) é separado do status do atendimento. A conversa mostra **quem está atendendo agora**. O negócio mostra **em que ponto da matrícula está o interessado**. Um negócio pode existir sem conversa (formulário, telefone, presencial) e pode apontar para uma conversa (`conversationId`).

## Etapas (Guia de Vendas Faculdade Senac 2027.1)
1. Lead recebido
2. Contato realizado
3. Interesse qualificado
4. Inscrição iniciada
5. Inscrição concluída
6. Seleção/aprovação
7. Matrícula confirmada

Um negócio pode ir de qualquer etapa para qualquer outra, inclusive voltar. O `stageHistory` guarda o caminho, com quem moveu e quando, e serve de base para a conversão por etapa (PR 7).

## Campos
Os campos são nome, telefone, e-mail, curso de interesse, origem (lista fechada do handoff, seção 3), campanha, objetivo, disponibilidade, forma de ingresso, próximo passo e data do próximo passo, além da conversa vinculada.
- **Sem valores em reais, descontos ou SLA fixo** (handoff, seções 3 e 4).
- Validação no servidor (`src/domain/deals.ts`).

## Permissões
| Quem | Vê | Edita, move de etapa |
| --- | --- | --- |
| Toda conta ativa | os negócios que estão com ela | os negócios que estão com ela |
| `deals.view_all` | todos, inclusive os sem responsável | só os seus |
| `deals.manage` (exige `deals.view_all`) | todos | todos, e troca o responsável |
| Administrador geral | todos | todos |

Um negócio fora do alcance responde 404 e gera uma linha `access.denied`.

## Arquivo e auditoria
- Os dados ficam em `data/deals.json` (versão 1), com gravação atômica, permissão 0600 e falha fechada na partida. O arquivo entra no backup de `data/`.
- PUT e mudança de etapa exigem `expectedVersion`. Uma versão velha responde 409 com o negócio atual.
- A auditoria registra `deals.create`, `deals.update` (só os nomes dos campos) e `deals.stage` (etapa antes e depois).

## Rotas
`GET /api/deals`, `POST /api/deals`, `PUT /api/deals/:id`, `POST /api/deals/:id/stage`. Ver também `docs/f18/inventario-autorizacao.md`.

## Fica para depois
- Motivo de perda ou desqualificação.
- Ligar o negócio automaticamente à conversa do WhatsApp.
- A tela do Pipeline (PR 3).
