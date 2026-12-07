# Arquitetura proposta: CRM sobre Microsoft 365 institucional

Status: proposta. A escolha de SharePoint Lists para dados operacionais continua **condicionada à prova de capacidade** (P7). Se a prova falhar, a alternativa a avaliar com a TI é Dataverse ou Azure SQL, atrás das mesmas interfaces.

## 1. Diagrama

```mermaid
flowchart LR
  subgraph Navegador["Navegador do operador"]
    SPA["SPA React<br/>(sem segredo, sem token do Graph)"]
  end

  subgraph Backend["Backend Node/Express (único dono de segredos)"]
    AUTH["Autenticação<br/>OIDC Entra ID + sessão HttpOnly"]
    CTX["Contexto do ator<br/>organizationId + papel (servidor)"]
    DOM["Regras de negócio<br/>src/domain (envio, opt-out, autorização)"]
    REPO["Interfaces de repositório<br/>src/persistence"]
    LEG["Adaptador legado<br/>Firestore + JSON + memória"]
    M365["Adaptador Microsoft 365<br/>cliente Graph (ETag, 429, paginação)"]
    OUTBOX["Outbox de eventos<br/>(idempotente)"]
    AUDIT["Auditoria"]
    WA["Conector WhatsApp (Baileys)<br/>sessão em secret store do host"]
  end

  subgraph Tenant["Tenant Microsoft 365 do Sesc"]
    ENTRA["Microsoft Entra ID<br/>app registration + app roles"]
    GRAPH["Microsoft Graph"]
    LISTS["SharePoint Lists<br/>(dados operacionais, após prova)"]
    LIB["Biblioteca SharePoint<br/>CRM-Anexos"]
    PA["Power Automate<br/>gatilho HTTP com OAuth"]
    OUTLOOK["Outlook institucional<br/>(conexão do fluxo)"]
  end

  SPA -- "cookie de sessão" --> AUTH
  AUTH -- "authorization code + PKCE" --> ENTRA
  AUTH --> CTX --> DOM --> REPO
  REPO --> LEG
  REPO -. "quando CRM_STORAGE_BACKEND=microsoft365" .-> M365
  M365 -- "token de aplicativo<br/>Sites.Selected" --> GRAPH
  GRAPH --> LISTS
  GRAPH --> LIB
  DOM --> AUDIT --> REPO
  DOM --> OUTBOX -- "evento assinado<br/>eventId idempotente" --> PA
  PA --> OUTLOOK
  PA -- "callback autenticado" --> Backend
  WA --> DOM
```

## 2. Responsabilidades

| Componente | Responsabilidade | O que não faz |
|---|---|---|
| SPA | Interface. Recebe só dados autorizados do backend. | Não guarda token Microsoft, não chama o Graph, não decide organização ou papel. |
| Autenticação | Login institucional via Entra ID (authorization code + PKCE, MSAL Node). Valida issuer, audience, tenant e assinatura. Cria sessão própria com cookie `HttpOnly; Secure; SameSite=Lax`, como já é hoje. | Não guarda senha. Não aceita `organizationId` ou papel vindos do frontend. |
| Contexto do ator | Monta `ActorContext` a partir da sessão: usuário, papel (app role do Entra ID) e organização. | — |
| Regras de negócio (`src/domain`) | Envio (`evaluateSend`), opt-out, consentimento, janela, autorização. | Não conhece Firestore nem Graph. |
| Repositórios (`src/persistence`) | Contrato único de persistência; toda chamada é por organização, paginada e com controle de versão. | — |
| Adaptador legado | Mantém o comportamento atual enquanto o M365 não estiver pronto. | Não é removido antes do aceite da migração. |
| Adaptador Microsoft 365 | Graph com token de aplicativo, `If-Match` com ETag, retry respeitando `Retry-After`, paginação por `@odata.nextLink`. | Não usa permissão ampla de tenant. Não simula sucesso quando o tenant não responde. |
| Outbox | Guarda eventos para o Power Automate e reenvia com backoff. Cada evento tem `eventId` único. | Não usa e-mail como fila. |
| Power Automate | Processos assíncronos: notificações, SLA, e-mail institucional, falhas. | Não é usado como API síncrona da interface. |
| Auditoria | Registra ator, ação, entidade, resultado e correlação. | Não grava conteúdo de mensagem, senha, token ou documento pessoal. |

## 3. Fluxos principais

**Login.** SPA → `/api/auth/microsoft/start` → Entra ID → `/api/auth/microsoft/callback` → backend valida o token de ID, busca o usuário por `oid` (`UserRepository.findByExternalId`), lê o papel nos app roles e cria a sessão. Se o Entra ID responder `AADSTS50105`, o CRM mostra "seu usuário não tem acesso a este aplicativo; peça à TI" e não tenta outro caminho.

**Mensagem recebida (WhatsApp).** Baileys → `MessageRepository.append` (idempotente pelo id do WhatsApp) → se `isOptOutMessage`, grava opt-out e cancela pendências → evento `lead.created` na outbox quando for contato novo.

**Envio (manual, automação ou campanha).** Rota → `evaluateSend` (opt-out, consentimento, janela, duplicidade) → canal → grava resultado e auditoria. A mesma função vale para todas as rotas.

**Campanha.** Worker → `CampaignRepository.claimNextRecipient` (claim por item com ETag + lease) → `evaluateSend` → envio → `completeRecipient` pelo dono do lease. Estado incerto vira `unknown` e exige revisão humana, como hoje.

## 4. Mapeamento para o tenant

| Interface | Destino no M365 | Observação |
|---|---|---|
| `UserRepository` | Lista `CRM_Users` (sem senha) + app roles do Entra ID | Papel vem do token; a lista guarda perfil operacional. |
| `SessionRepository` | Lista `CRM_Sessions` ou armazenamento do host | Decidir na P6: sessões têm escrita frequente; pode ficar fora do SharePoint. |
| `ContactRepository`, `ConversationRepository`, `MessageRepository` | Listas `CRM_Contacts`, `CRM_Conversations`, `CRM_Messages` | Colunas indexadas: telefone, organização, responsável, status, data. |
| `OptOutRepository` | Lista `CRM_OptOuts` (chave = hash do telefone) | Por organização. |
| `CampaignRepository` | Listas `CRM_Campaigns`, `CRM_CampaignRecipients` | Só após prova de concorrência (risco M1). |
| `AttachmentStore` | Biblioteca `CRM-Anexos` | Download sempre pelo backend; sem links de compartilhamento. |
| `AuditLog` | Lista `CRM_AuditEvents` | Somente inclusão; retenção definida com a governança. |
| `IdempotencyStore` | Lista `CRM_Idempotency` com coluna única | Coluna com "valores exclusivos" impõe unicidade no SharePoint. |

O detalhamento de colunas está na proposta do PR #44.
