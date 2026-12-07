# Fluxo "CRM - Armazenamento" (Power Automate)

Este fluxo deixa o CRM gravar e ler os dados na planilha **crm-dados.xlsx** e os anexos (imagens, áudios, documentos) na pasta **CRM/Anexos** do seu OneDrive. Ele roda na sua conta, com as suas conexões. Não precisa de registro de app nem da TI.

Arquivos desta pasta:

| Arquivo | Para quê |
|---|---|
| `crm-dados.xlsx` | Modelo da planilha, com as tabelas Contatos, Conversas, Mensagens e Anexos |
| `CRM-Armazenamento.zip` | Pacote para importar o fluxo |
| `pacote/` | O mesmo conteúdo do .zip, legível, para revisão |
| `gerar.py` | Gera de novo o .xlsx e o .zip (`python3 power-automate/gerar.py`) |

> **Situação em 07/12/2026:** o fluxo já existe na conta Sesc do Pedro, montado à mão, e foi testado com dados fictícios (ver `docs/arquitetura/planilhas-onedrive.md`). A importação do .zip travou no ambiente do Sesc. Use o passo a passo abaixo só para recriar o fluxo, e prefira montar à mão pela tabela "O que o fluxo faz". Ao montar à mão: paginação de "Listar linhas" com limite 5000, "Inferir tipo de conteúdo" = Não em "Obter conteúdo do arquivo", e colunas da planilha no formato Texto.

## Passo a passo (cerca de 10 minutos)

1. **Planilha e pasta.** No OneDrive da sua conta, crie a pasta `CRM`, coloque nela o `crm-dados.xlsx` e crie dentro dela a pasta `Anexos`. Não renomeie as tabelas nem as colunas da planilha.
2. **Importar.** Em make.powerautomate.com, vá em **Meus fluxos > Importar > Importar pacote (Herdado)** e envie o `CRM-Armazenamento.zip`.
3. **Conexões.** Na tela de importação, em cada recurso marcado com ícone vermelho, clique em **Selecionar durante a importação** e escolha (ou crie) sua conexão de **Excel Online (Business)** e de **OneDrive for Business**. Clique em **Importar**.
4. **Apontar a planilha.** Abra o fluxo importado e clique em **Editar**. Nas três ações do Excel (**Listar linhas**, **Incluir linha**, **Atualizar linha**), troque os campos "Local / Biblioteca de documentos / Arquivo" para **OneDrive for Business > OneDrive > /CRM/crm-dados.xlsx**. Deixe o campo **Tabela** como está, porque ele já vem do CRM.
5. **Salvar e copiar a URL.** Salve o fluxo. Abra o gatilho **"Quando uma solicitação HTTP for recebida"** e copie a **URL HTTP POST**.
6. **Entregar a URL ao CRM.** Coloque a URL **somente** na variável de ambiente `CRM_POWER_AUTOMATE_URL` do servidor. Não cole em chat, documento, planilha ou repositório: quem tem essa URL consegue ler e gravar na sua planilha.

Se a importação recusar o pacote, me mande o print do erro e eu ajusto. Se preferir, também dá para montar o fluxo à mão pela descrição abaixo.

## O que o fluxo faz

O gatilho HTTP recebe um JSON com `action`, e um **Switch** escolhe o caminho:

| `action` | Ação | Resposta |
|---|---|---|
| `list` | Excel: Listar linhas presentes em uma tabela (`table`), com paginação | `{ "rows": [...] }` |
| `add` | Excel: Adicionar uma linha em uma tabela (`table`, `row`) | `{ "ok": true }` |
| `update` | Excel: Atualizar uma linha, coluna-chave `rowKey` = `key` | `{ "ok": true }` |
| `upload` | OneDrive: Criar arquivo em `/CRM/Anexos` com `name` e `contentBase64` | `{ "id": "..." }` |
| `download` | OneDrive: Obter conteúdo do arquivo `itemId` | `{ "contentBase64": "..." }` |
| `find` | OneDrive: Obter metadados do arquivo usando o caminho `/CRM/Anexos/` + `name` | `{ "id": "...", "size": 123 }`, ou 404 `{ "error": "nao_encontrado" }` se não existir |
| outra | Resposta 400 | `{ "error": "acao_invalida" }` |

Se qualquer etapa falhar, o fluxo responde 500 e o CRM mostra erro. Ele nunca finge que gravou.

### Acrescentar o caso `find` a um fluxo que já existe

> **07/12/2026:** já acrescentado ao fluxo do Pedro e testado com arquivo fictício: arquivo existente → 200 com `id` e `size`; inexistente → 404 `nao_encontrado`. No mesmo teste, `upload` com nome repetido substituiu o conteúdo e manteve o id.

O caso `find` evita arquivo duplicado na pasta quando o servidor cai no meio de um envio. Sem ele, o CRM continua copiando contatos, conversas e mensagens, mas deixa os anexos pendentes com um aviso no status.

1. Abra o fluxo **CRM - Armazenamento** e clique em **Editar**.
2. No **Switch**, clique em **Adicionar um caso**. Em **Igual a**, escreva `find`.
3. Dentro do caso, adicione **OneDrive for Business > Obter metadados do arquivo usando o caminho**. Em **Caminho do Arquivo**, use a expressão `concat('/CRM/Anexos/', triggerBody()?['name'])`.
4. Adicione **Resposta**: código `200`, cabeçalho `Content-Type: application/json`, corpo pela expressão `addProperty(addProperty(json('{}'), 'id', body('Obter_metadados_do_arquivo_usando_o_caminho')?['Id']), 'size', body('Obter_metadados_do_arquivo_usando_o_caminho')?['Size'])`. Ajuste o nome dentro de `body('...')` ao nome que a ação recebeu no seu fluxo.
5. Adicione outra **Resposta**: código `404`, corpo `{"error":"nao_encontrado"}`. Em **Configurações > Executar após**, marque só **falhou** para a ação de metadados.
6. Salve. A URL do gatilho não muda.

## Requisitos e limites

- O gatilho HTTP é **Premium**: a sua licença do Power Automate precisa permitir conectores Premium.
- A chamada aceita até 100 MB. O CRM já limita anexos a 50 MB, que viram cerca de 67 MB em base64.
- O conector do Excel tem limite de chamadas por minuto. O CRM espera e tenta de novo quando recebe 429.
- Só um servidor do CRM pode gravar na planilha por vez.
- **Não edite a planilha à mão** enquanto o CRM estiver em uso. Para consultar, use filtros ou faça uma cópia.
