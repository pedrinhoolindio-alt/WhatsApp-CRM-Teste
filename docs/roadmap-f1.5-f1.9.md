# Roadmap técnico — F1.5 a F1.9

**Status:** proposta de execução para revisão do Pedro e do ChatGPT.  
**Base:** `main` em `87bb37a8deec84bd13385870f8aef82a7558c36c` (PRs #59–#64 integrados).  
**Limite:** este documento ordena o trabalho. Não altera o comportamento, não migra dados e não autoriza deploy.

## 1. Estado de partida

A F1.4 concluiu a extração gradual de módulos do servidor. O ciclo de conexão do WhatsApp permanece coordenado em `server.ts`; os módulos extraídos recebem dependências por injeção. A redução de linhas não é, isoladamente, motivo para publicar.

A documentação e o código da `main` indicam:
- Autenticação exclusiva do proprietário; senha em hash e TOTP obrigatório em produção.
- Backend Node persistente, disco durável para `data/` e `.baileys_auth/`, saída de rede e suporte a WebSocket.
- Contatos, atribuições e anexos têm armazenamento local; conversas e mensagens contam com mecanismo de restauração do espelho quando configurado.
- OneDrive/Excel via Power Automate funciona como espelho assíncrono configurável, não como banco transacional.
- O espelho tem limites conhecidos: leitura integral, teto de 5.000 linhas e apenas uma instância gravadora.
- A sessão Baileys é segredo operacional e não pode ser compartilhada entre instâncias.

**Princípio:** regras de negócio usam interfaces de persistência; não conhecem Excel, Power Automate, OneDrive ou detalhes do filesystem.

## 2. Visão geral

| Etapa | Objetivo | Resultado esperado |
|---|---|---|
| **F1.5** | Fechar arquitetura e fontes da verdade | ADR único e matriz de dados sem decisões contraditórias |
| **F1.6** | Persistência, integridade e recuperação | Reinício/restauração sem perda silenciosa de dados confirmados |
| **F1.7** | Confiabilidade do WhatsApp | Reconexão previsível, idempotência e operação observável |
| **F1.8** | Fluxos do CRM e modelo de acesso | Atendimento consistente, estado compartilhado e autorização no servidor |
| **F1.9** | Homologação e preparação para produção | Release candidate com evidências, backup e rollback |

Cada etapa deve ser dividida em PRs pequenos, de responsabilidade única. A tabela é um roteiro proposto, não uma autorização para implementar tudo de uma vez.

## 3. Escopo e critérios de aceite

### F1.5 — Arquitetura e fontes da verdade

**Atividades**
1. Consolidar o ADR vigente: arquivos locais como fonte primária para contatos, atribuições e anexos; conversas/mensagens em memória; OneDrive/Excel como espelho assíncrono e mecanismo complementar de recuperação.
2. Criar matriz por domínio para identidade, sessões, TOTP, contatos, conversas, mensagens, atribuições/status, anexos, sessão WhatsApp e checkpoint/trava do espelho.
3. Diferenciar persistência local, estado em memória, restauração do espelho e backup independente.
4. Registrar limites comprovados no código/documentação vigente: ativação opt-in, leitura integral, teto de 5.000 linhas por tabela (aviso em 4.500), latência do fluxo, dependência de licença/conta e uma instância gravadora.
5. Reconciliar e classificar documentos/PRs antigos, sem reintroduzir arquiteturas que não estão na `main`.

**Aceite:** ADR canônico e matriz referenciados no README; README sem afirmações contraditórias; nenhuma decisão de Firebase, PostgreSQL, Graph ou SharePoint Lists reintroduzida sem nova decisão explícita. Etapa documental, sem migração nem dados reais.

**Entrega F1.5:** [ADR-001](decisoes/ADR-001-fontes-da-verdade.md) e [matriz de persistência](arquitetura/fontes-da-verdade.md). PRs #44 e #45 classificados em seção própria abaixo; permanecem abertos até decisão explícita de encerramento.

### F1.6 — Persistência, integridade e recuperação

**Execução em andamento:** primeira fatia implementada no PR de fail-closed dos arquivos locais. Ela protege os stores JSON de contatos, atribuições e índice de anexos contra corrupção/registro inválido e reforça a gravação atômica. Isso não conclui a F1.6.

**Segunda fatia (reinício e falha parcial):** testes com o servidor real cobrem queda com `kill -9` logo após uma gravação confirmada, temporário deixado por queda no meio da gravação, arquivos corrompidos impedindo a partida sem alterar o original e falha de gravação simulada. Correção incluída: quando a gravação de contatos ou atendimentos falha, a memória volta ao estado do disco (antes a alteração não gravada continuava visível), a resposta é um erro genérico sem caminho de arquivo e a falha na sincronização de contatos do WhatsApp não interrompe os eventos do Baileys. Conversas e mensagens continuam só em memória (próxima fatia).

**Terceira fatia (conversas e mensagens):** cada mensagem passa a guardar o horário real (`at`, do WhatsApp). O espelho grava esse horário na planilha (antes gravava o momento da cópia), e a restauração devolve as mensagens ordenadas por ele, inclusive as que chegam enquanto a planilha está sendo lida, sem duplicar (a versão em memória vence). O horário do WhatsApp é normalizado (número ou Long do protobuf; zero é válido; só ausente ou inválido usa o momento da chegada). Mensagem sem horário válido (histórico antigo) não impede a ordenação das demais: fica logo depois da mensagem que a precedia (sem anterior, no início), de forma determinística.

**Atividades**
1. Auditar `src/persistence`, `src/storage` e adaptadores contra a matriz F1.5.
2. Definir quando uma gravação é considerada confirmada localmente, quando entra no espelho e como falhas são comunicadas.
3. Testar restauração de conversas/mensagens com mensagens novas chegando durante a restauração, duplicidade, ordenação e timestamps.
4. Testar ciclo de anexos: arquivo, índice, hash, autorização, arquivo ausente/corrompido e recuperação.
5. Validar concorrência, versionamento, idempotência, retry e retomada após falha parcial.
6. Criar procedimento testável de backup/restauração de `data/`, excluindo a sessão Baileys do backup comum.
7. A fatia inicial deve ser seguida por ensaios de reinício, falha de disco, integridade dos binários e recuperação do espelho; não declarar a etapa concluída apenas pela proteção dos JSON.

**Fatia de anexos (integridade):** cada anexo novo guarda no índice o SHA-256 do arquivo (não aparece na API). Antes de entregar um anexo o servidor abre o arquivo uma única vez (sem seguir link simbólico; o nome no índice não pode ter diretório), confere tamanho e hash pelo mesmo descritor e envia exatamente os bytes conferidos: ausente responde 404, trocado ou truncado responde 409 sem enviar bytes, e o registro continua no índice para que o arquivo correto possa voltar do backup. Na partida, uma auditoria em segundo plano lista anexos ausentes, corrompidos e arquivos sem índice (em `/api/storage/status`, campo `media`), calcula o hash dos anexos antigos e remove apenas restos de download (`.part`) que não estão em andamento (o recebimento registra cada download ativo) e pararam há mais de uma hora; nada mais é apagado. O espelho não envia ao OneDrive um arquivo local que não confere com o hash, para não substituir uma cópia boa. Custo: o anexo é lido para a memória antes do envio (limite de recebimento: `WHATSAPP_MAX_INCOMING_MEDIA_MB`, padrão 50 MB).

**Aceite:** testes de reinício e falha simulada; testes de contrato dos repositórios; contagens e hashes conferidos com dados sintéticos; falha de armazenamento nunca aparece como sucesso; limites e retenção documentados.

**Fora do escopo:** trocar Excel por outro banco ou migrar dados reais sem ADR e plano próprios.

### F1.7 — Confiabilidade do WhatsApp

**Atividades**
1. Manter o ciclo de conexão em `server.ts` enquanto for o ponto de composição mais seguro. Extração futura exige PR separado e testes de sequência.
2. Testar inicialização, QR, conexão, queda de rede, reconexão, restartRequired 515, logout, limpeza e encerramento.
3. Cobrir concorrência de inicialização e impedir dois processos/sockets usando a mesma sessão.
4. Testar idempotência de mensagens/status, deduplicação, retries LID/PN e falhas de mídia.
5. Revisar limites, diretórios temporários, permissões, limpeza e retenção de anexos.
6. Padronizar logs sem conteúdo de mensagem, tokens, chaves, números completos ou JIDs. Diagnóstico detalhado só para administrador.
7. Distinguir health do processo, armazenamento e conexão WhatsApp, sem vazar diagnóstico no endpoint público.

**Aceite:** testes de reconexão, concorrência, logout, cleanup, deduplicação e mídia; nenhuma duplicação no reprocessamento; disputa por sessão gera falha clara; logs seguros.

**Primeira fatia (testes do ciclo de conexão):** o servidor real roda com um dublê do Baileys (`tests/helpers/fake-baileys`, carregado só nos testes por `NODE_OPTIONS=--import`), controlado pelo teste sem rede nem conta. Ficam registrados: partida sem sessão não conecta; partida com sessão pareada reconecta sozinha; pedidos simultâneos criam um único socket; QR, conexão aberta, 515 com recriação única do socket e credenciais gravadas antes; logout pelo WhatsApp e pelo CRM apagando a sessão; diagnóstico sem número nem chave. **Achado:** uma queda de conexão (408/428 e outros códigos que não são 515 nem 401) deixa o CRM desconectado sem nova tentativa automática; ele só volta com "Conectar" ou reiniciando o processo. A correção (reconexão com espera crescente e limite) vai em PR próprio.

**Segunda fatia (reconexão automática):** quedas recuperáveis de uma sessão já pareada agendam nova tentativa com espera crescente (2 s, 5 s, 15 s, 30 s e 60 s; a última se repete; configurável em `WHATSAPP_RECONNECT_DELAYS_MS`) até 10 tentativas, e a contagem zera quando a conexão abre. Não há nova tentativa após logout (401), sessão substituída por outra instância (440), conta proibida (403), incompatibilidade de multidispositivo (411), sessão ainda não pareada (tela de QR) ou "Desconectar" pelo CRM, que também cancela uma tentativa agendada. "Conectar" pelo CRM cancela a espera e tenta na hora. O status de administrador (`/api/whatsapp/status`) mostra `reconnect`: a tentativa e o horário da próxima, ou o motivo de não tentar. Regra em `src/whatsapp/reconnect.ts`.

**Fatia de concorrência de sessão:** só um processo do CRM usa a sessão do WhatsApp por vez. Antes de ler as credenciais, o servidor adquire uma trava ao lado da pasta da sessão (`<WHATSAPP_AUTH_DIR>.lock`, fora dela, para não sumir no logout), renovada a cada 30 s. A trava é um diretório com registros numerados por geração: adquirir (inclusive tomar uma trava abandonada) é publicar a geração seguinte com criação atômica e exclusiva (`link`), então entre concorrentes só um vence e ninguém apaga o registro de outro dono. Cada aquisição tem um token: renovar e liberar só valem para a aquisição que ainda é a dona (pid reutilizado não basta). Um segundo processo recebe 409 ao conectar, com diagnóstico `session_locked` no status de administrador (sem pid nem nome do computador), e nunca cria socket. A trava é considerada abandonada quando o dono está no mesmo computador e o processo já terminou (inclusive processo zumbi, comum em contêiner sem init) ou, de qualquer origem, quando não é renovada há mais de 2 minutos (contêiner recriado com o mesmo disco). "Desconectar" e o fim do processo liberam a trava. Se a renovação mostrar que a trava passou para outra instância (por exemplo, processo suspenso além do prazo), a instância antiga fecha o socket sem logout, invalida inicializações e eventos antigos, não reconecta sozinha (`reconnect.stopped = 'lock_lost'`, diagnóstico `session_lock_lost`) e só volta com "Conectar", adquirindo a trava de novo. Regra em `src/whatsapp/session-lock.ts`.

**Fatia de idempotência:** um envio repetido (duplo clique, nova tentativa depois de a resposta se perder, inclusive depois de recarregar a página) não manda a mensagem duas vezes enquanto o servidor estiver no ar. O navegador envia o cabeçalho `Idempotency-Key`: uma chave por envio (conversa + texto, ou conversa + legenda + SHA-256 do arquivo), guardada na sessão da aba até o servidor confirmar (se o armazenamento da aba falhar, segue em memória), de modo que envios pendentes diferentes não se misturam (`src/crm/send-keys.ts`). O servidor guarda o resultado de cada envio bem-sucedido por 10 minutos, por usuário e por rota: a mesma chave devolve a mesma resposta sem reenviar; com o primeiro envio ainda em andamento, espera por ele (até 30 s; depois responde 409 e a chave continua reservada, porque um envio em andamento nunca é liberado, nem pela idade); com outro conteúdo, recusa (422). Falhas não ficam guardadas. Até 1.000 chaves; se todas forem de envios em andamento, a chave nova recebe 503 com `Retry-After`. **Limite (não é "exatamente uma vez"):** o registro fica só em memória. Se o processo cair depois de o WhatsApp aceitar a mensagem e antes de a rota responder, ou se o servidor reiniciar, a chave é esquecida e uma nova tentativa do usuário envia de novo; nessa janela não há como saber se o WhatsApp aceitou, e o servidor nunca repete um envio por conta própria. No envio de arquivo, uma queda nessa janela também pode deixar o arquivo e sua entrada no índice de mídia sem mensagem que os use (a auditoria da partida só conta arquivos sem entrada no índice); isso entra na fatia de limpeza de anexos. Registro durável do envio antes de chamar o WhatsApp, com reconciliação na partida, fica para uma fatia própria. O status de entrega (`deliveryStatus` na mensagem) só avança: recibos repetidos ou fora de ordem são ignorados e não voltam à tela; falha vale até a mensagem ser lida, e uma entrega posterior prevalece sobre a falha. Mensagens recebidas já eram deduplicadas pelo id do WhatsApp. Regras em `src/crm/idempotency.ts`, `src/crm/send-keys.ts` e `src/whatsapp/contact-sync.ts`.

**Fatia de logs seguros:** todo log do processo do servidor passa por um filtro instalado antes de qualquer outro módulo (`src/ops/safe-console.ts`, regra em `src/ops/safe-log.ts`). Vale para o `console` e também para escritas diretas em `process.stdout`/`process.stderr`. O filtro troca JIDs, números de telefone (8+ dígitos, seguidos ou com espaço, parênteses, ponto ou hífen, com ou sem código do país; ids numéricos longos também, por precaução), e-mails, valores de autorização/cookie/token/senha (inclusive entre aspas e com pontuação) e segredos longos por marcadores, também dentro de mensagens e stacks de erro de bibliotecas, e corta linhas acima de 4.000 caracteres. Datas, horas, ids (UUID), códigos de status e tamanhos continuam legíveis. O código já não registra conteúdo de mensagem nem nome do contato; o filtro é a segunda barreira. Diagnóstico detalhado continua só no status de administrador. Os scripts de operação (`owner:hash`, `owner:totp`, `data:*`) não passam pelo filtro, porque mostram de propósito o que o operador precisa copiar.

**Fatia de saúde separada:** `GET /api/health` continua público e só diz que o processo responde (`{ ok: true }`). `GET /api/health/ready`, também público, responde só `{ ready }`: 503 enquanto a partida lê o histórico das planilhas, 200 depois (WhatsApp desconectado não tira a prontidão, porque as telas e o histórico funcionam sem ele). `GET /api/health/details`, só para administrador, mostra o estado de cada parte (`ok`, `starting`, `degraded`, `down`, `off`) com um motivo curto: processo (tempo no ar, memória), armazenamento (arquivos locais, leitura das planilhas na partida, cópia para as planilhas, auditoria de anexos) e WhatsApp (conectado, conectando/QR, reconectando, parado e por quê). Sem número, JID, URL do fluxo nem mensagem de erro externa. Regra em `src/ops/health.ts`.

**Fatia de anexos (eco do envio, permissões e retenção):** **Achado:** o Baileys repete como evento (`messages.upsert` 'append', opção `emitOwnEvents`, ligada por padrão) cada mensagem que o próprio CRM envia, e o recebimento tratava o eco de um arquivo enviado como mídia nova: baixava do WhatsApp uma segunda cópia, gravava uma segunda entrada no índice e a mensagem ficava ligada a ela, deixando o arquivo do envio sem mensagem que o usasse (e o espelho enviava os dois ao OneDrive). Agora a rota de envio escolhe o id da mensagem antes de enviar (`messageId`, no formato do Baileys) e registra em memória o anexo já salvo (`src/crm/outgoing-media.ts`, expira em 10 min); o recebimento, ao ver o eco próprio com esse id e o anexo ainda no índice, liga a mensagem a ele sem baixar. Sem registro (outro aparelho da mesma conta, processo reiniciado) o comportamento antigo continua. A pasta de anexos passa a ser só do usuário do processo (pasta 0700, arquivos 0600, inclusive os `.part`). Antes de atender, o servidor cria a pasta se faltar e confere e restringe a permissão pelo descritor, sem seguir link simbólico; se a pasta for um link, um arquivo, não puder ser aberta ou a permissão não puder ser restringida (ou continuar aberta depois), o CRM não sobe e diz o motivo (`src/crm/media-integrity.ts`, `ensureMediaDirPrivate`). Na auditoria da partida, arquivos antigos são restringidos a 0600 sem seguir link (`permissionsFixed`; falhas de acesso ou E/S em `permissionErrors`, em `/api/storage/status`, campo `media`). Depois da leitura das planilhas e da auditoria, o status mostra em `media.unreferenced` quantas entradas do índice nenhuma mensagem usa (até 100 ids), ignorando as das últimas 24 h; a contagem só é feita com o histórico completo em memória (planilhas lidas com sucesso e longe do limite de linhas), senão aparece `known: false`. É um indicador, não prova: uma mensagem que não chegou à planilha antes de uma queda também deixa o anexo sem referência. **Nada é apagado:** remover anexos antigos ou sem mensagem depende da política de retenção (pergunta 4 da seção de decisões), que ainda não foi tomada; até lá o tamanho da pasta é limitado só pelo disco e pelo limite por arquivo (`WHATSAPP_MAX_INCOMING_MEDIA_MB`, padrão 50 MB; envio pelo CRM até 50 MB).

**Fatia de número e LID (uma conversa por contato):** **Achado:** o WhatsApp identifica o mesmo contato pelo número (PN, `@s.whatsapp.net`) e pelo LID (`@lid`), e o CRM abria uma conversa por endereço. Ao responder uma conversa que começou pelo número, o envio sai pelo LID quando o Baileys conhece o mapeamento; o eco do próprio envio chega com o LID e virava uma conversa nova, sem telefone, enquanto a original ficava sem a resposta. O mesmo acontecia quando o contato escrevia ora pelo LID (com o número junto, `remoteJidAlt`) ora pelo número, e ao "iniciar conversa" pelo número de quem já tinha conversa. Agora a conversa de um endereço é, em ordem: a conversa com esse id; o apelido aprendido (o envio do CRM registra o endereço usado; a mensagem que chega com os dois endereços registra o outro); a conversa do endereço alternativo; a única conversa com o mesmo telefone. Sem nenhum vínculo, o endereço abre conversa própria: contatos diferentes nunca são juntados por suposição (telefone repetido em duas conversas não junta nada). Os apelidos ficam em memória (até 5.000); depois de reiniciar valem o endereço alternativo e o telefone. Conversas já duplicadas antes desta mudança não são juntadas automaticamente. Regra em `src/whatsapp/conversation-identity.ts`.

**Fechamento da F1.7 (08/12/2026):** PRs #72 a #75 e #77 a #81, integrados com parecer técnico e CI verde. Critérios de aceite e onde estão as evidências:

| Critério | Situação | Evidência |
|---|---|---|
| Testes de reconexão, 515 e logout | Atendido | `tests/f17-conexao.test.mjs`, `tests/f17-reconexao-unit.test.mjs` (#72, #73) |
| Concorrência: disputa por sessão gera falha clara | Atendido | `tests/f17-trava-sessao.test.mjs` (#74): 409 e `session_locked`; perda da trava fecha sem logout |
| Cleanup e encerramento | Atendido | Desconectar, fim do processo e perda da trava liberam a sessão e cancelam tentativas (#73, #74) |
| Deduplicação, sem duplicação no reprocessamento | Atendido, com limite | `tests/f17-idempotencia.test.mjs` (#75), eco do envio em `tests/f17-anexos.test.mjs` (#79), número/LID em `tests/f17-lid-pn.test.mjs` (#81). Limite: registros em memória, não é "exatamente uma vez" |
| Mídia: falhas, limites, permissões | Atendido | `tests/f17-anexos.test.mjs` (#79): pasta 0700 garantida antes de atender, arquivos 0600, eco sem segunda cópia |
| Logs seguros | Atendido | `tests/f17-logs-seguros.test.mjs` (#77, #80) |
| Health separado sem vazar diagnóstico | Atendido | `tests/f17-health.test.mjs` (#78) |

**Fica para depois (não bloqueia a F1.8):**
- Política de retenção de anexos e de backup: decisão do Pedro (pergunta 4). Até lá nada é apagado; `media.unreferenced` só informa.
- Registro durável do envio antes de chamar o WhatsApp, com reconciliação na partida. Hoje uma queda na janela entre o aceite do WhatsApp e a resposta pode levar a reenvio manual.
- Junção de conversas que já foram duplicadas (número e LID) antes do #81: exige revisão manual ou ferramenta própria, porque juntar por suposição pode misturar contatos diferentes.
- Extração do ciclo de conexão (`startWhatsApp`) do `server.ts`: só em PR dedicado, apoiado nos testes de sequência que agora existem.

**Limite:** Baileys é não oficial; testes reduzem risco operacional, mas não garantem disponibilidade nem impedem mudanças externas do WhatsApp.

### F1.8 — Fluxos de atendimento e modelo de acesso

**Atividades**
1. Mapear contatos, caixa de entrada, conversa, assumir, atribuir, transferir, status e anexos.
2. Decidir se/quando o CRM deixa o modo exclusivo do proprietário. Não reativar cadastro nem transferência multiusuário por inferência.
3. Se houver múltiplos operadores, especificar papéis e permissões no backend e testar cada rota e evento Socket.IO, inclusive negativas.
4. Garantir que estado operacional compartilhado seja persistido no backend; separar preferências de interface de dados de negócio em `localStorage`.
5. Definir transições de atendimento, atribuição/transferência e trilha de auditoria.
6. Revisar minimização de dados, opt-out e consentimento antes de automações ou disparos.

**Aceite:** matriz de permissões aprovada e testada; estado consistente entre navegadores e após reinício; ações inválidas/sem autorização recusadas no servidor; nenhuma campanha ou envio em massa ativado implicitamente; testes ponta a ponta com dados fictícios.

**Dependência:** F1.5 e contratos relevantes de F1.6. O modo proprietário continua até decisão expressa em contrário.

**Decisão (08/12/2026):** Pedro confirmou vários atendentes, cada um com seu nível de acesso. A proposta e o plano em PRs estão em `docs/decisoes/ADR-002-atendentes-e-niveis-de-acesso.md`. Até esse ADR ser aceito, o modo proprietário continua valendo no código.

### F1.9 — Homologação e preparação para produção

**Atividades**
1. Escolher hospedagem somente após confirmar Node compatível, processo persistente, disco durável, rede de saída, WebSocket, HTTPS e cofre de segredos.
2. Manter uma única instância enquanto Baileys e espelho dependerem de estado local.
3. Validar variáveis por ambiente, ausência de bypass e TOTP configurado.
4. Executar build de produção, testes, lint/tipos, auditoria de dependências e smoke tests em homologação.
5. Ensaiar backup/restauração e documentar troca de sessão WhatsApp sem copiar credenciais por canais inseguros.
6. Definir monitoramento, alertas, retenção de logs, responsáveis, manutenção e resposta a incidentes.
7. Documentar rollback, gatilhos objetivos e preservação dos dados da homologação.

**Aceite:** checklist com evidências; restauração aprovada; autenticação/TOTP, HTTPS, CORS, WebSocket, persistência e WhatsApp testados; rollback demonstrado; autorização explícita do Pedro para publicar.

**F1.9 não executa deploy.** Apenas prepara um release candidate e solicita uma autorização separada para publicação.

## 4. Documentação conflitante a resolver em F1.5

Na lista de PRs abertos foram identificadas duas propostas antigas:
- **PR #44 — SharePoint Lists + Graph + Entra ID:** proposta documental baseada em uma fotografia anterior do CRM, quando havia Firebase/Firestore. A direção não corresponde à implementação atual nem ao caminho OneDrive/Excel que está no código. Classificação: **substituído; não mesclar**.
- **PR #45 — M365-P0 / ADR-001:** contém diagnóstico de uma base antiga (b541309), declara Firebase ativo e descreve um ADR de Excel/OneDrive como armazenamento primário. Isso conflita com a `main`: Firebase já foi removido e o OneDrive/Excel está implementado como espelho assíncrono. Também há comentário posterior registrando a decisão de não envolver a TI, mas os documentos do PR não foram reconciliados com o código atual. Classificação: **obsoleto/inconsistente; não mesclar**.
- **Documento vigente** `docs/arquitetura/planilhas-onedrive.md`: descreve o espelho opcional e seus limites; foi usado junto com o código da `main` para a matriz.

Os PRs #44 e #45 permanecem abertos por enquanto para não fechar trabalho de terceiros sem uma ação explícita; seus conteúdos não são fonte de decisão. Nenhum arquivo desses PRs foi incorporado.

## 5. Regras de execução

- Um PR por mudança lógica; não misturar persistência, interface e infraestrutura.
- Refatoração sem mudança funcional deve trazer evidência de equivalência e testes de caracterização.
- Mudança funcional deve trazer testes positivos, negativos, autorização e falhas.
- Não aceitar mocks que escondam falhas reais de armazenamento ou WhatsApp.
- Nunca commitar dados reais, segredos, cookies, QR ou arquivos de sessão.
- ChatGPT revisa diff real e CI; parecer condicionado não permite merge antes de CI verde.
- Após merge, confirmar SHA e estado do PR. Merge não é deploy.
- **Deploy somente com autorização explícita do Pedro.**

## 6. Ordem recomendada e decisões pendentes

Ordem: F1.5 → F1.6 → F1.7 → F1.8 → F1.9. Não estimar datas antes de decompor as etapas em PRs.

O responsável precisa decidir:
1. OneDrive/Excel continua como espelho e fonte de recuperação, ou deve ser fonte primária de algum domínio?
2. O primeiro release continua exclusivo do proprietário ou terá múltiplos operadores? Quais papéis?
3. Qual hospedagem e qual volume esperado de mensagens, anexos e operadores simultâneos?
4. Qual política de retenção e backup se aplica a dados e anexos?

Até essas decisões, é possível avançar em documentação, testes e correções independentes, mas não inventar arquitetura nem abrir acesso a dados reais.
