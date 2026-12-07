# Plano de implementação em PRs pequenos

Regras de todos os PRs: branch própria, CI verde (tipos, build dev/prod, testes), revisão do ChatGPT no PR, merge só pelo Pedro. Nenhum PR faz deploy, apaga Firebase ou migra dados reais. Cada PR que mexe em comportamento de produção atualiza os testes de caracterização no mesmo PR.

| PR | Conteúdo | Depende de | Precisa da TI? | Critério de aceite |
|---|---|---|---|---|
| **M365-P0** (este) | Diagnóstico, arquitetura, plano, variáveis/permissões, contratos Power Automate, pendências, ADR-001 | — | Não | Revisão do ChatGPT e aprovação do Pedro do ADR-001 |
| **M365-P1** | Interfaces de repositório, regras de domínio (`evaluateSend`, autorização), validador de config M365, implementação de referência em memória, suíte de contrato, teste de inventário Firebase | — | Não | `npm test` verde; `server.ts` e `auth.ts` intocados |
| **M365-P2** | Adaptador legado atrás das interfaces (Firestore + JSON + memória), com organização fixa `CRM_DEFAULT_ORGANIZATION_ID`; inclui a antiga F1.2 (falha do Firestore responde 503 sem derrubar o processo) | P1 | Não | Suíte de contrato roda contra o adaptador legado (partes Firestore com emulador no CI, se aprovado); testes de caracterização inalterados |
| **M365-P3** | Contexto de organização no servidor + auditoria (login, transferência, edição de contato, conexão do WhatsApp) + logger com redação | P2 | Não | Testes de isolamento: organização B não lê nem altera dados de A mesmo enviando o id; eventos de auditoria consultáveis pelo admin |
| **M365-P4** | Rotas usam os repositórios; `evaluateSend` em **todas** as rotas de envio (texto, mídia, campanha); idempotência de envio | P3 | Não | Teste: contato com opt-out não recebe campanha/automação por nenhuma rota; reenvio com a mesma chave não duplica |
| **M365-P5** | Etapa do Kanban persistida no servidor (`pipelineStage`), com importação única do `localStorage` | P4 | Não | Dois navegadores veem a mesma etapa; teste de conflito de versão |
| **M365-P6** | Login Entra ID (OIDC + PKCE, MSAL Node) atrás de flag, convivendo com o login local; app roles → papéis | P3 | **Sim**: app registration, atribuição de usuários (resolve `AADSTS50105`) | Login real em homologação com usuário atribuído; testes com tokens assinados por chave de teste local (não simula o tenant) |
| **M365-P7** | Cliente Graph (token de app, retry 429, ETag, paginação) + adaptador SharePoint para contatos, conversas e mensagens + **prova de capacidade** com dados sintéticos | P2 | **Sim**: site de homologação, `Sites.Selected` concedido | Suíte de contrato verde contra o site de homologação; relatório de latência, throttling e volume |
| **M365-P8** | `AttachmentStore` na biblioteca SharePoint | P7 | Sim | Upload/download só pelo backend; hash confere; sem link público |
| **M365-P9** | Motor de campanhas sobre `CampaignRepository` (remove Firestore direto de `engine.ts`) | P4, P7 | Sim, para o adaptador M365 | Teste de claim concorrente contra o site de homologação; opt-out cancela pendências |
| **M365-P10** | Outbox + chamada dos fluxos Power Automate + endpoint de callback | P3 | **Sim**: ambiente, licença premium, conta institucional da conexão | Fluxos de homologação recebem eventos de teste; reenvio não duplica e-mail |
| **M365-P11** | Scripts de migração (dry-run, idempotentes, com relatório de contagem e hash) | P7, P8 | Sim | Execução só com dados sintéticos; dados reais exigem autorização explícita |
| **M365-P12** | Retirada do Firebase (dependência, configs, regras, variáveis) | aceite da migração | Sim | Nenhum import Firebase (o teste de inventário passa a esperar lista vazia) |

## Relação com o plano da Fase 1 (relatório da Fase 0)

| Tarefa F1 | Situação |
|---|---|
| F1.1 bypass | Concluída (`b541309`). |
| F1.2 falha do Firestore | Continua necessária enquanto o legado roda; entra na P2. |
| F1.3 rate limit e CORS | Continua válida, independente do armazenamento. |
| F1.4 dividir `server.ts` | Continua válida; facilita a P4. |
| F1.5 / F1.6 PostgreSQL | **Substituídas pelo ADR-001** (Microsoft 365). |
| F1.7 contexto de organização | Vira a P3. |
| F1.8 migrar contatos/atribuições/conversas | Vira P4 (legado) + P7 (SharePoint). |
| F1.9 auditoria | Vira parte da P3. |

## Próximo passo recomendado

Revisar e aprovar P0 e P1. Em paralelo, enviar à TI do Sesc a lista de [pendências](pendencias-ti-sesc.md). As etapas P2 a P5 não dependem da TI e podem avançar enquanto o acesso institucional está bloqueado.
