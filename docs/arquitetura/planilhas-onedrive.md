# Armazenamento em planilhas Excel e pasta no OneDrive (via Power Automate)

**Decisão do Pedro (07/12/2026):** os dados do CRM ficam em planilhas Excel e as imagens e anexos numa pasta, no OneDrive da conta Sesc dele, **sem envolver a TI**. Os outros apps do Pedro já fazem isso com Power Automate, então o CRM usa o mesmo caminho: um fluxo na conta dele, chamado pelo backend por um gatilho HTTP. Não há registro de app no Entra ID e nada contorna o `AADSTS50105`.

## Como funciona

```mermaid
flowchart LR
  SPA["Navegador (CRM)"] --> API["Backend do CRM"]
  API --> REPO["Interfaces de repositório"]
  REPO --> ADP["Adaptador de planilhas<br/>src/storage/onedrive"]
  ADP -- "POST JSON<br/>URL assinada (segredo)" --> FLOW["Fluxo 'CRM - Armazenamento'<br/>(conta do Pedro)"]
  FLOW --> XLSX["OneDrive: /CRM/crm-dados.xlsx<br/>tabelas Contatos, Conversas, Mensagens, Anexos"]
  FLOW --> PASTA["OneDrive: /CRM/Anexos"]
```

- `src/storage/onedrive/excel-table.ts`: tabela genérica e proteção das células.
- `src/storage/onedrive/power-automate.ts`: cliente do fluxo, com retry em 429/5xx e erros sem URL nem corpo.
- `src/storage/onedrive/repositories.ts`: contatos, conversas, mensagens e anexos sobre as tabelas.
- `power-automate/`: modelo da planilha, pacote do fluxo e passo a passo.

Usuários, sessões e campanhas continuam no armazenamento atual nesta etapa. Mover cada um deles é um PR próprio.

## Regras de segurança

| Regra | Como está |
|---|---|
| Segredo só no backend | A URL do gatilho (tem `sig=`) fica só em `CRM_POWER_AUTOMATE_URL`. Nunca no frontend, em log ou em erro (há teste). |
| Injeção de fórmula | Texto que começa com `=`, `+`, `-`, `@` ou apóstrofo, e texto só com dígitos, recebe apóstrofo antes de ir para a célula (há teste). |
| Isolamento entre organizações | Toda linha tem `organizationId` e `rowKey = organizationId\|id`; a leitura filtra pela organização do contexto. Arquivo recebe prefixo da organização no nome. |
| Concorrência | Coluna `version`: gravação com versão antiga é recusada. Excel não tem trava por linha, então as gravações passam por fila única no processo. **Só uma instância do backend pode gravar.** |
| Integridade dos anexos | Hash sha256 gravado na tabela e conferido na leitura. |
| Nada simulado | Fluxo fora do ar ou URL errada resultam em erro; o CRM não finge que salvou. |

## Limites honestos

- **Volume:** cada leitura traz a tabela inteira pelo fluxo. Isso serve para o piloto, com centenas ou poucos milhares de linhas. Com muito volume, as mensagens precisam ir para arquivos mensais (próximo passo, se for preciso).
- **Velocidade:** cada chamada ao fluxo leva de 1 a 3 segundos. O backend vai manter uma cópia em memória e gravar em segundo plano (PR de ligação ao servidor).
- **Licença:** o gatilho HTTP é Premium.
- **Edição manual:** editar a planilha à mão enquanto o CRM grava pode causar conflito.
- **A confirmar no primeiro teste real:** se o conector do Excel respeita o apóstrofo como no Excel (proteção de fórmula) e se a importação do pacote funciona no seu ambiente.

## Variáveis

| Variável | Uso | Segredo? |
|---|---|---|
| `CRM_STORAGE_BACKEND` | `legacy` (atual) ou `planilhas` (quando ligado ao servidor) | Não |
| `CRM_POWER_AUTOMATE_URL` | URL do gatilho HTTP do fluxo | **Sim** |
