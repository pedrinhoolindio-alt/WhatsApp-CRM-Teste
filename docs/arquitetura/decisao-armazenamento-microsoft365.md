# Decisão arquitetural — migração de persistência para Microsoft 365

**Status:** proposta para revisão — não aprovada para implementação  
**Escopo:** arquitetura e plano de migração do CRM  
**Base analisada:** `main` após o merge do PR #43 (`b541309`)  
**Premissa confirmada pelo responsável:** usar o ambiente Microsoft 365 institucional já utilizado pelo Sesc; os fluxos de e-mail/automação serão executados pela conexão institucional do Sesc.

## 1. Decisão proposta

Retirar Firebase/Firestore da arquitetura-alvo e adotar os serviços Microsoft 365 institucionais, com responsabilidades separadas:

- **SharePoint Lists:** registros operacionais estruturados do CRM no piloto, sujeitos a validação de volume, concorrência e limites do tenant.
- **Bibliotecas de documentos do SharePoint:** anexos, documentos e arquivos do CRM, com permissões e metadados.
- **Excel Online:** importação controlada, exportações, análises e relatórios; não será o repositório transacional principal.
- **Power Automate + Outlook institucional do Sesc:** notificações, envio/recebimento de e-mails e automações de negócio que façam sentido. A conexão do fluxo pertence à conta institucional autorizada, não a uma credencial pessoal embutida no código.
- **Microsoft Entra ID:** autenticação institucional (SSO) e identidade dos operadores, preferencialmente substituindo o cadastro de senha local do CRM.
- **Microsoft Graph:** API usada pelo backend para operações necessárias em SharePoint/OneDrive. O navegador não recebe segredo, certificado ou token de aplicação.

A proposta não pressupõe que Power Automate seja usado como API síncrona para cada leitura/gravação da interface. O backend deve conversar diretamente com Microsoft Graph para operações interativas; Power Automate fica para eventos e processos assíncronos.

## 2. Inventário observado no código atual

A revisão do código e do documento de comportamento atual identificou persistência fragmentada:

| Domínio | Implementação atual observada | Destino proposto |
|---|---|---|
| Usuários e sessões | Firestore Admin SDK em `src/auth.ts` (`crm_users`, `crm_sessions`); senha local com scrypt | Entra ID para identidade; autorização por grupos/app roles; sessão segura do backend |
| Campanhas | `src/campaigns/engine.ts` usa Firestore diretamente para campanhas, destinatários, opt-outs, conversões, índices de mensagem, status pendentes, contadores e lock do worker | SharePoint Lists somente após prova de capacidade e desenho de concorrência; fila de envio precisa de idempotência e claim seguro |
| Conversas e mensagens | `Map` em memória no `server.ts`; perde dados no reinício | SharePoint Lists no piloto para conversas e mensagens, com paginação/arquivamento; validar volume e retenção antes de produção |
| Contatos | `data/contacts.json` | Lista SharePoint de contatos |
| Atribuições/status | `data/conversation-assignments.json` | Campos/lista SharePoint com controle de versão |
| Anexos WhatsApp | `data/media/` e `media-index.json` locais | Biblioteca SharePoint, metadados e links internos com autorização |
| Sessão Baileys | `.baileys_auth/` local | Continua sendo segredo operacional do conector WhatsApp; armazenamento persistente e criptografado no host/secret store. Não mover para Excel |
| Etapa Kanban | `localStorage` por navegador | Campo persistido no registro SharePoint, compartilhado entre operadores |
| Configuração Firebase | `firebase-applet-config.json`, `firebase-blueprint.json`, `firestore.rules` | Remover após migração e verificação de que não há dependências remanescentes |

**Nota importante:** o relatório de comportamento atual registra que as rotas de campanhas ainda não estão conectadas ao servidor. Mesmo assim, o motor de campanhas já contém dependência direta do Firestore e precisa entrar no inventário de migração antes de ser habilitado.

## 3. Modelo inicial de dados no SharePoint

Criar as listas em um site institucional aprovado pelo Sesc (site, URL e responsáveis ainda precisam ser confirmados no tenant):

1. **CRM_Contacts** — identificador imutável, telefone normalizado, nome, origem, consentimento, data/fonte do consentimento, opt-out e datas de criação/atualização.
2. **CRM_Conversations** — identificador, contato, canal, responsável, status, datas e resumo/última atividade.
3. **CRM_Messages** — identificador externo/idempotency key, conversa, direção, tipo, texto/metadados, status e timestamps. Evitar guardar mídia binária nesta lista.
4. **CRM_Users** (se necessário para perfil operacional) — Entra object ID, nome/e-mail de exibição, perfil e estado; não guardar senha nem hash de senha.
5. **CRM_Campaigns** — configuração, estado, métricas agregadas e datas.
6. **CRM_CampaignRecipients** — campanha, contato, consentimento comprovado, estado de entrega, tentativas, próxima execução, chave de idempotência e timestamps.
7. **CRM_OptOuts** — telefone normalizado/hash de pesquisa, origem e data do pedido.
8. **CRM_Conversions** — campanha, contato, valor, produto/resultado e data.
9. **CRM_AuditEvents** — ator, ação, entidade, identificador, instante e correlação; sem copiar conteúdo sensível desnecessário.

Bibliotecas sugeridas:

- **CRM-Anexos** — mídia recebida/enviada e documentos operacionais.
- **CRM-Exportacoes** — relatórios gerados e arquivos Excel.
- **CRM-Importacoes** — arquivos de entrada, com validação e trilha de processamento.

Usar IDs estáveis (UUID), colunas indexadas para filtros recorrentes (status, campanha, contato, responsável, data) e paginação por Graph. Definir política de retenção, versionamento, lixeira/recuperação e auditoria com a governança institucional antes de dados reais.

## 4. Limites e riscos — não transformar planilha em banco transacional

- **Excel não deve ser a base de escrita concorrente.** Vários atendentes e processos simultâneos podem provocar bloqueios, conflitos e corrupção lógica.
- SharePoint Lists oferecem registros estruturados, permissões e versionamento, mas não equivalem a um banco relacional com transações multi-registro. Consultas devem usar filtros/indexação/paginação e considerar o limite de exibição de lista.
- O motor de disparos atual depende de transações Firestore, batches, lock/lease, contador diário e atualizações concorrentes. Não basta trocar chamadas SDK por Graph. O desenho precisa de claim atômico/condicional (ETag), leases, reprocessamento, idempotência e tratamento de estados incertos para evitar mensagens duplicadas.
- Eventos de mensagens em grande volume podem exceder o perfil operacional confortável de Lists. Fazer teste de carga com volume esperado antes de aprovar SharePoint Lists como armazenamento definitivo de mensagens/campanhas.
- Se o volume, concorrência ou requisitos transacionais não couberem em SharePoint Lists, a alternativa Microsoft a avaliar é Dataverse ou Azure SQL, conforme licenciamento e aprovação institucional. Isso não autoriza introduzir outro serviço sem decisão do responsável.

## 5. Autenticação, autorização e segurança

1. Preferir SSO via Microsoft Entra ID; não usar a lista SharePoint como cadastro de senhas.
2. Mapear os papéis atuais (`admin`, `supervisor`, `agent`) para grupos ou app roles controlados institucionalmente.
3. Backend valida issuer, audience, tenant e assinatura dos tokens; autorização por papel continua no servidor e em cada recurso.
4. Registrar um aplicativo no Entra ID somente após aprovação da TI institucional. Preferir identidade gerenciada quando hospedado em Azure; caso contrário, certificado/segredo armazenado em cofre de segredos aprovado e com rotação.
5. Conceder acesso Graph mínimo necessário e, se suportado pela configuração institucional, limitar o aplicativo ao site SharePoint específico (por exemplo, permissões selecionadas de site), em vez de acesso amplo a todo o tenant.
6. Usar HTTPS, cookies `HttpOnly`, `Secure`, `SameSite`, proteção CSRF conforme fluxo, rate limit e validação de origem.
7. Não registrar tokens, senhas, conteúdo integral de mensagens ou dados pessoais em logs.
8. Permissões de bibliotecas/listas devem seguir menor privilégio. Não usar links públicos/“qualquer pessoa”.
9. Documentar finalidade, base legal/consentimento, retenção, atendimento de direitos, opt-out, trilha de auditoria e resposta a incidentes com o encarregado/TI do Sesc antes de produção.

## 6. Papel do e-mail institucional e do Power Automate

A conexão Outlook do fluxo será autenticada pela conta institucional do Sesc e administrada conforme as regras do tenant. Exemplos de uso:

- enviar confirmação ou notificação por e-mail;
- avisar responsáveis sobre leads sem atendimento dentro do SLA;
- receber e classificar mensagens de uma caixa institucional, quando autorizado;
- iniciar processos de aprovação e encaminhamento;
- gerar/exportar relatórios em horários definidos.

Não usar a caixa de e-mail como banco de dados nem como fila primária de mensagens WhatsApp. Definir proprietário institucional, co-proprietários, política de conexão, permissões de caixa compartilhada e continuidade quando o titular sair/faltar. Confirmar licenças e políticas DLP/conectores com TI.

## 7. Plano de migração proposto — sem execução ainda

### Etapa A — descoberta institucional
- Confirmar site SharePoint autorizado, biblioteca, ambiente/tenant e responsáveis.
- Confirmar se o fluxo usará caixa pessoal institucional ou caixa compartilhada Sesc; identificar proprietário e política de continuidade.
- Confirmar licenças Power Automate, Excel Online, SharePoint e Entra ID; políticas DLP e consentimento administrativo.
- Definir volume esperado: contatos, mensagens/dia, anexos, operadores simultâneos, campanhas e retenção.
- Confirmar se a TI permite registro de app Entra ID e quais permissões Graph podem ser concedidas.

### Etapa B — prova técnica isolada
- Criar ambiente/site de teste autorizado, listas e biblioteca sem dados reais.
- Provar autenticação Entra ID e acesso Graph com menor privilégio.
- Provar CRUD, paginação, filtros, ETag/concorrência, anexos e limites.
- Testar o fluxo Power Automate usando a conexão institucional, sem expor credenciais.
- Medir limites e latência com dados sintéticos.

### Etapa C — camada de persistência
- Criar interfaces de repositório no backend, desacoplando regras de negócio do Firestore.
- Implementar adaptador SharePoint/Graph atrás dessas interfaces.
- Criar testes de contrato para autenticação, contatos, atribuições, conversas, mensagens, campanhas, opt-outs e arquivos.
- Manter Firestore isolado apenas durante migração controlada, sem dual-write indefinido.

### Etapa D — migração e reconciliação
- Exportar dados existentes de cada fonte: Firestore, JSON local, diretório de mídia e dados ainda em memória (estes últimos não são recuperáveis após reinício).
- Normalizar IDs, telefones, timestamps e consentimentos; preservar origem e trilha.
- Importar em lotes idempotentes; registrar contagens, erros e hashes de arquivos.
- Comparar contagens e amostras; validar permissões e downloads.
- Planejar janela de corte, congelamento de escrita, rollback e cópia de segurança.

### Etapa E — retirada do Firebase
- Somente após aceite dos testes e reconciliação: remover Firebase Admin/Firestore, dependências, variáveis, arquivos de configuração e regras Firebase.
- Atualizar CI, documentação, deploy e runbooks.
- Revogar credenciais antigas e confirmar que não há tráfego ou chamadas residuais.
- Não apagar dados antigos até aprovação e prazo de retenção definidos.

## 8. Critérios de aceite antes de produção

- Nenhuma dependência ativa de Firebase/Firestore no caminho de execução.
- Login SSO e autorização por papel testados.
- Dois ou mais operadores alterando o mesmo atendimento sem sobrescrita silenciosa.
- Reprocessamento de eventos sem duplicar mensagens, destinatários ou conversões.
- Opt-out bloqueia novos envios e cancela pendências elegíveis.
- Anexos protegidos por autorização, sem links públicos.
- Paginação, filtros, limites e recuperação após falha testados.
- Logs/auditoria, backup, retenção, restauração e plano de rollback aprovados.
- Testes de carga com volume esperado aprovados.
- Aprovação da TI/segurança/privacidade do Sesc.

## 9. Fora do escopo desta proposta

- Não altera código de produção.
- Não cria listas, bibliotecas ou fluxos no tenant institucional.
- Não solicita nem armazena senha, token, certificado ou segredo da conta Sesc.
- Não habilita disparos, não migra dados reais e não realiza deploy.
- Não aprova automaticamente SharePoint Lists para tráfego ilimitado: a capacidade depende da prova técnica e dos volumes reais.

## 10. Decisões pendentes do responsável e da TI

1. Site SharePoint institucional autorizado e respectivos proprietários.
2. Caixa Outlook Sesc/caixa compartilhada que será proprietária da conexão Power Automate.
3. Permissão para registrar aplicativo Entra ID e escopo Graph aprovado.
4. Volume esperado de mensagens e anexos, operadores simultâneos e retenção.
5. Validação de que SharePoint Lists suporta o piloto; caso contrário, avaliar Dataverse/Azure SQL com licenciamento institucional.
6. Aprovação de segurança, LGPD, retenção e operação.

**Próximo passo recomendado:** aprovar este desenho como direção arquitetural e executar apenas a Etapa A (descoberta institucional), sem tocar ainda no código funcional nem nos dados reais.
