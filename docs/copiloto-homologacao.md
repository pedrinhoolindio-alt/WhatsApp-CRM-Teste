# Homologação do Copiloto do Atendente

## Objetivo

Validar a disponibilidade do Ollama local e o fluxo do Copiloto antes de liberar o piloto. Esta etapa não faz deploy, não chama Gemini e não envia mensagens ao WhatsApp.

## Segurança padrão

- `CRM_AI_ENABLED=false`: o Copiloto permanece desligado.
- `CRM_AI_PROVIDER=ollama`: o provedor local é o único selecionado.
- `CRM_AI_GEMINI_ENABLED=false`: nenhuma chamada à nuvem.
- O diagnóstico consulta somente `GET /api/tags`; não chama `/api/chat` e não gera conteúdo.
- URLs fora do loopback são bloqueadas por padrão. Não exponha a porta 11434 à internet.
- Não habilite o Copiloto em produção durante a homologação.

## 1. Preparar o computador que executa o servidor do CRM

O Ollama precisa estar acessível **a partir do mesmo ambiente em que o processo Node do CRM roda**. Se o CRM estiver no Google AI Studio/Codespaces/remoto, `127.0.0.1` aponta para esse ambiente remoto, não para o Windows local.

No Windows, caso o Ollama já esteja instalado:

```powershell
ollama --version
ollama list
```

Se o modelo ainda não estiver instalado, a obtenção é manual e ocupa espaço em disco:

```powershell
ollama pull llama3.2:3b
```

Deixe o serviço Ollama em execução. Não é necessário instalar nada adicional se ele já estiver funcionando.

## 2. Executar o diagnóstico no ambiente do CRM

Com as dependências do projeto instaladas:

```bash
npm run copilot:diagnose
```

O comando informa:
- se o Ollama responde;
- se o modelo configurado está instalado;
- se o Copiloto e o Gemini continuam desligados;
- se a infraestrutura está pronta para o piloto.

Código de saída diferente de zero indica que o servidor/modelo local não está pronto. O comando não altera variáveis de ambiente.

## 3. Habilitação controlada (somente depois de aprovada a homologação)

Em ambiente local de desenvolvimento, e somente com autorização operacional:

```bash
CRM_AI_ENABLED=true
CRM_AI_PROVIDER=ollama
CRM_AI_GEMINI_ENABLED=false
```

Mantenha essas variáveis apenas no ambiente de desenvolvimento. Não grave segredos em arquivos versionados e não altere o padrão seguro do projeto.

## 4. Roteiro funcional

1. Receber mensagem de texto nova em uma conversa autorizada: aguardar o debounce e verificar a sugestão em tempo real.
2. Solicitar sugestão manual: confirmar retorno do endpoint autenticado.
3. Alternar rapidamente entre duas conversas: confirmar que uma sugestão atrasada não aparece na conversa errada.
4. Testar usuário sem acesso completo e conversa de prévia: confirmar que não recebem sugestões.
5. Usar a sugestão no campo de mensagem: revisar e editar; confirmar que nada é enviado até o atendente acionar o envio normal.

## 5. Critérios de aceite

- Ollama acessível e modelo configurado instalado.
- Testes automatizados de configuração, provedor, endpoint e fluxo em tempo real aprovados.
- Sem chamada ao Gemini.
- Sem envio automático.
- Sem exposição de histórico a usuário sem permissão.
- Ativação permanece desligada por padrão até a aprovação explícita do piloto.
