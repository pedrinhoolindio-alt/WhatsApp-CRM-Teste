# ADR-001: Microsoft 365 institucional substitui a decisão preliminar por PostgreSQL

- **Data:** 07/12/2026
- **Status:** proposto (aguarda aprovação do Pedro no PR)
- **Pedido por:** Pedro, na tarefa "Migração Microsoft 365"
- **Substitui:** decisão preliminar "PostgreSQL" registrada na revisão do PR #42 (relatório da Fase 0, seção 5) e as tarefas F1.5/F1.6.

## Contexto

Na Fase 0 a recomendação foi PostgreSQL como banco principal. O responsável redirecionou a arquitetura para o ecossistema Microsoft 365 que o Sesc já usa: Entra ID, Microsoft Graph, SharePoint, Outlook e Power Automate. O PR #44 descreve o modelo de dados proposto no SharePoint. O acesso institucional está hoje bloqueado por `AADSTS50105`.

## Decisão

1. Firebase/Firestore sai da arquitetura-alvo. Ele **continua em uso** até a migração ser aceita; nada é apagado antes disso.
2. Identidade: Microsoft Entra ID (SSO) com papéis por app roles/grupos. Sem senha local no estado final.
3. Arquivos e anexos: biblioteca SharePoint, acessada só pelo backend via Graph.
4. Dados operacionais: SharePoint Lists **somente se aprovadas na prova de capacidade** (P7): concorrência por ETag, volume, throttling e latência com dados sintéticos.
5. Automações assíncronas e e-mail: Power Automate com conexão Outlook institucional. Nunca como API síncrona da interface.
6. Todo acesso a dados passa pelas interfaces de `src/persistence`. Trocar de armazenamento é trocar de adaptador, não reescrever regra de negócio.

## Alternativas consideradas

| Alternativa | Por que não agora |
|---|---|
| PostgreSQL (decisão anterior) | Exige infraestrutura e operação fora do ecossistema institucional que o responsável escolheu. Continua tecnicamente superior para transações; fica como referência caso o Sesc aprove hospedagem própria. |
| Excel Online como base | Sem controle de concorrência adequado para vários atendentes. Fica só para importação, exportação e relatórios. |
| Dataverse / Azure SQL | São o **plano B** se a prova de capacidade reprovar SharePoint Lists. Dependem de licenciamento e aprovação da TI (pendência T19). |

## Consequências

- Positivas: SSO institucional, governança e retenção do próprio Sesc, sem novo fornecedor.
- Negativas: SharePoint Lists não têm transação entre itens; o motor de campanhas precisa ser redesenhado com claim por item e lease (risco M1). Throttling do Graph exige retry e paginação. O trabalho com o tenant fica parado até a TI resolver `AADSTS50105`.
- Neutras: as interfaces de repositório (PR M365-P1) valem para qualquer uma das alternativas.

## Critério para rever esta decisão

Reprovação da prova de capacidade (P7), ou negativa da TI para `Sites.Selected`/app registration.
