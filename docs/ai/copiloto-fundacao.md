# Copiloto do Atendente — fundação técnica

## Objetivo desta etapa

Criar a camada independente de provedores do Copiloto, sem alterar o fluxo de atendimento, a conexão Baileys, as rotas ou a interface. Esta etapa não envia mensagens e não faz chamadas de IA enquanto CRM_AI_ENABLED estiver desativado.

## Arquitetura

- src/ai/contracts.ts: contrato único de mensagens, requisições, provedores e sugestões.
- src/ai/config.ts: configuração validada por variáveis de ambiente.
- src/ai/providers/ollama.ts: adaptador local para a API HTTP do Ollama.
- src/ai/providers/gemini.ts: adaptador Gemini usando a chave somente no header HTTP.
- src/ai/service.ts: seleção de provedor e geração de sugestão.
- src/ai/debounce.ts: agrupamento de fragmentos por conversa, em memória.
- src/ai/prompt.ts: instruções do Copiloto; a saída é somente uma sugestão revisável.

## Seleção automática

No modo auto, o serviço tenta Ollama primeiro. Gemini só entra como fallback quando CRM_AI_GEMINI_ENABLED=true e GEMINI_API_KEY estão configurados. Isso evita enviar conteúdo de conversas para a nuvem sem opt-in explícito. O modo ollama usa somente o provedor local. O modo gemini exige a habilitação explícita da nuvem.

O padrão é seguro: Copiloto desligado, Ollama em 127.0.0.1:11434, modelo llama3.2:3b, Gemini desligado.

## Variáveis

| Variável | Padrão | Finalidade |
|---|---|---|
| CRM_AI_ENABLED | false | Liga/desliga o Copiloto |
| CRM_AI_PROVIDER | auto | auto, ollama ou gemini |
| CRM_AI_OLLAMA_URL | http://127.0.0.1:11434 | Endereço local do Ollama |
| CRM_AI_OLLAMA_MODEL | llama3.2:3b | Modelo local inicial |
| CRM_AI_OLLAMA_TIMEOUT_MS | 30000 | Timeout do Ollama |
| CRM_AI_GEMINI_ENABLED | false | Opt-in para enviar contexto ao Gemini |
| GEMINI_API_KEY | vazio | Chave secreta do Gemini |
| CRM_AI_GEMINI_MODEL | gemini-2.5-flash-lite | Modelo Gemini configurado |
| CRM_AI_GEMINI_TIMEOUT_MS | 30000 | Timeout do Gemini |
| CRM_AI_DEBOUNCE_MS | 1200 | Espera após o último fragmento |
| CRM_AI_DEBOUNCE_MAX_MS | 5000 | Espera máxima desde o primeiro fragmento |

## Privacidade e segurança

- O Gemini fica desabilitado por padrão e requer opt-in explícito além da chave.
- O adaptador não coloca a chave na URL.
- O contexto é limitado às últimas 20 mensagens, com até 4.000 caracteres por mensagem.
- Não há persistência de prompts ou respostas nem logs de conteúdo.
- O serviço retorna uma sugestão; não existe integração com a rota de envio do WhatsApp.
- A camada não acessa banco, arquivos de sessão, contatos ou dados fora do contexto recebido.
- O debounce mantém lotes temporários em memória e os separa por conversa.

## Fora do escopo desta PR

- Inicialização do Ollama ou instalação/baixamento de modelos.
- Cadastro de chave Gemini ou ativação de cobrança.
- Integração com eventos Baileys, rotas autenticadas ou Socket.IO.
- Tela do Copiloto e ação humana de copiar/aplicar a sugestão.
- Histórico persistente de sugestões, métricas ou avaliação de qualidade.
- Envio automático de mensagens.

## Próxima etapa

Integrar o serviço a um endpoint autenticado e a um botão/área de sugestão na conversa, com autorização por conversa, debounce dos eventos recebidos e testes que provem que nenhuma resposta é enviada sem ação humana.
