# Copiloto do Atendente — plano de integração

> Escopo desta etapa: especificar a integração incremental da fundação de IA com o CRM. Este documento não ativa o Copiloto, não altera o fluxo de envio do WhatsApp e não autoriza chamadas a provedores em produção.

## Decisões preservadas

- O Copiloto permanece desativado por padrão (`CRM_AI_ENABLED=false`).
- Ollama local é o provedor prioritário.
- Gemini só pode ser usado com opt-in explícito e chave configurada.
- A IA produz sugestões; o atendente decide se edita, copia ou envia.
- Nenhum texto gerado pode ser enviado automaticamente.
- Não persistir prompts, respostas ou conteúdo sensível em logs.
- Não introduzir Firebase/Firestore nem novo serviço pago.
- Não fazer deploy ou ativar cobrança nesta etapa.

## Sequência de implementação

### 1. Adaptador de entrada de mensagens

Integrar ao ponto já existente de recebimento de mensagens do Baileys, sem criar um segundo listener concorrente.

Requisitos:
- Ignorar mensagens enviadas pelo próprio número/instância.
- Ignorar eventos sem conversa identificável, mensagens de sistema e payloads inválidos.
- Normalizar o evento para o contrato interno já definido em `src/ai/contracts.ts`.
- Aplicar debounce por conversa usando o serviço existente.
- Não chamar o provedor quando `CRM_AI_ENABLED` estiver desativado.
- Tratar reconexões e eventos duplicados sem disparar gerações repetidas.

### 2. Serviço de aplicação e autorização

Criar uma camada de aplicação para solicitar sugestão, reutilizando `src/ai/service.ts`.

Requisitos obrigatórios:
- A autorização deve ocorrer no servidor em cada solicitação.
- Resolver a conversa no banco/armazenamento autoritativo e validar que o usuário autenticado tem acesso àquela conversa.
- Nunca confiar em `conversationId`, mensagens, papel, equipe ou histórico enviados pelo navegador como prova de autorização.
- Carregar o histórico permitido no servidor, aplicar os limites de contexto já definidos e remover dados desnecessários.
- Aplicar limite de concorrência por conversa e por usuário, timeout e cancelamento.
- Retornar erros genéricos ao cliente; detalhes técnicos ficam apenas em logs seguros, sem conteúdo da conversa.

### 3. Transporte HTTP / Socket.IO

Antes de escolher o ponto de integração, localizar e reutilizar o padrão de autenticação, autorização, validação e resposta já adotado no CRM.

Contrato lógico sugerido (os nomes finais das rotas/eventos devem seguir as convenções existentes):
- Solicitação: identificador da conversa e identificador da última mensagem como referência, nunca como fonte de conteúdo confiável.
- Resposta: identificador da conversa, identificador da solicitação, texto sugerido, provedor efetivamente usado e estado da geração.
- Cancelamento: identificador opaco da solicitação, validado contra o usuário e a conversa.
- Atualizações em tempo real devem ser emitidas somente para a sala/usuários autorizados daquela conversa.

Não criar canal público, não expor chave de provedor ao navegador e não transmitir histórico completo por Socket.IO.

### 4. Interface do atendente

Adicionar um painel discreto de sugestão associado à conversa ativa.

Ações permitidas:
- visualizar a sugestão;
- editar o texto antes de utilizá-lo;
- copiar para a área de transferência;
- inserir no campo de composição como rascunho, sem enviar;
- descartar e pedir nova sugestão;
- cancelar uma geração em andamento.

A interface deve:
- indicar quando a sugestão está sendo gerada;
- identificar quando o provedor em nuvem (Gemini) foi utilizado;
- limpar/invalidar resultado ao trocar de conversa;
- impedir que resposta atrasada de uma conversa anterior apareça na conversa atual;
- manter o botão normal de envio sob ação explícita do atendente.

### 5. Privacidade, segurança e resiliência

- Não registrar prompts, respostas, conteúdo de mensagens, tokens ou chaves.
- Não armazenar a sugestão por padrão; manter apenas em memória no cliente enquanto fizer sentido.
- Não enviar conteúdo à nuvem sem configuração explícita.
- Limitar tamanho de entrada e saída e rejeitar payloads malformados.
- Cancelar a geração ao trocar de conversa, desconectar ou perder autorização.
- Não permitir que falha do Copiloto interrompa o recebimento ou envio normal do WhatsApp.
- Usar mensagens de erro seguras, sem revelar stack traces, credenciais ou conteúdo privado.

## Testes de aceitação obrigatórios

### Autorização
- Sem sessão: solicitação negada.
- Agente sem acesso à conversa: negada.
- Supervisor/admin: acesso conforme as permissões reais já implementadas no CRM.
- Manipular o identificador da conversa no cliente não concede acesso.
- Histórico é carregado do servidor, nunca aceito integralmente do navegador.

### Fluxo de mensagens
- Mensagem recebida válida aciona no máximo uma geração após debounce.
- Mensagem enviada pela própria instância não aciona geração.
- Evento duplicado não cria resposta duplicada.
- Conversas diferentes não compartilham debounce, contexto ou resultado.

### Revisão humana
- A resposta do provedor nunca chama a rotina de envio do WhatsApp.
- Nenhum evento do Copiloto envia mensagem por Baileys.
- Copiar/inserir rascunho não envia.
- Apenas o botão/ação normal de envio já existente pode enviar, após ação explícita do atendente.

### Concorrência e ciclo de vida
- Cancelamento interrompe a geração quando suportado pelo adaptador.
- Trocar de conversa invalida a resposta anterior.
- Limites de concorrência e timeout são aplicados.
- Falha/timeout do provedor não afeta o atendimento normal.
- Copiloto desativado resulta em zero chamadas aos provedores.

### Provedores e privacidade
- Ollama é escolhido primeiro no modo automático.
- Gemini exige opt-in e chave configurada.
- A UI informa quando o conteúdo foi enviado ao Gemini.
- Logs e telemetria não contêm texto de mensagens, prompts ou respostas.

## Divisão recomendada em PRs pequenos

1. **Integração de backend:** listener existente, normalização, autorização por conversa, limites e testes sem UI.
2. **Transporte em tempo real:** eventos autenticados, isolamento por sala e cancelamento.
3. **Interface:** painel de sugestão, rascunho, copiar, descarte e estado de geração.
4. **Hardening:** testes de abuso, concorrência, privacidade, regressão de envio e documentação operacional.

Cada PR deve manter `CRM_AI_ENABLED=false` por padrão e passar pela suíte completa do CRM. Não fazer deploy nesta sequência sem autorização explícita.

## Critério de conclusão

A integração só estará pronta quando os testes demonstrarem isolamento entre conversas e usuários, ausência de envio automático, preservação do fluxo normal de atendimento e respeito ao opt-in de provedores. A documentação, por si só, não representa implementação funcional.
