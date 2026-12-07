# Preparação da migração para o Microsoft 365 do Sesc

**Status:** proposta para revisão (ChatGPT + Pedro). Nada aqui foi executado no tenant.
**Base analisada:** `main` em `b541309` (após F1.1).
**Complementa:** o PR #44 (`docs/arquitetura/decisao-armazenamento-microsoft365.md`), que traz a proposta de modelo de dados no SharePoint. Estes documentos não alteram aquele arquivo.

| # | Entrega pedida | Documento |
|---|---|---|
| 1 | Diagnóstico técnico atualizado | [diagnostico.md](diagnostico.md) |
| 2 | Diagrama da arquitetura proposta | [arquitetura.md](arquitetura.md) |
| 3 | Plano de implementação em PRs pequenos | [plano-de-prs.md](plano-de-prs.md) |
| 4 | Interfaces e testes iniciais | PR separado `M365-P1` (branch `claude/project-thread-ujenhv-repositorios`) |
| 5 | Variáveis de ambiente e permissões | [variaveis-e-permissoes.md](variaveis-e-permissoes.md) e [`.env.example`](../../../.env.example) |
| 6 | Pendências que dependem da TI do Sesc | [pendencias-ti-sesc.md](pendencias-ti-sesc.md) |
| — | Contratos dos fluxos Power Automate | [contratos-power-automate.md](contratos-power-automate.md) |
| — | Decisão técnica | [ADR-001](../../decisoes/ADR-001-microsoft-365-substitui-postgresql.md) |

## Limites respeitados

- Sem merge, sem deploy, sem acesso ao tenant, sem criação de listas, bibliotecas, apps ou fluxos.
- Firebase não foi apagado nem desligado; nenhum dado real foi lido ou migrado.
- Nenhuma autenticação fictícia: o código novo só valida variáveis e diz explicitamente "conexão ainda não verificada".
- O bloqueio atual de acesso institucional (`AADSTS50105`) não foi contornado. Ele é tratado como pendência da TI.
