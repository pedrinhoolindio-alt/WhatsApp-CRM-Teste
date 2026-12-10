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
- Contatos, atribuições e índice de anexos persistidos em arquivos locais; conversas e mensagens mantidas em memória.
- Espelho opcional de contatos, conversas, mensagens e anexos no OneDrive/Excel via Power Automate, com restauração do histórico na partida quando configurado.

## Requisitos

- Node.js 22 ou superior (é a versão usada no CI e no Codespaces).
- npm.
- Um ambiente de servidor que permita conexões de saída e mantenha arquivos locais.

## Executar localmente

Terminal 1 — interface:

```bash
npm ci
npm run dev
```

O comando `npm run dev` inicia o servidor integrado com Vite em modo de desenvolvimento. Por padrão, **a autenticação continua obrigatória**. Para habilitar o usuário de preview local, configure explicitamente `CRM_DEV_AUTH_BYPASS=true` antes de iniciar; nunca use essa variável em produção.

Para validar o build de preview com bypass explícito:

```bash
CRM_DEV_AUTH_BYPASS=true npm run build:dev
```

Para compilar e iniciar em produção:

```bash
npm run build
npm start
```

`npm start` define `NODE_ENV=production` e serve somente `dist/`. Se `CRM_DEV_AUTH_BYPASS=true` estiver configurada, a inicialização é recusada. Abra `http://localhost:3000`.

## Preview visual na Vercel

Os deployments de **Preview** da Vercel abrem automaticamente em modo demonstrativo, sem pedir credenciais. Esse modo serve apenas para conferir o layout com dados fictícios; não conecta WhatsApp, não autentica usuários e não executa as rotas do servidor Express.

A Vercel publica a interface estática deste projeto, mas o CRM funcional depende do servidor Node.js integrado (`server.ts`), de armazenamento persistente e de uma sessão de processo contínua. Não configure o bypass de autenticação em produção.

Para testar o CRM funcional em ambiente local, use Node.js 22 ou superior:

```bash
npm ci
npm run dev
```

Abra `http://localhost:3000`. Nesse modo o servidor Express e o Vite são iniciados juntos; a autenticação real continua obrigatória por padrão. Para um ambiente funcional remoto, hospede o processo Node.js como serviço persistente e configure os segredos e diretórios persistentes exigidos pelo README antes de conectar dados ou WhatsApp.

## Observações sobre Google AI Studio

O projeto foi estruturado para importação de código, mas a conexão Baileys precisa de um processo Node.js persistente, armazenamento de sessão e conectividade de rede compatível. Um preview de frontend não garante que esse backend fique ativo ou que a sessão sobreviva a reinicializações. Em ambientes com frontend e backend em portas diferentes, configure um proxy/reverse proxy para as rotas `/api` e Socket.IO.

## Acesso exclusivo do proprietário

O CRM não usa Firebase nem Firestore (Issue #51). Nesta fase só o proprietário entra, com uma credencial que fica apenas no servidor:

1. Gere o hash da senha (mínimo 12 caracteres; a senha é digitada sem eco e não é gravada):
   ```bash
   npm run owner:hash
   ```
2. Configure as variáveis (segredos do Codespaces ou da hospedagem, nunca no repositório):
   - `CRM_OWNER_EMAIL`: e-mail de login.
   - `CRM_OWNER_NAME`: nome exibido (opcional).
   - `CRM_OWNER_PASSWORD_HASH`: o valor gerado no passo 1.
3. Verificação em duas etapas (**obrigatória em produção**: sem ela o servidor não sobe; no desenvolvimento é opcional). Rode `npm run owner:totp`, cadastre o segredo mostrado no app autenticador do celular (Google Authenticator, Microsoft Authenticator, Authy...) em "Inserir chave de configuração" e cole o mesmo valor em `CRM_OWNER_TOTP_SECRET`. A tela de login passa a pedir o código de 6 dígitos; cada código vale uma vez e erros contam no limite de tentativas. Se perder o celular, gere outro segredo e troque a variável. O último código aceito fica registrado em `owner-totp.json` na pasta de dados, para que um código não sirva de novo nem depois de reiniciar; se esse registro faltar (primeira partida ou pasta perdida), o servidor recusa os códigos do minuto atual e basta esperar o próximo.

Em produção o servidor **não sobe** sem e-mail, hash e segredo TOTP válidos. A sessão usa cookie `HttpOnly` e `SameSite=Strict` (`Secure` em produção), dura 12 horas e fica em memória: reiniciar o servidor pede login de novo, e um login novo encerra a sessão anterior. Depois de 5 tentativas erradas (senha ou código) vindas da mesma origem (IP; IPv6 por /64), o login responde 429 com espera crescente **só para aquela origem**; não há bloqueio global, então falhas de terceiros não trancam o proprietário. Atrás de proxy reverso, defina `CRM_TRUST_PROXY` com o número exato de proxies confiáveis (padrão 0: o `X-Forwarded-For` é ignorado). Para trocar a senha, gere outro hash, atualize o segredo e reinicie.

Cadastro de usuários (`POST /api/users`) e transferência para outros atendentes ficam desativados enquanto o acesso for exclusivo do proprietário.

## Limitações conhecidas do MVP

- Apenas uma sessão/aparelho WhatsApp.
- Sem banco transacional. Conversas e mensagens ficam em memória; se o espelho OneDrive/Excel não estiver habilitado e sincronizado, o histórico pode ser perdido ao reiniciar.
- Envio de anexos pelo CRM limitado a 50 MB por arquivo; depende de backend Node.js persistente e WhatsApp conectado.
- Limite padrão de recebimento: 50 MB por anexo (configurável por WHATSAPP_MAX_INCOMING_MEDIA_MB).
- O MVP recebe anexos em conversas individuais; mensagens de grupos não são processadas.
- Conteúdos enviados como visualização única ou como mídia temporária/desaparecida não são baixados nem armazenados pelo CRM.
- Formatos de mídia reconhecidos são pré-visualizados; formatos desconhecidos ou não suportados aparecem como arquivo para download.
- As rotas `/api` e o Socket.IO exigem sessão autenticada. O endpoint `/api/health` permanece público. O servidor ainda precisa ser publicado somente atrás de HTTPS e controles de rede adequados.
- O `postinstall` aplica uma correção local de propagação de erros no stream de download do Baileys `7.0.0-rc14`; ao atualizar o Baileys, revise esse patch e a execução do script.
- Atribuição de conversas, ação de assumir atendimento, transferência por supervisores/administradores, status do atendimento e filtragem da caixa de entrada por responsável estão disponíveis nesta etapa. As atribuições são salvas em `data/conversation-assignments.json`.
- Conversas e mensagens permanecem em memória durante a execução. Com `CRM_STORAGE_BACKEND=planilhas`, o CRM restaura na partida o histórico previamente sincronizado para Excel/OneDrive; essa cópia é assíncrona, limitada a 5.000 linhas por tabela e não substitui banco transacional nem backup testado.
- O QR Code e a sessão dependem do tempo de vida do servidor.

## Atenção

Baileys é uma biblioteca não oficial que se conecta ao WhatsApp Web. O uso pode estar sujeito a alterações técnicas e às regras do WhatsApp. Use apenas um número de teste e respeite os termos aplicáveis. Não coloque dados reais de clientes neste protótipo.

Nunca faça commit da pasta `.baileys_auth`, do diretório `data/` nem compartilhe os arquivos de sessão ou anexos recebidos.

## Arquitetura e fontes da verdade

O CRM **não usa Firebase nem Firestore**. A persistência atual é híbrida: arquivos locais, estado em memória e um espelho opcional no OneDrive/Excel via Power Automate. O espelho não é a fonte primária nem um banco transacional.

- [ADR-001 — Fontes da verdade e persistência atual](docs/decisoes/ADR-001-fontes-da-verdade.md)
- [Matriz de fontes da verdade e recuperação](docs/arquitetura/fontes-da-verdade.md)
- [Detalhes do espelho OneDrive/Excel](docs/arquitetura/planilhas-onedrive.md)
- [Roadmap F1.5 a F1.9](docs/roadmap-f1.5-f1.9.md)

A configuração padrão é `CRM_STORAGE_BACKEND=legacy`; o espelho só é ativado explicitamente com `CRM_STORAGE_BACKEND=planilhas`. Consulte a matriz antes de alterar persistência, retenção ou recuperação.
