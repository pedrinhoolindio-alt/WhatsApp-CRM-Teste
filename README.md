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
- Persistência local em arquivo JSON das conversas e mensagens, com restauração na inicialização do servidor.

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
- O histórico é persistido em `data/conversations.json` e as atribuições em `data/conversation-assignments.json`. É persistência local em arquivo, não um banco de dados; gravações frequentes reescrevem o arquivo inteiro e não são adequadas para alto volume ou múltiplas instâncias.
- Envio de anexos pelo CRM limitado a 50 MB por arquivo; depende de backend Node.js persistente e WhatsApp conectado.
- Limite padrão de recebimento: 50 MB por anexo (configurável por WHATSAPP_MAX_INCOMING_MEDIA_MB).
- O MVP recebe anexos em conversas individuais; mensagens de grupos não são processadas.
- Conteúdos enviados como visualização única ou como mídia temporária/desaparecida não são baixados nem armazenados pelo CRM.
- Formatos de mídia reconhecidos são pré-visualizados; formatos desconhecidos ou não suportados aparecem como arquivo para download.
- As rotas `/api` e o Socket.IO exigem sessão autenticada. O endpoint `/api/health` permanece público. O servidor ainda precisa ser publicado somente atrás de HTTPS e controles de rede adequados.
- O `postinstall` aplica uma correção local de propagação de erros no stream de download do Baileys `7.0.0-rc14`; ao atualizar o Baileys, revise esse patch e a execução do script.
- Atribuição de conversas, ação de assumir atendimento, transferência por supervisores/administradores, status do atendimento e filtragem da caixa de entrada por responsável estão disponíveis. As atribuições ficam na tabela `conversation_assignments` do SQLite.
- Na primeira inicialização após a atualização, os arquivos legados `conversations.json` e `conversation-assignments.json` são importados automaticamente para o SQLite quando as tabelas ainda estão vazias. Os arquivos antigos são preservados; não os apague até confirmar a migração e realizar backup.
- Faça backup consistente de todo o diretório `data/` (incluindo `conversacrm.sqlite`, `conversacrm.sqlite-wal`/`conversacrm.sqlite-shm` quando presentes, `crm-auth.json`, `contacts.json`, `media-index.json` e `media/`). Para backup online, prefira o mecanismo de backup do SQLite ou pare o servidor antes de copiar os arquivos. Proteja os backups como dados pessoais e não os versione.
- A aplicação mantém um único processo/worker do CRM e uma única sessão Baileys. SQLite suporta concorrência de leitura/escrita, mas não sincroniza os mapas em memória entre múltiplas instâncias do CRM. Não rode múltiplos workers com o mesmo banco nesta versão.
- Ainda é necessário validar restauração real de backup, concorrência entre atendentes e isolamento de sessões antes de produção. Os dados de autenticação, contatos e anexos continuam em arquivos separados.
- O QR Code e a sessão dependem do tempo de vida do servidor.

## Atenção

Baileys é uma biblioteca não oficial que se conecta ao WhatsApp Web. O uso pode estar sujeito a alterações técnicas e às regras do WhatsApp. Use apenas um número de teste e respeite os termos aplicáveis. Não coloque dados reais de clientes neste protótipo.

Nunca faça commit da pasta `.baileys_auth`, do diretório `data/` nem compartilhe os arquivos de sessão ou anexos recebidos.