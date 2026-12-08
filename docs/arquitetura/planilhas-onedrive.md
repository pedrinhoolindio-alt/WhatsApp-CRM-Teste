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
- o administrador vê o andamento em `GET /api/storage/status` (pendências, último sucesso, último erro, situação do registro local e avisos, sem URL nem dados pessoais). Sem sessão a resposta é 401, e para quem não é administrador é 403.

### Quedas e recuperação

Cada gravação é idempotente pelo id, então repetir depois de uma queda não duplica:

| Situação | O que acontece |
|---|---|
| Queda depois de enviar o arquivo e antes da linha Anexos | O nome do arquivo na pasta é fixo para o id (`<organização>--<id>-<nome>`). Antes de enviar, o servidor procura esse nome (ação `find` do fluxo). Se o arquivo já está lá com o mesmo tamanho, ele é reaproveitado e só a linha é gravada. |
| Queda depois da linha Anexos e antes do registro local | Na próxima tentativa a linha já existe, e nada é enviado de novo. |
| Conexão cai durante "incluir linha" ou "enviar arquivo" | O servidor não repete na hora, porque a gravação pode ter acontecido. No ciclo seguinte ele confere antes (linha existente, arquivo com o mesmo nome). Só repete na hora quando o fluxo respondeu 429 (recusado antes de executar). |
| Falha no meio do lote, depois reinício | O que foi confirmado está no registro local. O restante continua pendente e é copiado uma única vez. |
| Registro local apagado | O espelho não presume que a planilha está vazia. No primeiro ciclo ele relê a planilha e adota o que já está lá (versões de contatos e conversas, mensagens e anexos já gravados). Só depois grava o que falta. O status mostra `checkpoint: "novo"` e `reconciledAt`. |
| Registro local corrompido | O arquivo ruim é guardado ao lado (`planilhas-espelho.json.corrompido-<data>`) para análise e não é apagado. Depois o espelho reconcilia como acima. O status mostra `checkpoint: "corrompido"`. |
| Anexo com o mesmo id e conteúdo diferente, ou arquivo com o mesmo nome e tamanho diferente | Nada é sobrescrito. O anexo fica retido e aparece em `attention` no status para alguém conferir. Os outros dados continuam sendo copiados. |
| Envio com nome que já existe na pasta | Teste real (07/12/2026): o OneDrive **substitui** o conteúdo e mantém o mesmo id; não cria "nome (1)". Por isso o servidor confere antes com `find` e só reaproveita o arquivo se o tamanho bater; se não bater, retém o anexo em vez de sobrescrever. |
| Fluxo sem a ação `find` | Os anexos ficam pendentes com aviso em `attention`, e o restante é copiado. Para liberar, acrescente o caso `find` ao fluxo (ver `power-automate/README.md`). O fluxo do Pedro já tem esse caso desde 07/12/2026. |

**Limitação conhecida (revisão de 07/12/2026):** ao reaproveitar um arquivo achado por `find`, o servidor compara só o **tamanho**, porque o fluxo não devolve o SHA-256 do OneDrive. Um arquivo com o mesmo nome e outro conteúdo do mesmo tamanho não seria detectado nesse momento. O risco é baixo porque o nome inclui o id do anexo (UUID gerado pelo CRM). A linha Anexos guarda o SHA-256 do conteúdo local, e `read()` recusa um arquivo cujo hash não bate. Regras de operação: ids de anexo são imutáveis, ninguém grava à mão na pasta `/CRM/Anexos`, e todo anexo retido em `attention` é conferido e registrado.

`pending` no status é calculado pelo registro local, não por uma contagem lida da planilha. A conferência com a planilha acontece quando o registro local não é confiável (ausente ou corrompido).

### Uma única instância gravando

O Excel não tem transação nem trava por linha. Só um processo do CRM pode copiar:

- **no mesmo servidor:** o espelho cria a trava `data/planilhas-espelho.lock` com o número do processo. Um segundo processo com a mesma pasta de dados não começa a copiar e mostra o motivo no status. Uma trava deixada por um processo que já morreu é assumida;
- **em mais de um servidor ou contêiner:** a trava local não alcança. No deploy, configure **uma única réplica** com `CRM_STORAGE_BACKEND=planilhas`, e as demais, se existirem, com `legacy`. Uma trava compartilhada na própria planilha fica como proposta para uma etapa futura.

### O que o espelho não é

- **Não é backup de conversas.** As conversas continuam só em memória no servidor, como antes. Se o servidor reiniciar antes de um ciclo de cópia, o que estava só em memória se perde. Só dá para chamar de backup depois que houver gravação local durável das conversas.
- **A coluna `createdAt` de Mensagens não é o horário original da mensagem.** É a hora em que o espelho viu a mensagem pela primeira vez, porque o CRM hoje guarda só a hora local, sem data. Não use essa coluna como horário histórico.
- **Consentimento** é copiado como não concedido (`consentGranted = false`) até existir registro real de consentimento.

### Leitura na partida (PR P-B)

Com `CRM_STORAGE_BACKEND=planilhas`, ao iniciar o servidor lê as tabelas **Conversas** e **Mensagens** uma vez (duas chamadas `list` ao fluxo) e remonta a lista de conversas em memória. O espelho só começa a copiar depois dessa leitura, com ou sem sucesso, para enxergar as conversas devolvidas e não regravá-las.

- **Só lê.** A leitura não grava nada na planilha.
- **O que está em memória vence.** Se o WhatsApp conectar e chegar mensagem antes de a leitura terminar, a conversa fica como está em memória e só ganha, antes das mensagens novas, as antigas que faltavam (comparação pelo id da mensagem).
- **Atribuição e status** vêm da planilha só quando o arquivo local `conversation-assignments.json` não tem nada para aquela conversa (por exemplo, pasta `data/` perdida).
- **Anexos:** a mensagem volta com o anexo se o arquivo ainda estiver no índice local; servir o arquivo a partir do OneDrive é etapa futura.
- **Horário exibido** sai de `createdAt` / `lastActivityAt`, que é a hora em que o espelho viu a mensagem (ver acima), não a hora original no WhatsApp.
- **Falha ou demora do fluxo** não impede o CRM de funcionar: cada tentativa tem prazo de 60 s; são 3 tentativas (esperas de 5 s e 15 s) e depois o CRM segue só com as conversas novas. O motivo aparece em `GET /api/storage/status` → `restore` (só administrador, sem URL do fluxo).
- **Limite de 5.000 linhas:** quando Conversas ou Mensagens da organização passam de 4.500 linhas, o status avisa em `restore.attention`. Acima de 5.000 parte do histórico não volta (achado S11).

O que ainda não faz (próximas etapas): servir anexos a partir do OneDrive, e campanhas (motor removido na Issue #51; o acesso é exclusivo do proprietário, por variáveis de ambiente).

## Variáveis

| Variável | Uso | Segredo? |
|---|---|---|
| `CRM_STORAGE_BACKEND` | `legacy` (padrão, só arquivos locais) ou `planilhas` (arquivos locais + cópia para as planilhas) | Não |
| `CRM_POWER_AUTOMATE_URL` | URL do gatilho HTTP do fluxo; obrigatória com `planilhas`, precisa ser https | **Sim** |
| `CRM_ORGANIZATION_ID` | Identificador da organização gravado em cada linha, ex.: `senac-ce`; obrigatório com `planilhas` | Não |
| `CRM_PLANILHAS_INTERVALO_SEGUNDOS` | Intervalo entre ciclos de cópia (5 a 3600, padrão 15) | Não |

Com `planilhas` e alguma variável faltando, o servidor não sobe e diz qual falta. Ele não segue em frente fingindo que copia.
