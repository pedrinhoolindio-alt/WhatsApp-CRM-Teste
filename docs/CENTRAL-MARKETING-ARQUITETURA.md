# Central de Marketing — arquitetura e plano de implementação

## Decisão de produto aprovada
A Central de Marketing é um módulo comercial opcional por empresa. O escopo inicial escolhido é:
- Canais orgânicos: Instagram, Facebook e TikTok.
- Criação: upload de fotos e vídeos prontos; não inclui geração de arte/vídeo por IA nesta fase.
- Publicação: rascunho, agendamento, publicação e histórico, com estado individual por canal.
- Anúncios: criação, edição, publicação, pausa e gestão de campanhas Meta Ads (Facebook/Instagram) e TikTok Ads.
- Métricas: insights de campanha e ligação dos leads/conversas/vendas ao CRM quando os identificadores e integrações permitirem.

## Papéis e limites
- Proprietário geral do CRM: vê todas as empresas, módulos contratados, conexões e estado operacional.
- Administrador da empresa: administra a Central de Marketing e conecta apenas ativos pertencentes/compartilhados com a sua empresa.
- Atendentes: não veem a Central de Marketing por padrão. Acesso operacional futuro deve ser concedido por permissões explícitas.
- Entitlements são definidos pelo proprietário geral no contrato da empresa. O admin da empresa não pode ativar módulos que não contratou.
- Cada registro, arquivo, token, publicação, campanha e insight tem companyId. O servidor resolve o escopo a partir da sessão; não confia em companyId recebido do navegador.

## Componentes
1. **Biblioteca de mídia**: upload de JPEG, PNG, WebP, AVIF, MP4, MOV/QuickTime e WebM; validação real de MIME/assinatura, limites por plano, checksum, antivírus quando disponível, storage privado e URLs assinadas.
2. **Compositor de publicação**: legenda, canais, formatos/posicionamentos, prévia por canal, arquivos, rascunho e agendamento. Cada canal tem status próprio para suportar sucesso parcial e retentativa idempotente.
3. **Conectores orgânicos**:
   - Meta: OAuth, descoberta de Página/conta profissional Instagram, permissões, publicação de mídia e consulta de status.
   - TikTok: OAuth, descoberta de perfil, Content Posting API, upload e publicação direta/inbox conforme escopo aprovado.
4. **Gestor de anúncios**:
   - Meta Marketing API: contas de anúncio, campanhas, conjuntos, criativos, anúncios, orçamento, público, período, status e insights.
   - TikTok Marketing API: contas, campanhas, grupos de anúncios, anúncios e relatórios, sujeito a aprovação e permissões.
   - Campanhas novas são criadas em rascunho/pausadas. Ativação exige revisão e confirmação explícita do administrador da empresa.
5. **Atribuição**: UTMs e IDs de campanha/ad em links e leads; Pixel/Conversions API e eventos de CRM no módulo de rastreamento; deduplicação e consentimento. Não prometer atribuição de venda sem sinal confiável.
6. **Painel**: gastos, impressões, alcance, cliques, CTR, CPC, leads, conversas, compras, CPA/ROAS quando houver valor de conversão; janela de atualização e fonte visíveis.

## Segurança e operação
- OAuth com state/PKCE quando suportado, redirect URI allowlist, tokens cifrados no servidor e rotação/revogação.
- Segredos nunca são enviados ao browser, logs ou respostas.
- Webhooks validados pela assinatura oficial, idempotência por event ID e fila de processamento com retry/backoff.
- Uploads privados, URLs assinadas de curta duração, limites de tamanho/tipo e verificação do conteúdo real.
- Rate limits por empresa e provedor; auditoria de conectar/desconectar, criar/editar/ativar/pausar/publicar.
- Nenhuma ação de gasto/ativação ocorre sem revisão humana; limites de orçamento por empresa devem ser configuráveis.
- Falha de um canal não deve duplicar publicação nos demais. Guardar ID remoto e estado por canal.
- LGPD: consentimento e base legal por finalidade; minimizar dados pessoais e permitir retenção/expurgo.

## Dependências externas para produção
- Criar e configurar Meta App e TikTok Developer App.
- URLs HTTPS públicas para OAuth e webhooks.
- Revisão de app, permissões avançadas e aprovação dos produtos necessários.
- Contas profissionais, Páginas, contas de anúncio e papéis adequados nos ativos do cliente.
- Credenciais de plataforma e política de privacidade/termos do CRM.
- Revisar limites, formatos e disponibilidade por país/conta antes de liberar cada capacidade.

## Situação do código nesta etapa
Foi adicionado um primeiro contrato de domínio tipado em `src/marketing/contracts.ts`:
- Tipos de mídia, canais, posicionamentos, publicação, campanha e insights.
- Validação de companyId, MIME permitido, tamanho/hash, canais, arquivos, orçamento, objetivo, período e faixa etária.
- Regra para campanha nascer como rascunho e exigir confirmação explícita depois de pausada.
- Catálogo de capacidades pretendidas por canal.

Testes de contrato foram adicionados em `tests/marketing-contracts.test.mjs`.

**Ainda não existe integração funcional nesta etapa**: não há OAuth, upload real, armazenamento, agendador, publicação remota, criação de campanha, webhook nem painel conectado. Os contratos são a fundação para implementar esses serviços sem misturar dados entre empresas.

## Referências oficiais
- Meta Developer Docs: https://developers.facebook.com/docs
- Meta Marketing API: https://developers.facebook.com/documentation/ads-commerce/marketing-api/
- Meta Graph API Page Feed: https://developers.facebook.com/docs/graph-api/reference/page/feed/
- Meta Page Photos: https://developers.facebook.com/docs/graph-api/reference/page/photos/
- Meta Instagram media publishing: https://developers.facebook.com/docs/graph-api/reference/ig-user/media/
- TikTok for Developers: https://developers.tiktok.com/
- TikTok Content Posting API: https://developers.tiktok.com/doc/content-posting-api-get-started
- TikTok Marketing API: https://business-api.tiktok.com/portal/docs

As APIs oficiais e as permissões disponíveis determinam quais formatos e ações podem ser liberados em cada conta. O CRM deve apresentar a capacidade real devolvida pela conexão, não prometer um formato indisponível.
