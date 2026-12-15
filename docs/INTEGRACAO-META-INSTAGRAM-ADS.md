# Integração Meta: Instagram Direct e Meta Ads

## Objetivo

Adicionar ao CRM uma central de marketing por empresa, usando exclusivamente APIs oficiais da Meta. A integração não deve compartilhar contas, tokens, mensagens, públicos, campanhas ou métricas entre empresas do CRM.

## Módulos previstos

### 1. Conexão Meta por empresa
- Conectar por OAuth da Meta; nunca solicitar senha do Facebook/Instagram dentro do CRM.
- Vincular ativos autorizados: Página, conta profissional do Instagram e conta de anúncios.
- Exibir status da conexão, permissões concedidas, validade/renovação do token e opção de desconectar.
- Guardar tokens cifrados no servidor; chave de cifragem somente em variável de ambiente.
- Registrar auditoria de conexão, troca de ativos, criação/pausa de campanhas e publicação.

### 2. Instagram Direct no CRM
- Caixa de entrada Instagram separada por canal, integrada à experiência de atendimento.
- Receber eventos por Webhooks e sincronizar conversas/mensagens permitidas.
- Responder pelo Send API, respeitando janela de atendimento, políticas e handoff da Meta.
- Mostrar origem da conversa e referência de anúncio quando a Meta enviar esses dados.
- Não usar automação para iniciar mensagens frias ou contornar opt-in/janelas permitidas.

### 3. Central Meta Ads
- Listar contas de anúncios autorizadas, campanhas, conjuntos e anúncios.
- Criar campanhas em rascunho: objetivo, nome, orçamento, período e estratégia.
- Configurar conjunto: público, localização, posicionamentos, orçamento e programação.
- Criar criativos: texto, mídia, destino e identidade Instagram.
- Prévia e validação antes de enviar à Meta.
- Criar inicialmente com status PAUSED; ativação/publicação exige confirmação explícita do usuário.
- Pausar/retomar campanhas e consultar insights, gasto, alcance, impressões, cliques e resultados conforme disponibilidade da conta.

### 4. Fluxo de publicação patrocinada
- Selecionar publicação existente ou criar criativo novo.
- Configurar objetivo, público, posicionamentos, orçamento e duração.
- Exibir resumo do investimento e avisos de configuração.
- Criar campanha/anúncio pausado; somente publicar/ativar após confirmação final explícita.
- Diferenciar impulsionamento de publicação existente de anúncio criado no Gerenciador.

## Arquitetura e isolamento

- Todos os registros persistidos terão `companyId` e serão gravados em `data/empresas/<companyId>/meta/` (empresa principal em caminho legado dedicado, sem misturar com dados gerais).
- Toda rota deriva o escopo de `companyScopeOf(currentUser(req))`; nunca aceitar `companyId` do corpo como autorização.
- Proprietário geral opera a empresa atualmente selecionada; usuário comum só opera a empresa vinculada à conta.
- Tokens e segredos nunca retornam à interface, logs, auditoria ou mensagens de erro.
- Webhooks validam assinatura/verificação da Meta e associam o ativo recebido à conexão/empresa antes de persistir.
- Operações de gasto/ativação exigem permissão administrativa e confirmação explícita; limite de orçamento configurável por empresa.
- Desconexão revoga/descarta credenciais locais e preserva histórico de auditoria.

## Dependências externas e bloqueios reais

O CRM pode ser desenvolvido antes da homologação, mas a conexão real exige configuração do aplicativo Meta:
- App ID e App Secret.
- URLs públicas HTTPS para OAuth e Webhooks.
- Produtos/permissões habilitados no Meta for Developers.
- App Review/Advanced Access para permissões e uso com contas de clientes que não tenham papel no aplicativo.
- Contas profissionais do Instagram e ativos comerciais com as associações exigidas pelo fluxo escolhido.
- Aprovação e elegibilidade da conta de anúncios para Marketing API.

Não implementar scraping, automação de navegador ou coleta de cookies como alternativa às APIs oficiais.

## Estratégia de entrega

1. Fundamento multiempresa, armazenamento cifrado, OAuth e gestão de conexões.
2. Webhooks e Instagram Direct (recebimento, lista de conversas e resposta).
3. Painel Meta Ads (leitura de contas/campanhas/insights).
4. Construtor de campanha e criativos em rascunho.
5. Publicação/ativação com confirmação e limites de orçamento.
6. Testes de isolamento multiempresa, autorização, webhook, OAuth, gasto e auditoria.

## Critérios de aceite

- Duas empresas conectadas não conseguem consultar ou operar ativos uma da outra, inclusive alterando IDs nas requisições.
- Nenhuma campanha entra em veiculação automaticamente ao ser criada.
- Tokens não aparecem em respostas, logs, arquivos servidos publicamente ou frontend.
- Falhas de OAuth/webhook não criam vínculos parciais.
- Toda ação que possa gerar gasto exige resumo e confirmação.
- Testes cobrem rotas, webhooks, expiração de token e isolamento entre empresas.

## Referências oficiais

- Meta Marketing API: https://developers.facebook.com/documentation/ads-commerce/marketing-api
- Instagram Messaging API / Graph API: https://developers.facebook.com/docs/graph-api/reference/message
- Webhooks para Instagram: https://developers.facebook.com/docs/graph-api/webhooks/getting-started/webhooks-for-instagram
- Changelog Instagram Messaging: https://developers.facebook.com/documentation/business-messaging/instagram-messaging/changelog/
