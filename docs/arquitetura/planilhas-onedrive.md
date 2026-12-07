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
- **Leitura limitada a 5.000 linhas por tabela:** é o máximo de paginação que a licença aceitou no fluxo (100.000 foi recusado ao salvar). Passando disso, as mensagens precisam ir para arquivos mensais.

## Resultado do primeiro teste real (07/12/2026, dados fictícios)

O fluxo "CRM - Armazenamento" foi montado à mão no editor do Power Automate da conta Sesc do Pedro. A importação do pacote .zip travou e não criou nada, então o pacote serve só como referência.

- Ação inválida responde 400; falha em qualquer ação responde 500 sem detalhes. Confirmado.
- `list`, `add`, `update` (chave `rowKey`), `upload` (em `/CRM/Anexos`) e `download` funcionaram. O conteúdo baixado bateu byte a byte com o enviado, em texto e em binário.
- O apóstrofo funciona como no Excel: `'=teste` foi gravado como texto e voltou como `=teste`; `'5585...` voltou como texto sem o apóstrofo. Assim `fromCell` não precisa remover nada.
- As colunas das quatro tabelas precisam estar no formato **Texto**. Antes disso, `"2"` virou número e `"false"` virou o booleano FALSO. Já estão em Texto na planilha real.
- No "Obter conteúdo do arquivo", "Inferir tipo de conteúdo" fica em **Não**. Com "Sim", arquivo de texto volta como texto puro e a resposta quebra.
- Toda tabela do Excel tem ao menos uma linha; a linha vazia volta na listagem com `organizationId` vazio e é descartada pelo filtro de organização.
- Ficaram três arquivos de teste `teste-claude--*` em `/CRM/Anexos`; podem ser apagados.

## Ligação ao servidor (modo espelho)

Com `CRM_STORAGE_BACKEND=planilhas`, o servidor continua gravando nos arquivos locais (`data/`) como hoje e, além disso, copia para a planilha e para a pasta `/CRM/Anexos`:

- contatos (tabela Contatos), conversas com atribuição e status (Conversas), mensagens (Mensagens) e anexos recebidos ou enviados (arquivo na pasta + linha em Anexos);
- a cópia roda em segundo plano a cada 15 segundos (ajustável), no máximo 50 gravações por ciclo; o atendimento nunca espera o Power Automate;
- um item só conta como copiado depois que o fluxo confirmou; se o fluxo falhar, ele fica pendente e o servidor tenta de novo com espera crescente (até 10 minutos);
- o que já foi copiado fica registrado em `data/planilhas-espelho.json`, então reiniciar o servidor não duplica linhas nem perde pendências;
- se alguém editar uma linha à mão, a próxima alteração vinda do servidor grava por cima (a fonte, nesta etapa, é o servidor);
- o administrador vê o andamento em `GET /api/storage/status` (pendências, último sucesso, último erro, sem URL nem dados pessoais).

O que ainda não faz (próximas etapas): ler da planilha ao iniciar (hoje as conversas em memória somem ao reiniciar, como antes), servir anexos a partir do OneDrive, e copiar usuários e campanhas, que continuam no Firestore. A data de criação das mensagens na planilha é a hora em que o espelho as viu, porque o CRM hoje guarda só a hora local da mensagem.

## Variáveis

| Variável | Uso | Segredo? |
|---|---|---|
| `CRM_STORAGE_BACKEND` | `legacy` (padrão, só arquivos locais) ou `planilhas` (arquivos locais + cópia para as planilhas) | Não |
| `CRM_POWER_AUTOMATE_URL` | URL do gatilho HTTP do fluxo; obrigatória com `planilhas`, precisa ser https | **Sim** |
| `CRM_ORGANIZATION_ID` | Identificador da organização gravado em cada linha, ex.: `senac-ce`; obrigatório com `planilhas` | Não |
| `CRM_PLANILHAS_INTERVALO_SEGUNDOS` | Intervalo entre ciclos de cópia (5 a 3600, padrão 15) | Não |

Com `planilhas` e alguma variável faltando, o servidor não sobe e diz qual falta. Ele não segue em frente fingindo que copia.
