# ADR-001: dados em planilhas Excel e anexos em pasta do OneDrive, via Power Automate

- **Data:** 07/12/2026
- **Status:** proposto (aguarda aprovação do Pedro no PR)
- **Decidido por:** Pedro, no thread do projeto
- **Substitui:** a decisão preliminar "PostgreSQL" (revisão do PR #42, tarefas F1.5/F1.6) e a primeira versão deste ADR (SharePoint Lists + Graph + Entra ID).

## Contexto

Pedro pediu a migração para o Microsoft 365 do Sesc. A primeira proposta (Entra ID, Graph, SharePoint Lists) depende de um administrador do tenant: registro de app, consentimento do Graph e a correção do `AADSTS50105`. Pedro decidiu **não envolver a TI** e quer os dados em planilhas e as imagens numa pasta, como nos apps que ele já faz com Power Automate.

## Decisão

1. Dados operacionais (contatos, conversas, mensagens, metadados de anexos) em tabelas da planilha `/CRM/crm-dados.xlsx` no OneDrive da conta do Pedro.
2. Imagens e anexos na pasta `/CRM/Anexos` do mesmo OneDrive.
3. Acesso pelo fluxo "CRM - Armazenamento" do Power Automate, na conta do Pedro, chamado pelo backend por gatilho HTTP. Sem registro de app no Entra ID; nada contorna a política do tenant.
4. A URL do gatilho é segredo e fica só no backend (`CRM_POWER_AUTOMATE_URL`).
5. Todo acesso passa pelas interfaces de `src/persistence` (#46). Usuários, sessões e campanhas continuam no armazenamento atual até PRs próprios.
6. Firebase continua em uso até o novo armazenamento ser testado e aceito; nada é apagado antes.

Implementação: PR #47 (`src/storage/onedrive`, `power-automate/`, `docs/arquitetura/planilhas-onedrive.md`).

## Alternativas consideradas

| Alternativa | Por que não |
|---|---|
| SharePoint Lists + Graph + Entra ID (versão anterior deste ADR) | Exige administrador do tenant; Pedro não vai envolver a TI. |
| Excel pelo Graph direto | Também exige app autorizado no tenant. |
| PostgreSQL | Pedro escolheu planilhas, que ele consegue ver e manter. Continua possível atrás das mesmas interfaces se o volume crescer. |
| Google Sheets/Drive | Pedro escolheu o OneDrive da conta Sesc. |

## Consequências

- Positivas: sem TI, sem infraestrutura nova, dados visíveis para o Pedro em Excel.
- Negativas: planilha não tem transação nem trava por linha (uma instância do backend grava, com controle de versão); leitura traz a tabela inteira (adequado ao piloto); cada chamada leva segundos (cópia em memória + gravação em segundo plano); gatilho HTTP é Premium; os dados ficam na conta pessoal institucional do Pedro e dependem dela (continuidade e LGPD são responsabilidade do Pedro como dono do projeto).

## Critério para rever

Volume ou concorrência além do que a planilha aguenta no teste do piloto, ou perda de acesso à licença Premium.
