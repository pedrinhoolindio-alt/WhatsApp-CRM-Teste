# Central de Marketing — configuração de ambiente e estado da integração

## Escopo aprovado
- Canais de conteúdo: Instagram, Facebook e TikTok.
- Criação por upload de mídia existente (sem geração de arte/vídeo por IA nesta fase).
- Biblioteca, rascunhos, agenda editorial e campanhas em planejamento.
- Anúncios planejados para Meta Ads e TikTok Ads.

## Variáveis de ambiente necessárias

### Criptografia dos tokens
`CRM_MARKETING_TOKEN_KEY`: chave de 32 bytes em Base64 para AES-256-GCM. Gere com:
`node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`

### Meta
- `META_APP_ID`
- `META_APP_SECRET`
- `META_MARKETING_REDIRECT_URI`: URL HTTPS absoluta, terminando em `/api/marketing/oauth/meta/callback`

Permissões solicitadas: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `instagram_basic`, `instagram_content_publish`, `ads_read`, `ads_management`.

O callback troca o código OAuth, tenta obter token de longa duração, descobre Páginas, conta profissional do Instagram vinculada e contas de anúncio. Tokens de usuário e Página são cifrados antes de serem gravados. A conexão pode concluir mesmo quando o provedor não devolve algum ativo; a UI deve informar os ativos encontrados.

### TikTok
- `TIKTOK_CLIENT_KEY`
- `TIKTOK_CLIENT_SECRET`
- `TIKTOK_MARKETING_REDIRECT_URI`: URL HTTPS absoluta, terminando em `/api/marketing/oauth/tiktok/callback`

Scopes solicitados: `user.info.basic`, `video.publish`, `video.upload`. A publicação direta pública requer aprovação do produto/escopo e auditoria do aplicativo. Clientes ainda não auditados podem ficar limitados a conteúdo privado.

## Rotas implementadas
- `GET /api/marketing/state`: metadados de mídia, publicações e campanhas da empresa autenticada.
- `POST /api/marketing/assets`: upload binário, assinatura real do arquivo, hash SHA-256, limite de 100 MB e armazenamento privado em `CRM_DATA_DIR/marketing/<companyId>`.
- `GET /api/marketing/assets/:id`: entrega autenticada e verificação de tamanho/hash.
- `DELETE /api/marketing/assets/:id`: remoção bloqueada quando a mídia está referenciada.
- `POST /api/marketing/posts`: grava rascunho/agendamento com validação de tenant e de ativos.
- `POST /api/marketing/campaigns`: grava campanha como rascunho, valida orçamento, período, público e criativos.
- `GET /api/marketing/connections`, `GET /api/marketing/connections/:provider/start`, callbacks OAuth e desconexão.

## Limites que ainda impedem produção/publicação real
1. A tela Vercel atual é um projeto Vite estático. O build do frontend não publica o servidor Express `server.ts`; por isso as rotas `/api/marketing` só estarão operacionais quando o backend CRM estiver implantado em serviço Node persistente e a UI apontar para esse backend.
2. O armazenamento atual usa arquivos em `CRM_DATA_DIR`. Em ambiente efêmero/serverless não é persistente; produção requer volume persistente ou storage de objetos privado, com URLs assinadas para publicação.
3. A publicação orgânica ainda não foi ligada aos endpoints Meta/TikTok. A conexão OAuth e a descoberta dos ativos estão implementadas, mas não há execução remota de posts.
4. As campanhas são salvas como rascunhos locais do servidor; criação/edição remota, ativação/pausa e insights via Marketing APIs ainda precisam ser implementados e testados.
5. Ainda não há papel de administrador da empresa no modelo de contas. Por segurança, nesta etapa somente o administrador geral consegue administrar a Central; contas de atendentes recebem 403.
6. Não há worker de agendamento ativo, renovação automática de tokens ou webhooks de estado.

## Operação segura
- Nunca inserir App Secret, tokens ou chave de criptografia no frontend ou no Git.
- Cadastrar variáveis como secrets do serviço backend.
- Manter campanhas pausadas até confirmação explícita do responsável.
- Não tratar uma publicação como concluída até confirmar o ID/status remoto retornado pelo provedor.
- Cada conexão, mídia, post e campanha é gravado sob o companyId resolvido pela sessão; o navegador não escolhe a empresa.
