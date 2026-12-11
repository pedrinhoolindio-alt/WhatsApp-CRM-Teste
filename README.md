# WhatsApp CRM Teste — MVP 0.1

CRM web de atendimento pelo WhatsApp, com backend Node.js persistente, interface React e conexão via Baileys. O projeto está em evolução: os fluxos de atendimento e o modelo de permissões da F1.8 estão implementados; a F1.9 prepara a homologação, backup/restauração e eventual release candidate. **Este repositório não autoriza nem executa deploy por conta própria.**

## Funcionalidades atuais

- Caixa de entrada e conversa em tempo real.
- Conexão de um aparelho WhatsApp por QR Code, via Baileys.
- Recebimento, pré-visualização e envio de mensagens e anexos (limite padrão de 50 MB).
- Contatos, atribuições, fila, transferência, status de atendimento e observações.
- Kanban como visão do status mantido pelo servidor, com migração assistida do quadro antigo.
- Vários atendentes com permissões configuráveis pelo administrador geral.
- Auditoria de operações sensíveis e consulta restrita ao administrador geral.
- Dashboard comercial com visão de negócios e atividades; indicadores de atendimento TME, TMA, TPR e cliente sem resposta; alertas em tempo real e configurações de horário/limites.
- Saúde separada do processo, armazenamento e conexão WhatsApp.
- Espelho opcional de contatos, conversas, mensagens e anexos no OneDrive/Excel via Power Automate.

## Requisitos

- Node.js 22 ou superior.
- npm.
- Servidor Node persistente, armazenamento local durável, conexões de saída e suporte a WebSocket.
- Uma única instância gravadora enquanto a sessão Baileys e os dados locais dependerem do disco compartilhado.

## Executar localmente

```bash
npm ci
npm run dev
```

A autenticação continua ativa por padrão. Para preview local, o bypass precisa ser habilitado explicitamente com `CRM_DEV_AUTH_BYPASS=true`; o servidor recusa essa configuração em produção.

Build e execução de produção:

```bash
npm run build
npm start
```

O servidor de produção serve `dist/` e exige credenciais válidas do administrador geral, incluindo TOTP. Abra `http://localhost:3000` quando estiver executando localmente.

## Acesso e contas

Há dois tipos de acesso:

1. **Administrador geral:** é único e corresponde ao proprietário configurado por variáveis de ambiente. Tem acesso total, administra as contas e permissões, configura os alertas e consulta a auditoria. O TOTP é obrigatório em produção.
2. **Atendentes:** contas criadas pelo administrador geral. Cada conta recebe permissões marcadas individualmente; os modelos "Atendente" e "Supervisor" apenas pré-marcam caixas e não são papéis fixos.

O administrador geral configura `CRM_OWNER_EMAIL`, `CRM_OWNER_PASSWORD_HASH` e `CRM_OWNER_TOTP_SECRET`. Em produção, o servidor não inicia sem esses valores válidos. Gere o hash e o segredo com:

```bash
npm run owner:hash
npm run owner:totp
```

As contas de atendentes são geridas na tela de Configurações ou pelas rotas administrativas. O primeiro acesso usa senha temporária de uso único, válida por 24 horas, e exige troca. Atendentes não usam TOTP nesta versão. A senha deve ter no mínimo 12 caracteres e passar pela política local de senhas comuns. As sessões duram no máximo 8 horas e terminam após 30 minutos sem atividade; o administrador pode revogar sessões e desativar contas. O limite é de 20 contas de atendentes nesta implementação.

As permissões incluem acesso à fila, assumir conversas, ver/responder em conversas de outros atendentes, atribuir/transferir, reabrir, consultar/editar contatos, ver relatórios e ver alertas de todos. O servidor aplica as permissões nas rotas e na entrega dos eventos Socket.IO; esconder botões na interface não é a barreira de segurança.

A sessão do administrador geral dura 12 horas e fica em memória; reiniciar o servidor exige novo login, e um login novo encerra a sessão anterior. Para o administrador, cinco falhas da mesma origem iniciam espera crescente só para aquela origem (IPv6 agrupado por /64). Para atendentes, a sessão dura no máximo 8 horas e termina após 30 minutos sem atividade; há também limite de tentativas por conta. O administrador geral usa TOTP obrigatório em produção; atendentes usam senha forte e não usam TOTP nesta versão.

## Atendimento e indicadores

O status do atendimento é mantido no servidor: fila, em atendimento, aguardando cliente e finalizado. O Kanban apenas apresenta esses estados.

No Kanban, cada cartão mostra a foto de perfil do WhatsApp do cliente quando ela existe e o WhatsApp está conectado; sem foto, aparecem as iniciais. A foto é consultada sob demanda em `GET /api/contacts/:id/avatar` (só para os cartões do Kanban aberto e para a conversa ativa, no máximo 4 consultas ao mesmo tempo), com o mesmo controle de acesso da conversa; a URL não é gravada no servidor e fica no cache do navegador por até 5 minutos. Ao abrir uma conversa pelo cartão, o botão **Voltar ao Kanban** retorna ao quadro na mesma posição de rolagem; o botão só aparece enquanto aquela conversa estiver aberta. Depois que o servidor confirma o envio de uma mensagem ou anexo, a conversa desce até a mensagem mais recente.

Os indicadores são calculados no backend:
- **TME:** espera na fila até assumir.
- **TMA:** tempo de atendimento, incluindo o período em que aguarda o cliente.
- **TPR:** tempo até a primeira resposta enviada pelo CRM.
- **Cliente sem resposta:** tempo desde a última mensagem do cliente sem resposta do CRM.

O administrador geral configura expediente, feriados e limites na tela de Configurações. O fuso horário é `America/Fortaleza`; enquanto não houver expediente configurado, o padrão é 24 horas por dia. Os alertas aparecem no CRM e não enviam mensagens ao cliente nem notificações externas.

## Armazenamento e recuperação

O CRM não usa Firebase nem Firestore. A arquitetura atual é híbrida:
- arquivos locais para contatos, atribuições, contas, auditoria, configurações e anexos;
- conversas e mensagens em memória durante a execução;
- OneDrive/Excel via Power Automate como espelho assíncrono opcional e mecanismo complementar de restauração, não como banco transacional.

O espelho tem leitura integral, limite de 5.000 linhas por tabela e pressupõe uma única instância gravadora. Sem espelho habilitado e sincronizado, o histórico em memória pode ser perdido ao reiniciar.

Backup e restauração:

```bash
npm run data:backup -- /caminho/backup
npm run data:verify -- /caminho/backup
npm run data:restore -- /caminho/backup /caminho/data-vazia
```

O backup inclui os arquivos de contas, configurações, auditoria e anexos dentro de `CRM_DATA_DIR`, mas exclui a sessão do WhatsApp, temporários e travas. A restauração não sobrescreve dados existentes. Consulte [Backup e restauração](docs/operacao/backup-restauracao.md) e ensaie sempre com uma cópia, nunca com dados de produção.

## Limitações conhecidas e operação

- Apenas uma sessão/aparelho WhatsApp por instância.
- Conversas e mensagens ficam em memória. Sem o espelho OneDrive/Excel habilitado e sincronizado, o histórico pode ser perdido ao reiniciar.
- O espelho é assíncrono, limitado a 5.000 linhas por tabela e não substitui banco transacional nem backup testado.
- O MVP recebe anexos em conversas individuais; mensagens de grupos não são processadas.
- Conteúdos de visualização única ou mídia temporária/desaparecida não são baixados nem armazenados.
- Formatos reconhecidos são pré-visualizados; formatos não suportados aparecem como arquivo para download.
- As rotas `/api` e o Socket.IO exigem sessão autenticada; `/api/health` permanece público.
- O `postinstall` aplica uma correção local no stream de download do Baileys `7.0.0-rc14`; ao atualizar o Baileys, revise esse patch.
- O QR Code e a sessão dependem do tempo de vida do servidor.

Em produção, use HTTPS e configure `CRM_ALLOWED_ORIGINS` e `CRM_TRUST_PROXY` somente conforme a topologia real. `CRM_DATA_DIR` e `WHATSAPP_AUTH_DIR` precisam de armazenamento persistente; nunca compartilhe a sessão Baileys. A sessão do WhatsApp é exclusiva de uma instância por vez, protegida por trava local.

Baileys é uma biblioteca não oficial que se conecta ao WhatsApp Web e pode sofrer mudanças externas ou restrições do WhatsApp. Use apenas um número de teste e respeite os termos aplicáveis. Não coloque dados reais, segredos, QR Codes, cookies, tokens, arquivos de sessão ou anexos de clientes em commits, issues ou logs. O fluxo de campanhas/disparos não é ativado implicitamente por esta versão.

## Google AI Studio e ambientes de preview

Um preview de frontend não garante backend Node persistente, armazenamento de sessão ou conectividade compatível. O CRM precisa de um processo Node de longa duração; se frontend e backend estiverem em domínios/portas diferentes, configure proxy para `/api` e Socket.IO.

## Documentação

- [ADR-001 — Fontes da verdade e persistência](docs/decisoes/ADR-001-fontes-da-verdade.md)
- [ADR-002 — Atendentes e níveis de acesso](docs/decisoes/ADR-002-atendentes-e-niveis-de-acesso.md)
- [Matriz de fontes da verdade](docs/arquitetura/fontes-da-verdade.md)
- [Espelho OneDrive/Excel](docs/arquitetura/planilhas-onedrive.md)
- [Backup e restauração](docs/operacao/backup-restauracao.md)
- [Roadmap F1.5 a F1.9](docs/roadmap-f1.5-f1.9.md)
