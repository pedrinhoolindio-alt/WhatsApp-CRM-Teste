# Contratos dos futuros fluxos Power Automate

Status: desenho. **Nenhum fluxo foi criado no tenant.** Criação só com autorização e conexão institucional válida (ver [pendências](pendencias-ti-sesc.md)).

## 1. Regras comuns

- **Direção.** O CRM publica eventos numa outbox persistida e os entrega ao gatilho HTTP do fluxo. O fluxo responde `202 Accepted` assim que valida o evento. Resultados voltam por callback.
- **Autenticação.** CRM → fluxo: token do app do CRM (gatilho com autenticação Entra ID). Fluxo → CRM: conector "HTTP com Microsoft Entra ID" ou, se a TI não liberar, cabeçalho HMAC com segredo guardado no backend e no cofre do ambiente Power Automate.
- **Idempotência.** Todo evento tem `eventId` (UUID). O fluxo registra `eventId` numa lista com coluna de valor único antes de agir; se já existir, encerra sem repetir. O CRM reenvia com backoff exponencial até 24 h e depois marca o evento como falho e avisa (evento `ops.failure`).
- **Minimização.** O evento leva só o necessário. Conteúdo de mensagem do WhatsApp nunca vai para o fluxo. Sempre que possível, leva link para o registro no CRM em vez do dado pessoal.
- **Opt-out.** Qualquer e-mail para lead passa antes por `evaluateSend(kind: 'automation')` no CRM. O fluxo não decide consentimento.
- **Versão.** `schemaVersion` muda quando um campo obrigatório muda; o fluxo recusa versão desconhecida com `400`.

### Envelope

```json
{
  "schemaVersion": 1,
  "eventId": "8f0c1c3e-2b1a-4c55-9a43-1d1f0b6f2a10",
  "eventType": "lead.created",
  "occurredAt": "2026-12-07T13:00:00.000Z",
  "organizationId": "senac-ce",
  "correlationId": "req-1234",
  "data": {}
}
```

## 2. Fluxos

### 2.1 `lead.created`: notificação de novo lead

| Campo de `data` | Tipo | Observação |
|---|---|---|
| `leadId` | string | Id no CRM |
| `channel` | `whatsapp` \| `landing_page` \| `instagram` \| `form` \| `event` \| `phone` \| `walk_in` | Origem |
| `campaignId` | string \| null | |
| `course` | string \| null | Curso de interesse, se informado |
| `assignedTeamId` | string \| null | |
| `crmUrl` | string | Link interno para o lead |
| `slaDueAt` | string (ISO) \| null | Prazo do primeiro contato, conforme SLA configurado (os tempos do guia de vendas ainda são proposta) |

Ação do fluxo: e-mail ou mensagem do Teams para a equipe responsável. Sem nome completo nem telefone no corpo; o operador abre o link.

### 2.2 `sla.warning` e `sla.breached`: alertas de SLA

| Campo | Tipo |
|---|---|
| `leadId`, `crmUrl` | string |
| `slaType` | `first_response` \| `follow_up` \| `abandoned_application` |
| `dueAt` | ISO |
| `minutesOverdue` | number (só em `breached`) |
| `assignedTo` | id do operador \| null |
| `escalateTo` | `supervisor` \| `team` |

O CRM calcula o SLA; o fluxo só notifica. Um alerta por `(leadId, slaType, dueAt)`: essa tupla compõe a chave de idempotência.

### 2.3 `email.send_requested`: envio pela conexão institucional

| Campo | Tipo | Observação |
|---|---|---|
| `messageId` | string | Chave de idempotência do envio (o CRM não reenvia o mesmo `messageId`) |
| `to` | string (e-mail) | Um destinatário por evento |
| `templateId` | string | Modelo **aprovado**; texto livre não é aceito |
| `variables` | objeto string→string | Só variáveis previstas no modelo |
| `replyTo` | string \| null | Caixa institucional |
| `consentCheckedAt` | ISO | Momento em que o CRM rodou `evaluateSend` |

Callback `email.send_result` para `POST /api/integrations/power-automate/callbacks`:

```json
{ "schemaVersion": 1, "eventId": "<novo>", "eventType": "email.send_result", "occurredAt": "...", "organizationId": "senac-ce",
  "data": { "messageId": "<o mesmo>", "status": "sent", "error": null } }
```

`status`: `sent` \| `failed` \| `rejected_template` \| `rejected_dlp`. O CRM grava o resultado, audita e não reenvia automaticamente em `rejected_*`.

### 2.4 `ops.failure`: falhas e pendências operacionais

| Campo | Tipo |
|---|---|
| `component` | `whatsapp` \| `graph` \| `campaign_worker` \| `outbox` \| `sync` |
| `severity` | `warning` \| `critical` |
| `code` | string curto (ex.: `WHATSAPP_DISCONNECTED`, `GRAPH_THROTTLED`, `CAMPAIGN_PAUSED_ERRORS`, `OUTBOX_DEAD_LETTER`) |
| `summary` | texto sem dado pessoal |
| `firstSeenAt`, `count` | ISO, number |

Ação: e-mail para a caixa do suporte/TI definida pelo Sesc. Agrupamento por `(component, code)` em janela de 30 min para não inundar a caixa.

## 3. Endpoint de callback do CRM (P10)

- `POST /api/integrations/power-automate/callbacks`, fora do cookie de sessão.
- Autenticação obrigatória (token Entra ID de cliente listado em `PA_CALLBACK_ALLOWED_CLIENT_IDS` ou HMAC), corpo até 64 KB, `eventId` deduplicado em `IdempotencyStore`.
- Resposta `200` também para duplicata (o fluxo não deve tentar de novo), `401` sem autenticação, `400` para esquema inválido.
