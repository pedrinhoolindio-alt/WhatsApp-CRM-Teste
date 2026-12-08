> **DESATIVADO (Issue #51).** O motor de campanhas (`src/campaigns/engine.ts`) usava Firestore,
> nunca esteve ligado ao servidor e foi removido. Este documento fica só como referência do
> desenho anterior; o motor será refeito sobre o armazenamento aprovado. As regras de envio
> reaproveitáveis estão em `src/domain/send-policy.ts`.

# Campanhas WhatsApp — API interna

Este módulo adiciona processamento de campanhas em segundo plano ao servidor existente. Ele reutiliza a conexão Baileys já inicializada pelo ConversaCRM e **não altera a interface React nem cria uma segunda conexão**.

## Pré-requisitos de infraestrutura

1. Criar/usar um banco Firestore no mesmo projeto Google Cloud.
2. Conceder à service account do Cloud Run a função `roles/datastore.user`.
3. Configurar as variáveis:
   - `FIRESTORE_PROJECT_ID`: ID do projeto Google Cloud.
   - `CRM_CAMPAIGNS_API_TOKEN`: segredo aleatório forte (mínimo recomendado: 32 bytes).
   - `CAMPAIGN_DAILY_LIMIT`: limite operacional diário (padrão 25).
   - `CAMPAIGN_SEND_INTERVAL_MS`: intervalo mínimo entre mensagens (padrão 90000; mínimo aceito 60000).
4. Manter o serviço Cloud Run protegido na infraestrutura. O token desta API é uma camada adicional, não substitui IAM/IAP.
5. Configurar o Cloud Run com CPU alocada durante todo o ciclo de vida da instância (CPU always allocated / no CPU throttling), pois o worker executa em segundo plano. Manter pelo menos uma instância mínima ativa (min instances = 1), ou executar o worker em um serviço dedicado sempre ativo.
6. Não usar disco local do Cloud Run para persistir campanhas ou filas.

O worker só inicia quando `FIRESTORE_PROJECT_ID` estiver definido. A campanha não deve ser iniciada em produção antes de validar o ambiente Firestore e testar com destinatários internos autorizados. Em ambiente local, configure Application Default Credentials do Google Cloud.

## Proteções ativas

- Só aceita destinatários com `consent: true` e `consentAt` em formato de data válido.
- Normaliza números brasileiros de 10/11 dígitos com o DDI 55.
- Deduplica destinatários dentro da campanha.
- Respeita a janela de segunda a sexta, 08:30–18:30, fuso `America/Fortaleza`.
- Limite diário global padrão de 25 mensagens e intervalo mínimo padrão de 90 segundos.
- Interrompe a fila quando o WhatsApp desconecta.
- Pausa uma campanha após três falhas consecutivas.
- Registra SAIR, PARAR, STOP, CANCELAR, REMOVER e solicitações equivalentes como opt-out e cancela pendências.
- Usa lock distribuído no Firestore para impedir workers concorrentes.
- Envios interrompidos em estado ambíguo viram `unknown`; não são reenviados automaticamente para evitar duplicidade.
- Não simula digitação, não faz rotação de números e não tenta contornar mecanismos antispam.

Essas medidas reduzem riscos operacionais, mas não garantem ausência de bloqueio. Baileys é uma integração não oficial e o WhatsApp pode restringir contas. Use apenas para contatos que deram consentimento específico e mantenha a frequência compatível com a expectativa dos destinatários.

## Autenticação das rotas

Todas as rotas abaixo exigem:

```http
Authorization: Bearer <CRM_CAMPAIGNS_API_TOKEN>
Content-Type: application/json
```

Se o token não estiver configurado, as rotas retornam HTTP 503.

## Criar campanha

`POST /api/campaigns`

```json
{
  "name": "Cursos de novembro",
  "message": "Olá {{nome}}, temos novidades sobre nossos cursos.",
  "cost": 1200,
  "recipients": [
    {
      "phone": "85999990000",
      "name": "Maria",
      "variables": { "empresa": "Empresa A" },
      "consent": true,
      "consentAt": "2026-11-13T12:00:00.000Z",
      "consentSource": "formulario_site"
    }
  ]
}
```

Variáveis disponíveis: `{{nome}}`, `{{telefone}}` e chaves enviadas em `variables`, por exemplo `{{empresa}}`.

A resposta informa quantos destinatários foram aceitos e quantos foram descartados por ausência de consentimento, telefone inválido ou opt-out. O processamento não ocorre dentro da requisição HTTP.

## Acompanhar KPIs

`GET /api/campaigns/:id/report`

Retorna:
- pendentes, em processamento, enviados, entregues, lidos, falhas e status desconhecido;
- taxa de entrega, leitura e resposta;
- contatos que responderam e texto da primeira resposta associada;
- descadastramentos;
- conversões, receita, ticket médio, custo por conversão e ROI quando o custo for informado;
- status individual de cada destinatário.

Entrega e leitura só são contabilizadas quando o Baileys fornecer os respectivos eventos. Ausência de confirmação não é tratada como leitura ou entrega.

## Controle da campanha

- `POST /api/campaigns/:id/pause`
- `POST /api/campaigns/:id/resume`
- `POST /api/campaigns/:id/cancel`

## Registrar conversão comercial

`POST /api/campaigns/:id/conversions`

```json
{
  "phone": "85999990000",
  "amount": 450,
  "product": "Curso profissionalizante",
  "outcome": "matricula",
  "notes": "Matrícula confirmada pelo atendimento"
}
```

O contato precisa pertencer à campanha. O registro é manual por API nesta primeira entrega; não existe integração automática com um sistema de vendas/matrículas.

## Limitações desta primeira etapa

- API de campanha somente; nenhuma tela, menu ou componente React foi adicionado.
- Entrada de destinatários por JSON; importador CSV/XLSX ainda não foi incluído.
- Disparo de texto; anexos de mídia ainda não foram incluídos.
- Conversão comercial registrada por API; integração automática com vendas/matrículas ainda não existe.
- Não há atribuição determinística se a mesma pessoa receber várias campanhas próximas; a resposta é associada à campanha mais recente com envio confirmado nos últimos 30 dias.
- A sessão `.baileys_auth` não é lida, apagada ou regravada pelo módulo; o envio usa o socket Baileys já existente.
