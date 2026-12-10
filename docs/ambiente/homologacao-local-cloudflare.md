# Homologação gratuita: CRM no seu computador + Cloudflare Tunnel

Este guia monta um **ambiente de homologação** (de teste) do CRM no seu próprio computador e
cria um endereço `https://` para abrir de qualquer lugar, inclusive do celular. Custo: zero.

Por que assim, e não numa hospedagem gratuita: o CRM precisa de um programa Node ligado o tempo
todo e de pastas no disco que não sumam (sessão do WhatsApp, contas, auditoria, negócios).
Hospedagens grátis costumam "dormir" e apagar o disco, o que derruba o tempo real e a sessão do
WhatsApp. No seu computador isso não acontece enquanto ele estiver ligado.

## Regras da homologação (não pular)

- **Só dados fictícios.** Nomes, telefones e negócios inventados. Nada de aluno ou cliente real.
- **Só um número de WhatsApp de teste** (chip separado). Nunca o número oficial.
- **Login, senha e pastas próprios**, diferentes da produção. O script recusa iniciar se a
  configuração apontar para as pastas da produção, ligar o login sem senha, mandar dados para as
  planilhas do OneDrive ou ligar o Gemini.
- **Nada de deploy em produção** a partir daqui.
- O endereço do túnel fica na internet. Qualquer pessoa com o link vê a **tela de login** (não os
  dados). Por isso senha forte + código do celular são obrigatórios. Não divulgue o link.

## O que você vai precisar

- Um computador com Windows 10 ou 11 que possa ficar ligado durante os testes.
- **Node.js 22**: baixe a versão "LTS" em https://nodejs.org e instale com "Avançar".
- **Git**: https://git-scm.com/download/win (pode aceitar todas as opções padrão).
- Um **app autenticador** no celular (Google Authenticator, Microsoft Authenticator ou Authy).
- Para a fase 2: um **celular com o número de teste** e WhatsApp instalado.

Todos os comandos abaixo são digitados no **Prompt de Comando** ou no **PowerShell** (aperte a
tecla Windows, digite "PowerShell" e abra). Cole o comando e aperte Enter.

## Passo 1: baixar o projeto

```powershell
cd $HOME\Documents
git clone https://github.com/pedrinhoolindio-alt/whatsapp-crm-teste.git crm-homolog
cd crm-homolog
```

Se já tem a pasta, só atualize: `cd $HOME\Documents\crm-homolog` e depois `git pull`.

## Passo 2: instalar as dependências

```powershell
npm ci
```

Demora alguns minutos na primeira vez. Avisos amarelos ("warn") são normais; erro vermelho no
final não é.

## Passo 3: criar o arquivo de configuração da homologação

```powershell
copy .env.homolog.example .env.homolog
notepad .env.homolog
```

O Bloco de Notas abre o arquivo. Ele já vem com valores seguros. Por enquanto troque só:

- `CRM_OWNER_EMAIL`: um e-mail para o login da homologação (pode ser inventado, ex.
  `homolog@exemplo.com`). Não use o mesmo login da produção.
- `CRM_OWNER_NAME`: o nome que aparece no topo do CRM.

Salve (Ctrl+S) e deixe o Bloco de Notas aberto: você vai colar mais dois valores.

O `.env.homolog` fica só no seu computador. O GitHub nunca recebe esse arquivo.

## Passo 4: senha e código do celular

**Senha** (mínimo 12 caracteres; ela não aparece enquanto você digita):

```powershell
npm run owner:hash
```

Copie a linha longa que começa com `scrypt:` e cole depois de `CRM_OWNER_PASSWORD_HASH=`.

**Código do celular:**

```powershell
npm run homolog:totp
```

Aparecem quatro grupos de letras e números. No app autenticador do celular toque em **+** →
**Inserir chave de configuração**, dê o nome "CRM Homologação", cole ou digite a chave, tipo
**baseado em tempo**. Cole a mesma chave depois de `CRM_OWNER_TOTP_SECRET=` (pode ser com ou sem
os espaços). Salve o arquivo.

Confira se está tudo certo:

```powershell
npm run homolog:verificar
```

Deve aparecer **Configuração OK** e as pastas `homolog\dados`, `homolog\anexos` e
`homolog\whatsapp-sessao`. Se aparecer uma lista de ajustes, faça o que ela pede e rode de novo.

## Passo 5: ligar o CRM (janela 1)

```powershell
npm run homolog:iniciar
```

Ele compila a versão atual (1 a 2 minutos) e mostra `WhatsApp CRM disponível na porta 3000`.
**Deixe esta janela aberta.** Fechar a janela ou apertar Ctrl+C desliga o CRM.

Se o Windows perguntar sobre o Firewall, pode marcar só **Redes privadas** e permitir.

Teste no próprio computador: abra o navegador em http://localhost:3000. A tela de login deve
aparecer.

## Passo 6: abrir o túnel (janela 2)

Instale o `cloudflared` uma única vez (não precisa de conta no Cloudflare para o túnel rápido):

```powershell
winget install --id Cloudflare.cloudflared
```

Feche e abra o PowerShell de novo (para ele achar o programa), entre na pasta e abra o túnel:

```powershell
cd $HOME\Documents\crm-homolog
npm run homolog:tunel
```

Em alguns segundos aparece um quadro com um endereço parecido com
`https://palavras-aleatorias.trycloudflare.com`. **Esse é o endereço da homologação.**
Deixe esta segunda janela aberta também.

Importante sobre o túnel rápido:

- O endereço **muda toda vez** que você roda `npm run homolog:tunel`.
- Ele é para teste: o Cloudflare não garante que fique no ar para sempre. Se cair, rode de novo.
- Quer endereço fixo? Veja "Opcional: túnel com endereço fixo" no fim.

## Passo 7: entrar

Abra o endereço `https://....trycloudflare.com` no navegador ou no celular. Entre com o e-mail,
a senha do passo 4 e o código de 6 dígitos do app.

Na **primeira vez** depois de ligar o CRM, o primeiro código pode ser recusado: é proteção.
Espere o app mostrar o **código seguinte** (até 1 minuto) e tente de novo. Depois de 5 erros o
login pede para esperar.

## Fase 1: testes sem WhatsApp

Com `CRM_HOMOLOGATION_MODE=true` (padrão do arquivo), o WhatsApp fica bloqueado e o Copiloto
mostra um texto fixo de demonstração (sem IA). Dá para testar login, Pipeline, contas,
permissões e auditoria. Siga o checklist abaixo, deixando os itens marcados "fase 2" para depois.

## Fase 2: ligar o WhatsApp de teste

1. Pare o CRM (Ctrl+C na janela 1).
2. No `.env.homolog`, mude:
   ```
   CRM_HOMOLOGATION_MODE=false
   CRM_AI_ENABLED=false
   CRM_AI_DEMO_MODE=false
   ```
3. Rode `npm run homolog:iniciar` de novo e entre no CRM.
4. Clique em **Conectar WhatsApp** e leia o QR Code com o **celular do número de teste**
   (WhatsApp → Aparelhos conectados → Conectar aparelho).
5. De outro celular, mande mensagens para o número de teste.

A sessão do WhatsApp de teste fica em `homolog\whatsapp-sessao`, separada de qualquer outra.

## Checklist de validação

Marque cada item. Se algo falhar, anote o que fez, o que esperava e o que aconteceu (print ajuda).

**Login e segurança**
- [ ] Senha errada é recusada; depois de 5 erros pede para esperar.
- [ ] Código do celular errado é recusado; o certo entra.
- [ ] O mesmo código não entra duas vezes (sair e tentar com o mesmo código).
- [ ] Sair (logout) volta para a tela de login; recarregar a página não entra sozinho.
- [ ] Desligar e ligar o CRM pede login de novo.

**Pipeline (menu Negócios)**
- [ ] Criar 3 negócios fictícios em etapas diferentes das 7 do Senac.
- [ ] Arrastar um cartão para outra etapa; recarregar a página e conferir que ficou.
- [ ] Editar um negócio (valor, curso, observação) e conferir na lista.
- [ ] Desligar e ligar o CRM: os negócios continuam lá (ficam em `homolog\dados`).

**Contas e atribuições**
- [ ] Em Configurações → Equipe de atendimento, criar um atendente fictício (anote a senha
      temporária que aparece uma vez só).
- [ ] Em outra janela anônima, entrar como esse atendente; ele precisa trocar a senha.
- [ ] O atendente só vê o que as caixas marcadas permitem (ex.: sem Configurações).
- [ ] O atendente vê só os próprios negócios no Pipeline.
- [ ] (fase 2) Atendente assume uma conversa da fila; o administrador vê quem é o responsável.
- [ ] (fase 2) Administrador transfere a conversa para outro atendente e de volta para a fila.

**Atendimento (fase 2)**
- [ ] Mensagem enviada ao número de teste aparece na Caixa de entrada sem recarregar a página.
- [ ] Responder pelo CRM; a resposta chega no celular de quem mandou.
- [ ] Enviar e receber uma imagem e um documento pequenos.
- [ ] Mudar o status do atendimento (em atendimento, aguardando cliente, finalizado).

**Tempo real**
- [ ] Abrir o CRM em dois aparelhos (ex.: computador e celular, ou administrador e atendente).
- [ ] Mover um negócio ou assumir uma conversa em um deles e ver a mudança no outro.
- [ ] (fase 2) Mensagem nova aparece nos dois ao mesmo tempo.
- [ ] Fechar o túnel (Ctrl+C na janela 2) e abrir de novo: o CRM volta a funcionar no endereço
      novo depois de entrar de novo.

**Auditoria (Configurações → Auditoria)**
- [ ] Aparecem os logins (certos e recusados), a criação do atendente e as mudanças de negócio.
- [ ] Aparecem as tentativas de acesso negado do atendente.
- [ ] (fase 2) Aparecem assumir/transferir conversa e envios. O texto das mensagens **não** aparece.

**Copiloto (só fase 1)**
- [ ] O botão gera o texto fixo marcado **Demonstração (sem IA)**; nada é enviado sozinho.

## Desligar, recomeçar e apagar

- **Desligar:** Ctrl+C na janela do túnel e depois na janela do CRM.
- **Ligar de novo:** passo 5 e passo 6 (o endereço do túnel rápido muda).
- **Atualizar para a versão mais nova do código:** CRM desligado, `git pull`, `npm ci`,
  `npm run homolog:iniciar`.
- **Começar do zero** (apaga dados fictícios, contas e sessão do WhatsApp de teste): CRM
  desligado, apague a pasta `homolog` dentro de `crm-homolog`.

## Problemas comuns

| O que aparece | O que fazer |
|---|---|
| `Não encontrei o programa "cloudflared"` | Rode o `winget install` do passo 6 e abra um PowerShell novo. |
| `Arquivo .env.homolog não encontrado` | Faça o passo 3 dentro da pasta `crm-homolog`. |
| Login diz "código inválido" logo após ligar | Normal na primeira vez: espere o código seguinte no app. |
| Código sempre inválido | Confira se o relógio do computador e do celular estão certos (automático). |
| Tela do túnel dá erro 502 / "Bad gateway" | O CRM (janela 1) não está ligado ou ainda está compilando. |
| Login ou botões respondem "Origem não permitida" | Ponha o endereço do túnel em `CRM_ALLOWED_ORIGINS` (ex. `CRM_ALLOWED_ORIGINS=https://palavras-aleatorias.trycloudflare.com`, sem barra no final) e reinicie o CRM. |
| `EADDRINUSE` ao iniciar | Já tem um CRM ligado em outra janela. Feche-a ou troque `PORT`. |
| Ao atualizar, o `git pull` reclama de `tsconfig.tsbuildinfo` | Rode `git checkout -- tsconfig.tsbuildinfo` e o `git pull` de novo. |

## Opcional: túnel com endereço fixo

O túnel nomeado dá um endereço que não muda (ex. `https://homolog.seudominio.com.br`). Também é
grátis, mas **exige um domínio seu** cadastrado no Cloudflare (conta gratuita).

1. Entre em https://dash.cloudflare.com, vá em **Networking → Tunnels** e clique em
   **Create a tunnel**. Dê o nome `crm-homolog`.
2. Na tela de instalação, escolha **Windows**. O comando mostrado termina com um texto enorme
   (começa com `eyJ`): esse é o **token**. Copie **só o token** e cole em
   `CLOUDFLARE_TUNNEL_TOKEN=` no `.env.homolog`. Não precisa rodar o comando de instalação de
   serviço (assim o túnel só liga quando você quiser). Trate o token como senha.
3. Na aba **Routes**, **Add route → Published application**: subdomínio `homolog`, seu domínio,
   e em **Service URL** coloque `http://127.0.0.1:3000`.
4. No `.env.homolog`, ponha também `CRM_ALLOWED_ORIGINS=https://homolog.seudominio.com.br`.
5. Ligue o CRM (passo 5) e rode `npm run homolog:tunel`. Com o token preenchido ele usa o túnel
   nomeado; para forçar o rápido, use `npm run homolog:tunel -- rapido`.

Proteção extra opcional: no Cloudflare, em **Zero Trust → Access**, dá para exigir que só e-mails
autorizados cheguem até a tela de login do endereço fixo.

## O que os scripts fazem (para quem revisa)

`scripts/homolog.mjs` lê só o `.env.homolog`, descarta variáveis do CRM herdadas do terminal,
valida as regras acima (`scripts/homolog-config.mjs`, testadas em
`tests/homolog-config.test.mjs`), compila e inicia com `NODE_ENV=production` (login com TOTP
obrigatório, cookie `Secure`, cabeçalhos de segurança). O túnel aponta para `127.0.0.1` porque no
Windows `localhost` pode ir para o IPv6, onde o CRM não escuta. `CRM_TRUST_PROXY=1` faz o limite
de tentativas de login valer por visitante, e não para todo mundo que passa pelo túnel. O token do
túnel nomeado vai só para o `cloudflared`, nunca para o processo do CRM.
