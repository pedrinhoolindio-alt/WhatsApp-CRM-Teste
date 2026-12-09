# Homologação do Copiloto do Atendente

## Objetivo

Validar interface, autenticação, permissões, troca de conversas e revisão humana sem instalar modelo local, usar serviço de IA externo ou enviar mensagens automaticamente.

## Modo de demonstração sem IA

O modo demo retorna uma frase fixa e identificada na interface como **Demonstração (sem IA)**. Ele não consulta Ollama, não chama Gemini e não usa o conteúdo da conversa para compor a resposta. O endpoint continua exigindo autenticação e acesso completo à conversa.

Ative somente em ambiente de desenvolvimento/homologação controlado:

```bash
CRM_AI_ENABLED=true
CRM_AI_DEMO_MODE=true
CRM_AI_GEMINI_ENABLED=false
CRM_AI_PROVIDER=ollama
```

O modo demo tem precedência sobre qualquer provedor: mesmo que Ollama ou Gemini estejam configurados, eles não são chamados. Para desligar:

```bash
CRM_AI_ENABLED=false
CRM_AI_DEMO_MODE=false
```

Não habilite em produção para atendimento real. A frase fixa não é uma resposta inteligente e não deve ser enviada a clientes.

## Roteiro de teste

1. Inicie o CRM no ambiente de desenvolvimento com as variáveis acima.
2. Entre com uma conta autorizada e abra uma conversa de teste, preferencialmente sem dados pessoais reais.
3. Clique em **Gerar sugestão**. Deve aparecer a resposta fixa com o rótulo **Demonstração (sem IA)**.
4. Clique em **Copiar** e confirme a cópia.
5. Clique em **Revisar no campo de mensagem**. O texto deve ir ao composer, sem ser enviado.
6. Edite ou apague o texto. Só o botão normal de envio do atendente pode enviar mensagem.
7. Descarte a sugestão e gere novamente.
8. Troque para outra conversa: a sugestão anterior não pode permanecer visível.
9. Abra uma conversa de prévia/fila ou uma conversa sem texto: a geração deve ficar indisponível.
10. Teste uma conta sem acesso à conversa: o servidor deve responder 404 e não gerar sugestão.

## Segurança e limites

- O modo demo não é IA, não interpreta contexto e não deve ser avaliado como qualidade de resposta.
- Nenhum conteúdo de mensagem é transmitido para terceiros pelo modo demo.
- Nenhuma chamada a Ollama ou Gemini ocorre durante a geração demo.
- Nenhuma mensagem é enviada automaticamente.
- O endpoint mantém autorização no servidor e limite de solicitações.
- O modo demo é opt-in e não altera os padrões seguros do projeto.

## Homologação de IA real (etapa futura)

A ativação de um provedor real exige decisão separada. Ollama depende de instalação e disponibilidade no ambiente que executa o CRM. Gemini exige opt-in explícito, chave e avaliação de privacidade/cota. Nenhum dos dois é necessário para concluir os testes de interface e segurança do modo demo.


## Homologação hospedada com autenticação real

Para uma instância isolada de homologação em hospedagem, configure `NODE_ENV=production`, `CRM_HOMOLOGATION_MODE=true`, `CRM_AI_ENABLED=true`, `CRM_AI_DEMO_MODE=true` e `CRM_AI_GEMINI_ENABLED=false`. O modo de homologação bloqueia a inicialização e a reconexão automática do Baileys; credenciais antigas não são carregadas. O login real do proprietário continua obrigatório: configure `CRM_OWNER_EMAIL`, `CRM_OWNER_NAME`, `CRM_OWNER_PASSWORD_HASH` e `CRM_OWNER_TOTP_SECRET`. Nunca use `CRM_DEV_AUTH_BYPASS` em hospedagem pública. O modo demo continua determinístico, sem provedor externo, sem histórico e sem envio automático.
