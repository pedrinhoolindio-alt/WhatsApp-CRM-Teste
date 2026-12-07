# Pendências que dependem da TI do Sesc

Nada abaixo foi pedido nem configurado. Esta lista é o que levar à TI. Enquanto não houver resposta, as etapas P2 a P5 do [plano](plano-de-prs.md) seguem sem depender do tenant.

## Bloqueio atual

| # | Pendência | Por quê | Bloqueia |
|---|---|---|---|
| T1 | Resolver `AADSTS50105`: atribuir os usuários (ou um grupo) ao aplicativo empresarial usado | O app está com "atribuição obrigatória" e o usuário não está atribuído. Não é falha do CRM; não deve ser contornado. | Todo teste real com o tenant |

## Identidade e Graph

| # | Pendência | Bloqueia |
|---|---|---|
| T2 | Autorizar o registro de um app "CRM Sesc" single tenant (ou registrar e repassar `tenantId`/`clientId`) | P6, P7 |
| T3 | Criar grupos e app roles `CRM.Admin`, `CRM.Supervisor`, `CRM.Agent` e atribuí-los | P6 |
| T4 | Consentimento de administrador para `Sites.Selected` (aplicativo) e concessão `write` só no site do CRM | P7 |
| T5 | Definir a credencial do app: identidade gerenciada, certificado ou segredo; onde fica guardada; política de rotação | P6, P7 |
| T6 | Políticas de Acesso Condicional que se aplicam (MFA, dispositivo gerenciado, localização) e se o servidor do CRM precisa de exceção de rede | P6 |

## SharePoint

| # | Pendência | Bloqueia |
|---|---|---|
| T7 | Site de **homologação** e site de produção do CRM, com proprietários | P7 |
| T8 | Permissão para criar as listas e a biblioteca (ou a TI cria a partir do nosso modelo) | P7 |
| T9 | Política de retenção, versionamento, lixeira e backup aplicável ao site | Produção |
| T10 | Limites e throttling observados no tenant; se há restrição de chamadas de app | P7 |

## Power Automate e Outlook

| # | Pendência | Bloqueia |
|---|---|---|
| T11 | Ambiente Power Automate a usar e quem administra | P10 |
| T12 | Licença com conectores premium (gatilho HTTP) | P10 |
| T13 | Política de DLP: HTTP, SharePoint e Office 365 Outlook no mesmo grupo | P10 |
| T14 | Conta de serviço ou caixa compartilhada dona da conexão Outlook; co-proprietários e continuidade | P10 |
| T15 | Se o gatilho HTTP pode exigir autenticação Entra ID (preferido) ou só SAS | P10 |

## Hospedagem, segurança e LGPD

| # | Pendência | Bloqueia |
|---|---|---|
| T16 | Onde o backend vai rodar (Azure, servidor do Sesc, outro) e o secret store disponível | P6 em diante |
| T17 | Volume esperado: contatos, mensagens/dia, anexos/mês, operadores simultâneos, campanhas | Prova de capacidade (P7) |
| T18 | Aprovação do encarregado de dados: finalidades, base legal, retenção, atendimento a titulares, resposta a incidente | Produção |
| T19 | Se, reprovada a prova de capacidade do SharePoint, Dataverse ou Azure SQL estão disponíveis no licenciamento | Plano B do ADR-001 |

## Decisões de negócio (Pedro / responsável comercial, não TI)

| # | Decisão |
|---|---|
| N1 | Opt-out de marketing bloqueia também respostas manuais de atendimento? Proposta: não bloqueia (`evaluateSend` já tem a opção `blockManualRepliesOnOptOut`). |
| N2 | Tempos de SLA definitivos por canal (os do guia de vendas são proposta). |
| N3 | Modelos de e-mail aprovados para o fluxo `email.send_requested`. |
