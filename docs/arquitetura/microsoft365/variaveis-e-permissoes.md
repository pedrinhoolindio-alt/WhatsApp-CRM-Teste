# Variáveis de ambiente e permissões necessárias

Regra geral: **segredos existem só no backend**, carregados do cofre/secret store do host. Nunca no repositório, no bundle do frontend (`VITE_*`), em logs ou em mensagens de erro. O modelo sem segredos está em [`.env.example`](../../../.env.example).

## 1. Variáveis

### Já existentes (sistema atual, continuam valendo até a P12)

| Variável | Uso | Segredo? |
|---|---|---|
| `NODE_ENV`, `PORT` | Execução | Não |
| `CRM_DEV_AUTH_BYPASS` | Bypass de login só em desenvolvimento (recusado em produção) | Não |
| `CRM_DATA_DIR`, `CRM_MEDIA_DIR`, `WHATSAPP_AUTH_DIR` | Diretórios locais de dados, anexos e sessão Baileys | Não (o conteúdo de `WHATSAPP_AUTH_DIR` é segredo) |
| `WHATSAPP_MAX_INCOMING_MEDIA_MB` | Limite de anexo recebido | Não |
| `CRM_ADMIN_EMAIL`, `CRM_ADMIN_NAME`, `CRM_ADMIN_PASSWORD` | Bootstrap do primeiro admin local | `CRM_ADMIN_PASSWORD` sim |
| `CRM_LEGACY_AUTH_PATH` | Migração do `crm-auth.json` antigo | Não |
| `FIREBASE_PROJECT_ID`, `GOOGLE_CLOUD_PROJECT`, `GCLOUD_PROJECT`, `FIRESTORE_DATABASE_ID`, `FIRESTORE_PROJECT_ID` | Alvo do Firestore | Não |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Credencial do Firestore | **Sim** |
| `AUTHORIZED_SERVICE_ACCOUNT_EMAIL` | Só texto de log | Não |
| `CAMPAIGN_DAILY_LIMIT`, `CAMPAIGN_SEND_INTERVAL_MS` | Motor de campanhas (não ligado) | Não |

### Novas (introduzidas pelo PR M365-P1, ainda não usadas pelo servidor)

| Variável | Uso | Segredo? |
|---|---|---|
| `CRM_STORAGE_BACKEND` | `legacy` (padrão) ou `microsoft365`. Valor desconhecido é recusado. | Não |
| `M365_TENANT_ID` | GUID do tenant do Sesc | Não |
| `M365_CLIENT_ID` | GUID do app registration do CRM | Não |
| `M365_AUTH_MODE` | `managed_identity` (preferido se hospedado no Azure), `certificate` (preferido fora do Azure) ou `client_secret` (último recurso) | Não |
| `M365_CLIENT_CERT_PATH` | Caminho do certificado no host (montado pelo secret store) | O arquivo é segredo |
| `M365_CLIENT_SECRET` | Só com `client_secret`; recusado se sobrar em outro modo | **Sim** |
| `M365_SHAREPOINT_SITE_ID` | Id do site no Graph: `<host>.sharepoint.com,<guid>,<guid>` | Não |
| `M365_REDIRECT_URI` | Callback do login (https; http só em localhost) | Não |

### Planejadas (PRs futuros)

| Variável | PR | Uso | Segredo? |
|---|---|---|---|
| `CRM_DEFAULT_ORGANIZATION_ID` | P2 | Organização do adaptador legado (sistema atual é de organização única) | Não |
| `M365_ROLE_ADMIN`, `M365_ROLE_SUPERVISOR`, `M365_ROLE_AGENT` | P6 | Nomes dos app roles; padrão `CRM.Admin`, `CRM.Supervisor`, `CRM.Agent` | Não |
| `PA_FLOW_NEW_LEAD_URL`, `PA_FLOW_SLA_URL`, `PA_FLOW_EMAIL_URL`, `PA_FLOW_FAILURE_URL` | P10 | URLs dos gatilhos HTTP. Com OAuth, a URL não carrega assinatura. **Se a TI só liberar URL com SAS (`sig=`), a URL inteira vira segredo.** | Depende |
| `PA_CALLBACK_ALLOWED_CLIENT_IDS` | P10 | Ids de aplicativo autorizados a chamar o callback do CRM | Não |

## 2. Permissões no tenant (menor privilégio)

### App registration "CRM Sesc" (single tenant)

| Item | Pedido | Motivo |
|---|---|---|
| Tipo | Single tenant, plataforma Web, redirect URI do CRM | Só contas do Sesc. |
| Login (delegado) | `openid`, `profile`, `email`, `User.Read` | Identificar o operador. Nada além disso. |
| App roles | `CRM.Admin`, `CRM.Supervisor`, `CRM.Agent` atribuídos a **grupos** | Papel vem do token; gestão de acesso fica na TI. |
| "Atribuição obrigatória" | Ligada | É o que gera o `AADSTS50105` hoje: o usuário precisa estar atribuído ao app (direto ou via grupo). Isso é desejado; a correção é atribuir, não desligar. |
| Graph (aplicativo) | `Sites.Selected` com consentimento de administrador | Sem acesso a nenhum site até a concessão explícita. |
| Concessão no site | `write` somente no site do CRM (`POST /sites/{site-id}/permissions`, feita por administrador) | Isola o CRM do restante do tenant. Alternativa ainda mais restrita, se a TI preferir: `Lists.SelectedOperations.Selected` por lista. |
| **Não pedir** | `Sites.ReadWrite.All`, `Files.ReadWrite.All`, `Mail.Send` de aplicativo, `Directory.*` | Acesso amplo demais. E-mail sai pelo Power Automate. |
| Credencial | Identidade gerenciada (Azure) ou certificado com validade curta e rotação; segredo só se a TI exigir | Certificado não trafega na chamada como o segredo. |

### SharePoint

- Site dedicado ao CRM, com permissões exclusivas (sem herança de sites amplos).
- Compartilhamento externo e links "qualquer pessoa" desligados no site.
- Controle de versão ligado nas listas e na biblioteca; rótulo de retenção definido com a governança.
- Colunas indexadas criadas **antes** de carregar dados (limite de 5.000 itens para consultas não indexadas).

### Power Automate

- Ambiente definido pela TI (preferencialmente dedicado ao CRM).
- Licença com conectores premium (o gatilho "Quando uma solicitação HTTP for recebida" é premium).
- Gatilho com autenticação Entra ID ("usuários específicos do meu locatário"), restrito ao app do CRM, em vez de URL com SAS.
- Política de DLP permitindo HTTP, SharePoint e Office 365 Outlook no mesmo grupo de dados.
- Conexão Outlook em conta de serviço ou caixa compartilhada institucional, com co-proprietários definidos.

## 3. Sessões e tokens

- Sessão do CRM continua como hoje: token aleatório no cookie `HttpOnly`, só o hash no armazenamento, expiração de 12 h, logout apaga a sessão.
- Tokens do Entra ID e do Graph nunca vão para o navegador. Token de aplicativo fica em cache só em memória do backend.
- Refresh token delegado não é necessário (o backend usa token de aplicativo para o Graph). Se a TI exigir acesso delegado, ele fica cifrado no servidor.
- Cookie `Secure` em produção, `SameSite=Lax`, e proteção CSRF nas rotas de mutação antes de habilitar o login Entra ID (P6).
