# WhatsApp CRM Teste — MVP 0.1

Protótipo de painel de atendimento WhatsApp com interface web, QR Code, recebimento e envio de mensagens.

## O que existe neste MVP

- Interface de caixa de entrada e conversa.
- Conexão de um aparelho WhatsApp por QR Code, via Baileys.
- Recebimento de novas mensagens e atualização da caixa de entrada em tempo real.
- Recebimento e exibição de imagens, vídeos, áudios, documentos e figurinhas.
- Envio de imagens, vídeos, áudios e documentos pelo seletor de arquivos do CRM, com legenda opcional e limite de 50 MB.
- Armazenamento local dos anexos recebidos, separado da sessão do WhatsApp.
- Envio de mensagens de texto.
- Sessão local em `.baileys_auth/`.
- Armazenamento temporário das conversas em memória.

## Requisitos

- Node.js 20 ou superior.
- npm.
- Um ambiente de servidor que permita conexões de saída e mantenha arquivos locais.

## Executar localmente

Terminal 1 — interface:

```bash
npm install
npm run dev
```

Terminal 2 — backend:

```bash
npm run server
```

Para desenvolvimento, configure o proxy do Vite ou sirva o frontend pelo mesmo servidor. O caminho mais simples para execução integrada é compilar e iniciar o servidor:

```bash
npm run build
npm start
```

Abra `http://localhost:3001`.

## Observações sobre Google AI Studio

O projeto foi estruturado para importação de código, mas a conexão Baileys precisa de um processo Node.js persistente, armazenamento de sessão e conectividade de rede compatível. Um preview de frontend não garante que esse backend fique ativo ou que a sessão sobreviva a reinicializações. Em ambientes com frontend e backend em portas diferentes, configure um proxy/reverse proxy para as rotas `/api` e Socket.IO.

## Configuração obrigatória de autenticação

Antes do primeiro início do servidor, configure as variáveis de ambiente:

- `CRM_ADMIN_NAME`: nome do administrador inicial (opcional).
- `CRM_ADMIN_EMAIL`: e-mail do administrador inicial.
- `CRM_ADMIN_PASSWORD`: senha inicial com pelo menos 12 caracteres.

Na primeira inicialização sem usuários cadastrados, o servidor cria o administrador e grava usuários/sessões em `data/crm-auth.json`. Preserve esse arquivo em armazenamento persistente e inclua-o nos backups. Não o versione nem o compartilhe. Senhas são armazenadas com hash scrypt e salt individual; o cookie de sessão é HttpOnly.

O administrador autenticado pode consultar e cadastrar usuários pelas rotas `GET /api/users` e `POST /api/users`. O cadastro exige `name`, `email`, `password` (mínimo 12 caracteres) e `role` (`admin`, `supervisor` ou `agent`). A tela Configurações permite ao administrador cadastrar usuários. Supervisores e administradores consultam a lista de atendentes ativos.

## Limitações conhecidas do MVP

- Apenas uma sessão/aparelho WhatsApp.
- Sem banco de dados: conversas em memória são perdidas ao reiniciar.
- Envio de anexos pelo CRM limitado a 50 MB por arquivo; depende de backend Node.js persistente e WhatsApp conectado.
- Limite padrão de recebimento: 50 MB por anexo (configurável por WHATSAPP_MAX_INCOMING_MEDIA_MB).
- O MVP recebe anexos em conversas individuais; mensagens de grupos não são processadas.
- Conteúdos enviados como visualização única ou como mídia temporária/desaparecida não são baixados nem armazenados pelo CRM.
- Formatos de mídia reconhecidos são pré-visualizados; formatos desconhecidos ou não suportados aparecem como arquivo para download.
- As rotas `/api` e o Socket.IO exigem sessão autenticada. O endpoint `/api/health` permanece público. O servidor ainda precisa ser publicado somente atrás de HTTPS e controles de rede adequados.
- O `postinstall` aplica uma correção local de propagação de erros no stream de download do Baileys `7.0.0-rc14`; ao atualizar o Baileys, revise esse patch e a execução do script.
- Atribuição de conversas, ação de assumir atendimento, transferência por supervisores/administradores, status do atendimento e filtragem da caixa de entrada por responsável estão disponíveis nesta etapa. As atribuições são salvas em `data/conversation-assignments.json`.
- O histórico completo de conversas e mensagens ainda permanece em memória e se perde ao reiniciar o servidor. Portanto, este incremento não deve ser considerado pronto para operação produtiva até a migração para banco de dados persistente e a validação de concorrência/segurança.
- O QR Code e a sessão dependem do tempo de vida do servidor.

## Dossiê individual e evidências de campanhas

O módulo **Dossiê de destinatário** consulta o histórico por telefone e oferece uma versão preparada para impressão/Salvar como PDF. A API exige a sessão atual do CRM e aplica a restrição de acesso por perfil.

A persistência de evidências usa o esquema Supabase versionado em [docs/SUPABASE_CAMPAIGNS.md](docs/SUPABASE_CAMPAIGNS.md) e [supabase/migrations/20261116223000_crm_campaign_audit.sql](supabase/migrations/20261116223000_crm_campaign_audit.sql). Configure `SUPABASE_URL` e `SUPABASE_SECRET_KEY` somente no ambiente do servidor. Não reutilize o projeto Supabase DEBTV, pois ele pertence a outro aplicativo.

Enquanto o Supabase dedicado não estiver configurado e a migração não tiver sido aplicada, a consulta do dossiê responderá com aviso de banco ainda não conectado. O histórico legado do Firestore não é copiado automaticamente.

## Atenção

Baileys é uma biblioteca não oficial que se conecta ao WhatsApp Web. O uso pode estar sujeito a alterações técnicas e às regras do WhatsApp. Use apenas um número de teste e respeite os termos aplicáveis. Não coloque dados reais de clientes neste protótipo.

Nunca faça commit da pasta `.baileys_auth`, do diretório `data/` nem compartilhe os arquivos de sessão ou anexos recebidos.