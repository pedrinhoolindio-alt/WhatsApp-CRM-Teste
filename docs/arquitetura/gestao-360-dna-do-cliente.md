# DNA do Cliente — Gestão 360º
## Especificação funcional e arquitetura proposta

- **Status:** proposta técnica para revisão; não implementada.
- **Data:** 09/12/2026.
- **Escopo:** clientes em geral — alunos, consumidores, interessados e usuários de serviços.
- **Não autoriza:** importação de dados reais, migração, troca de armazenamento, integração externa, contratação de serviços ou deploy.

> Os nomes de entidades, campos, rotas e eventos deste documento são propostas de contrato, não funcionalidades já existentes. A implementação deverá ocorrer em PRs pequenos, após revisão.

## 1. Objetivo

A Gestão 360º deve reunir, em uma visão única, cronológica e contextualizada, o relacionamento de uma pessoa com a organização. Não é apenas cadastro ou relatório de conversas.

Quando o cliente voltar a entrar em contato, o CRM deverá ajudar o atendente autorizado a compreender:
- quem é a pessoa e como foi identificada;
- quais canais e contatos estão associados;
- quais conversas e atendimentos já ocorreram;
- quais interesses e preferências foram declarados;
- quais oportunidades estão abertas, ganhas ou perdidas;
- quais compromissos e retornos estão pendentes;
- quais informações são fatos confirmados e quais são hipóteses;
- qual próxima ação pode ser útil e por quê.

A entidade central é a pessoa/cliente, não uma matrícula, curso, produto ou serviço específico.

## 2. Princípios obrigatórios

1. **Identidade não é telefone:** telefone e e-mail são identificadores de contato, não a identidade definitiva da pessoa.
2. **Uma pessoa, vários relacionamentos:** uma pessoa pode ter várias conversas, oportunidades, compras, matrículas e solicitações.
3. **Histórico rastreável:** corrigir dados não deve apagar silenciosamente o que aconteceu.
4. **Origem explícita:** cada informação relevante deve registrar origem, data e responsável/sistema.
5. **Fato separado de inferência:** a IA não pode apresentar hipótese como verdade.
6. **Menor privilégio:** a Gestão 360º não amplia automaticamente as permissões atuais.
7. **Sem perfil sensível oculto:** não inferir ou pontuar saúde, religião, política, sexualidade, vulnerabilidades ou outros atributos sensíveis.
8. **Recomendação explicável:** mostrar evidência, motivo, data e opção de corrigir ou descartar.
9. **Ação humana:** a IA não envia mensagens, altera matrículas, concede descontos ou fecha oportunidades sozinha.
10. **Compatibilidade:** esta especificação não escolhe banco de dados nem altera o ADR-001.

## 3. Escopo funcional

### Incluído no desenho
- cadastro central de pessoa/cliente;
- múltiplos identificadores;
- associação controlada entre pessoa e conversas;
- linha do tempo consolidada;
- interesses e preferências declarados;
- oportunidades comerciais independentes do status do atendimento;
- tarefas e próximos passos;
- vínculos com produtos, serviços, cursos, compras, matrículas ou contratos;
- recomendações explicáveis;
- indicadores agregados e autorizados;
- auditoria e controles de privacidade.

### Fora da primeira entrega
- importação de bases históricas reais;
- integração automática com SIG ou sistema acadêmico;
- sincronização com sistemas externos;
- pontuação preditiva de compra;
- disparo automático de campanhas;
- enriquecimento de dados pessoais por fontes externas;
- fusão automática e irreversível de pessoas.

Esses itens exigem avaliação própria de finalidade, base legal, segurança, qualidade e contrato de integração.

## 4. Modelo conceitual

| Entidade proposta | Responsabilidade |
|---|---|
| Customer | cadastro central da pessoa |
| CustomerIdentifier | telefone, e-mail ou ID externo verificado |
| CustomerConsent | finalidade, origem e evidência de consentimento, quando aplicável |
| ConversationLink | vínculo entre pessoa e conversa do CRM |
| RelationshipEvent | evento cronológico do relacionamento |
| CustomerFact | fato ou preferência com fonte e validade |
| Opportunity | oportunidade comercial |
| OpportunityEvent | mudanças e atividades da oportunidade |
| Task | retorno, compromisso ou próxima ação |
| CatalogItem | produto, serviço, curso ou oferta |
| CustomerRelationship | vínculo com compra, matrícula, contrato ou serviço |
| AIInsight | hipótese ou recomendação da IA |
| AuditEvent | trilha de auditoria |

### Relacionamentos

- Uma pessoa pode ter vários identificadores, conversas, eventos e oportunidades.
- Uma oportunidade pode envolver um ou mais itens do catálogo.
- Uma pessoa pode ter vários vínculos comerciais ou educacionais.
- Uma recomendação de IA deve apontar para os eventos/fatos que a fundamentam.
- Fusão de duplicidades preserva IDs antigos como aliases auditáveis.

### Campos-base sugeridos

**Customer**
- id UUID imutável;
- displayName e preferredName opcional;
- lifecycleStatus;
- createdAt, updatedAt, createdBy, updatedBy;
- recordVersion para concorrência;
- mergedIntoCustomerId somente após fusão auditada.

**CustomerIdentifier**
- id, customerId, type (whatsapp, phone, email, external_id);
- normalizedValue e displayValue mascarado;
- verifiedAt e verificationMethod;
- source (manual, inbound_whatsapp, import, integration);
- isPrimary, isActive, createdAt e retiredAt.

Não usar CPF como chave primária. Se futuramente houver necessidade legítima de identificador nacional, exigir finalidade explícita, proteção, acesso restrito e validação; nunca expor em logs ou prévias.

**RelationshipEvent**
- id, customerId, type;
- occurredAt (quando aconteceu) e recordedAt (quando foi registrado);
- sourceType, sourceId, actorType, actorId;
- summary objetivo, visibility e correlationId;
- metadata tipada e validada por tipo de evento.

**CustomerFact**
- id, customerId, category (interest, preference, need, objection);
- statement;
- evidenceEventIds;
- origin (customer_declared, agent_recorded, imported, ai_inferred);
- confidence somente para inferências;
- validFrom, validUntil, status, createdAt e createdBy.

Fatos inferidos pela IA devem ser rotulados como hipótese, ter prazo de validade e permitir contestação. Preferências declaradas pelo cliente prevalecem sobre inferências.

**Opportunity**
- id, customerId, title, catalogItemId opcional;
- stage (new, qualified, proposal, negotiation, won, lost, on_hold);
- ownerUserId, originChannel e campaignId opcional;
- expectedValue opcional e moeda;
- openedAt, closedAt;
- lossReasonCode e lossReasonNote;
- nextActionAt, createdAt, updatedAt e recordVersion.

O status comercial é independente dos estados da conversa (queue, in_progress, waiting, closed). Uma conversa pode ser encerrada e a oportunidade continuar aberta.

**CustomerRelationship**
- id, customerId, catalogItemId;
- relationshipType (enrollment, purchase, subscription, service_use, contract);
- status (pending, active, completed, cancelled, refunded, unknown);
- startedAt, endedAt;
- sourceSystem, externalRecordId, sourceEventId.

Uma matrícula cancelada e uma matrícula posterior no mesmo curso são dois acontecimentos relacionados, não duplicidade a apagar.

## 5. Identificação, duplicidade e fusão

Ao chegar uma conversa, o CRM poderá procurar identificadores associados a uma pessoa:
1. identificador exato previamente verificado;
2. identificador exato com origem confiável, ainda não verificado;
3. correspondência provável, que exige confirmação humana;
4. nenhum resultado: cadastro provisório, se permitido pela regra do produto.

Nome semelhante, foto, texto de mensagem ou coincidência parcial não bastam para fundir pessoas.

Se um telefone aparecer em dois cadastros, sinalizar conflito; não escolher silenciosamente. Uma fusão futura deve exigir permissão específica, prévia dos registros, justificativa, auditoria, preservação dos IDs e possibilidade de operação compensatória. Nunca apagar eventos originais para limpar duplicidade.

## 6. Linha do tempo 360º

A timeline reúne eventos de fontes diferentes, em ordem cronológica, com filtros por tipo e período.

Exemplo:
1. primeiro contato pelo WhatsApp;
2. atendimento assumido;
3. interesse registrado;
4. oportunidade aberta;
5. proposta apresentada;
6. cliente pediu retorno;
7. tarefa de acompanhamento criada;
8. oportunidade convertida ou perdida, com motivo conhecido.

Cada item mostra data do fato, data de registro quando diferente, tipo, origem, responsável, resumo e link para a origem quando autorizado.

Não copiar automaticamente todo o conteúdo das mensagens para um novo repositório. Preferir referenciar conversas e mensagens existentes e respeitar as permissões atuais.

## 7. Oportunidades e tarefas

Uma pessoa pode ter oportunidades simultâneas para produtos diferentes. Não existe um único status comercial do cliente.

Etapas sugeridas:
- Novo;
- Qualificado;
- Proposta;
- Negociação;
- Em espera;
- Ganho;
- Perdido.

Motivos de perda configuráveis podem incluir preço/condição, horário/disponibilidade, alternativa escolhida, adiamento, ausência de retorno, necessidade não atendida e motivo não informado.

“Não houve retorno” não significa automaticamente “sem interesse”. O sistema deve distinguir fato conhecido de ausência de informação.

Toda oportunidade aberta pode ter próxima ação, responsável e data. A conclusão da tarefa gera evento na timeline.

## 8. Inteligência e DNA do Cliente

### A IA pode
- resumir o histórico autorizado;
- identificar interesses declarados;
- apontar objeções registradas;
- sugerir perguntas de qualificação;
- sugerir produtos complementares a partir do catálogo;
- alertar sobre oportunidade sem acompanhamento;
- recomendar próxima ação;
- destacar contradições entre dados recentes e antigos;
- preparar resumo para passagem de atendimento.

### A IA não pode
- inventar histórico, compra, matrícula ou preferência;
- concluir motivo de cancelamento sem evidência;
- inferir atributos sensíveis ou vulnerabilidades;
- usar perfil psicológico para pressionar;
- apresentar hipótese como fato;
- prometer preço, vaga, desconto ou disponibilidade sem fonte atual;
- enviar mensagens ou alterar registros sem ação humana autorizada.

Cada AIInsight deve guardar id, customerId, type, summary, reason, evidenceEventIds, confidence quando aplicável, createdAt, expiresAt, status (suggested, accepted, dismissed, expired), reviewedBy e reviewedAt.

Exemplo de sugestão:
> “Pode ser útil apresentar o próximo nível do curso. Evidência: o cliente concluiu o nível introdutório e declarou interesse em aprofundar o tema. Confirme se o interesse continua atual antes de apresentar a oferta.”

A sugestão deve poder ser descartada ou corrigida. A aceitação registra quem decidiu e qual ação tomou.

## 9. Catálogo de produtos e serviços

A organização poderá cadastrar relações entre itens:
- pré-requisito;
- nível anterior/posterior;
- complemento;
- alternativa;
- substituto;
- sequência recomendada.

Exemplo: Informática Básica → Excel Básico → Excel Avançado → Power BI.

Essas relações são regras configuradas e revisadas pela organização. A IA pode sugerir continuidade, mas não inventar pré-requisitos ou equivalências.

## 10. Permissões e segurança

Permissões propostas, sujeitas a revisão do ADR-002:

| Código proposto | Acesso |
|---|---|
| customers.view_assigned | clientes relacionados às conversas/oportunidades atribuídas |
| customers.view_all | perfis no escopo organizacional |
| customers.edit | editar campos permitidos |
| customers.identifiers.manage | associar, verificar ou desativar identificadores |
| customers.merge | revisar e executar fusão |
| customers.timeline.view | consultar timeline |
| opportunities.view | consultar oportunidades no escopo |
| opportunities.manage | criar e atualizar oportunidades |
| insights.view | consultar recomendações |
| insights.manage | aceitar, descartar ou corrigir recomendações |
| customers.export | exportar, se habilitado |

Regras:
- administrador geral mantém poderes exclusivos atuais;
- permissões novas não são concedidas automaticamente;
- backend valida rotas e eventos em tempo real;
- listas, buscas, contagens, exportações e anexos respeitam o mesmo escopo;
- a IA só recebe dados que o usuário solicitante poderia consultar;
- fusão e exportação exigem auditoria reforçada.

### 10.1 Compatibilidade inicial com o ADR-002 (main)

O ADR-002 define permissões para conversas e contatos do CRM; ele não contém ainda um catálogo de permissões da Gestão 360º. Portanto, os códigos desta especificação não podem ser tratados como permissões já existentes nem convertidos automaticamente em permissões atuais.

| Permissão proposta da Gestão 360º | Capacidade existente no ADR-002 | Regra de compatibilidade até novo ADR/revisão |
|---|---|---|
| `customers.view_assigned` | acesso-base às conversas atribuídas ao usuário e aos contatos delas | permitir somente a ficha mínima e os eventos derivados de conversas/contatos que o usuário já pode consultar; não criar acesso global ao cadastro |
| `customers.view_all` | administrador geral acessa tudo; `conversations.view_all` amplia acesso a conversas | não equivale a `conversations.view_all`: este último não concede automaticamente acesso a todos os dados consolidados do cliente. A visão 360º global exige decisão explícita |
| `customers.edit` | `contacts.edit` permite editar nome e telefone dos contatos visíveis | limitar-se aos mesmos contatos e campos já autorizados; outros campos do Customer exigem nova permissão aprovada |
| `customers.identifiers.manage` | não há permissão equivalente | bloqueada até inclusão explícita no catálogo e testes de escopo; valores completos seguem mascarados por padrão |
| `customers.merge` | não há permissão equivalente; gestão de contas é exclusiva do administrador geral | não conceder por inferência. Criar permissão específica no ADR-002; manter aprovação pelo administrador geral e solicitante/aprovador distintos. Como só existe um administrador geral, ele não pode solicitar e aprovar a mesma fusão; se não houver solicitante autorizado distinto, a operação fica bloqueada |
| `customers.timeline.view` | acesso às conversas atribuídas; `conversations.view_all` para conversas de terceiros | timeline deve filtrar cada evento pela autorização da origem. Não pode revelar eventos de conversas fora do escopo |
| `opportunities.view`, `opportunities.manage` | sem equivalente | bloqueadas até definição de escopo próprio por responsável/equipe e inclusão no catálogo do ADR-002 |
| `insights.view`, `insights.manage` | sem equivalente; IA só pode receber dados autorizados | bloqueadas até permissão explícita e filtragem dos dados antes de qualquer chamada a provedor |
| `customers.export` | ADR-002 exige que exportações respeitem o mesmo filtro das listas e buscas; não há caixa de exportação 360º | não habilitar exportação 360º até permissão específica, auditoria reforçada e escopo aprovado |

**Regras de aplicação derivadas do ADR-002:**
- administrador geral é único e acessa tudo; somente ele administra contas e permissões;
- usuários comuns recebem somente códigos explicitamente marcados pelo administrador; não existem papéis fixos nem herança implícita;
- recurso fora do escopo deve permanecer indistinguível de inexistente (404), inclusive em listas, buscas, contagens, anexos, eventos Socket.IO e exportações;
- acesso a uma conversa não concede acesso automático a todas as informações do Customer, oportunidades, identificadores completos ou inferências de IA;
- cada permissão nova precisa de testes positivos e negativos na API e no Socket.IO, além de teste de não vazamento por caminhos indiretos.

**Bloqueio:** a fase 360.1 e qualquer endpoint funcional da Gestão 360º permanecem bloqueados até que o ADR-002 seja revisado para incluir o catálogo, os escopos e a segregação de funções acima. Esta matriz é uma proposta de compatibilidade, não altera o ADR-002 por si só.

## 11. Privacidade e LGPD

A organização deve definir finalidade e base legal aplicável antes de tratar dados pessoais. Consentimento não é a única base legal possível.

Requisitos:
- registrar finalidade e origem da coleta;
- coletar apenas o necessário;
- definir retenção por categoria;
- oferecer processo de correção e atendimento de direitos;
- restringir identificadores e mascarar dados em listas/logs;
- evitar dados pessoais desnecessários em prompts, telemetria e logs externos;
- documentar compartilhamentos e operadores;
- registrar exportações e acessos administrativos;
- avaliar impacto antes de perfilamento em escala.

“DNA do cliente” significa memória contextual e útil do relacionamento, não vigilância nem inferência irrestrita sobre a vida privada.

## 12. Persistência e arquitetura

O ADR-001 da main registra armazenamento híbrido: arquivos locais para alguns domínios, conversas/mensagens em memória e espelho opcional OneDrive/Excel. Ele não escolhe banco transacional futuro.

Esta especificação não determina armazenamento em Excel, JSON, PostgreSQL, Supabase ou SharePoint.

Antes do primeiro PR funcional, elaborar ADR específico comparando:
- volume de clientes, eventos e oportunidades;
- taxa de escrita e concorrência;
- pesquisa e filtros;
- transações e integridade referencial;
- backup, restauração e retenção;
- operação com uma instância versus escala;
- custo e dependência operacional;
- segurança e criptografia.

A lógica de negócio deve usar interfaces de repositório, sem depender diretamente do provedor de dados.

## 13. APIs propostas — não implementadas

| Método | Rota proposta | Finalidade |
|---|---|---|
| GET | /api/customers | pesquisar clientes autorizados |
| POST | /api/customers | criar cadastro |
| GET | /api/customers/:id | consultar ficha |
| PATCH | /api/customers/:id | atualizar campos permitidos |
| GET | /api/customers/:id/timeline | consultar timeline |
| GET | /api/customers/:id/opportunities | listar oportunidades |
| POST | /api/customers/:id/opportunities | abrir oportunidade |
| PATCH | /api/opportunities/:id | atualizar etapa |
| POST | /api/opportunities/:id/events | registrar atividade |
| POST | /api/customers/:id/identifiers | associar identificador |
| POST | /api/customers/merge-preview | simular fusão |
| POST | /api/customers/merge | executar fusão autorizada |
| GET | /api/customers/:id/insights | consultar recomendações |
| POST | /api/insights/:id/decision | aceitar/descartar sugestão |

Todas exigem sessão, validação de entrada, autorização no backend, limite de tamanho, rate limit quando aplicável e auditoria das operações relevantes. Erros não devem revelar recursos fora do escopo.

Eventos Socket.IO possíveis: crm:customer-updated, crm:timeline-event, crm:opportunity-updated, crm:task-due e crm:insight-created. Enviar payload mínimo, individual e autorizado; o cliente busca detalhes pela API.

## 14. Importação futura

Importação não é prioridade da primeira fase. Quando aprovada, deve ocorrer em ambiente de preparação:
1. receber CSV/XLSX em área isolada;
2. validar formato, colunas, encoding e tamanho;
3. mapear colunas para o modelo canônico;
4. normalizar identificadores;
5. detectar duplicidades e conflitos;
6. gerar prévia sem gravar;
7. exigir confirmação;
8. importar em lotes idempotentes;
9. guardar origem, data, referência do arquivo e resultado;
10. gerar relatório de rejeições e reconciliação.

Não fundir automaticamente por nome. Dados conflitantes ficam em revisão. Integrações futuras não tornam o CRM sistema oficial de matrícula ou faturamento.

## 15. Fases propostas

| Fase | Entrega | Critério principal |
|---|---|---|
| 360.0 | ADR de armazenamento, identidade e privacidade | decisões aprovadas |
| 360.1 | cadastro central e identificadores | reconhecimento seguro sem fusão automática |
| 360.2 | vínculos com conversas e timeline | eventos com origem |
| 360.3 | oportunidades e tarefas | funil independente do atendimento |
| 360.4 | catálogo e relações | complementos configuráveis |
| 360.5 | fatos e preferências | rastreáveis, corrigíveis e com validade |
| 360.6 | IA e recomendações | evidência, explicação e revisão humana |
| 360.7 | dashboards e segmentação | métricas reproduzíveis e acesso controlado |
| 360.8 | importação e integrações | prévia, reconciliação e rollback |

Cada fase deve ter PR próprio ou conjunto pequeno de PRs, testes automatizados, revisão de segurança e documentação atualizada.

## 16. Critérios de aceite globais

- uma pessoa pode ter várias conversas e oportunidades sem duplicar cadastro;
- identificadores ambíguos não causam fusão automática;
- cada evento tem origem, autor e horários;
- cancelamento e nova matrícula/compra são preservados como eventos distintos;
- status de conversa e estágio comercial são independentes;
- permissões aplicadas em API, busca, exportação e Socket.IO;
- nenhuma inferência da IA aparece como fato sem evidência;
- usuário pode contestar ou descartar inferências;
- fusões, exportações e alterações sensíveis são auditadas;
- retenção e recuperação são definidas e testadas;
- testes cobrem concorrência, duplicidade, falha parcial e restauração;
- nenhuma migração real ou publicação ocorre sem autorização explícita.

## 17. Riscos e decisões pendentes

| Tema | Risco | Decisão necessária |
|---|---|---|
| Identidade | misturar ou duplicar pessoas | critérios de verificação e conflito |
| Persistência | volume/concorrência exceder o modelo atual | ADR específico |
| Timeline | duplicar mensagens e eventos | referência versus cópia |
| Privacidade | acumular dados sem finalidade | política de finalidade e retenção |
| IA | inferência virar fato | proveniência, validade e revisão |
| Permissões | expor histórico além do necessário | matriz de acesso |
| Importação | dados antigos inconsistentes | prévia e reconciliação |
| Integrações | CRM parecer fonte oficial acadêmica | sistema mestre por domínio |

## 18. Relação com decisões existentes

- **ADR-001:** continua descrevendo a persistência atual da main; esta especificação não a altera.
- **ADR-002:** deve ser revisado para incluir permissões específicas da Gestão 360º. As permissões propostas aqui ainda não existem automaticamente.
- **F1.8:** indicadores operacionais não são substituídos pela Gestão 360º.
- **F1.9:** homologação continua independente; não misturar o módulo novo com publicação.
- **Copiloto:** poderá consumir contexto 360º autorizado após os controles de acesso.

## 19. Próximo passo técnico

Antes do primeiro PR funcional:
1. revisar a especificação;
2. fechar a matriz de permissões e visibilidade;
3. elaborar ADR de persistência do novo domínio;
4. desenhar contratos de repositório e API;
5. definir eventos e auditoria;
6. escrever testes de identidade, duplicidade, autorização e timeline;
7. iniciar 360.1 somente depois dessas decisões.

**Resultado desta entrega:** documentação de arquitetura proposta. Nenhum dado real foi importado, nenhuma API foi alterada, nenhuma tecnologia de banco foi escolhida e nenhum deploy foi realizado.


## 20. Contratos complementares obrigatórios antes da implementação

Esta seção fecha os contratos mínimos identificados na revisão da PR. Ela não escolhe fornecedor, prazo legal de retenção, banco de dados ou base legal por padrão. Onde a decisão depende da organização, a implementação permanece bloqueada até aprovação explícita.

### 20.1 CustomerConsent e preferências de comunicação

`CustomerConsent` não representa uma autorização genérica para todo tratamento. Cada registro deve estar vinculado a uma finalidade específica e ao canal correspondente.

Campos mínimos propostos:
- `id`, `customerId`, `purposeCode` e descrição versionada da finalidade;
- `channel` (whatsapp, email, sms, phone ou other);
- `preferenceEvent` (opt_in, opt_out ou preference_updated), para registrar exclusivamente a manifestação do titular sobre aquela finalidade/canal;
- `legalBasisCode` e referência da avaliação que autorizou o tratamento, quando aplicável, independentemente da preferência registrada;
- `consentEvent` (consent_given, consent_withdrawn ou consent_updated), somente quando a hipótese de tratamento for consentimento; não usar esse campo para representar outras bases legais;
- `currentPreference` e `currentConsentStatus` como estados derivados do histórico, nunca como substitutos dos eventos imutáveis;
- `sourceType`, `sourceReference` e evidência mínima verificável da manifestação;
- `noticeVersion` e `noticePresentedAt`, quando houver aviso apresentado;
- `occurredAt`, `recordedAt`, `recordedBy` e `correlationId`;
- `effectiveAt`, `withdrawnAt` e estado atual derivado do histórico.

Regras:
1. Opt-out deve ser respeitado para a finalidade/canal correspondente e impedir novos envios daquela categoria, inclusive em campanhas e fluxos automatizados.
2. Uma revogação ou alteração não apaga o evento anterior; registra novo evento ligado ao anterior.
3. Ausência de registro não significa consentimento nem opt-in.
4. `consent_given` só pode ser registrado quando consentimento for a base legal aplicável e houver evidência da manifestação; `granted` não deve ser usado como estado genérico de tratamento autorizado.
5. Não exigir consentimento quando a base legal aplicável for outra; registrar a base e a finalidade aprovadas pela organização, sem converter isso em consentimento presumido.
6. Mensagens de atendimento operacional não devem ser bloqueadas automaticamente por uma preferência de marketing, salvo se a regra aprovada definir isso expressamente.
7. A interface deve mostrar separadamente preferência por canal/finalidade, status de consentimento quando aplicável, base legal, origem e data.

### 20.2 Proteção de CustomerIdentifier

Telefone, e-mail e identificadores externos são dados pessoais e não podem ser tratados como simples campos públicos.

Contrato obrigatório:
- valor completo disponível somente em operações autorizadas e justificadas;
- mascaramento por padrão em listas, prévias, logs, telemetria, auditoria e exportações;
- armazenamento protegido em repouso, com gestão de chaves separada dos dados e procedimento documentado de rotação;
- pesquisa por identificador deve usar mecanismo que não exponha o valor em logs ou mensagens de erro;
- normalização deve ser determinística e versionada, preservando o valor original protegido quando necessário;
- alteração, verificação, associação e desativação registram ator, origem, horário e resultado;
- exportação do valor completo exige permissão própria e auditoria reforçada;
- nenhum identificador completo deve ser enviado a provedor de IA por padrão.

A tecnologia concreta de criptografia, indexação de busca e gestão de chaves será definida no ADR de persistência/segurança. Não implementar criptografia improvisada ou chave embutida no repositório.

### 20.3 Retenção, anonimização, eliminação e direitos

Antes de persistir dados reais, a organização deverá aprovar uma matriz de retenção por categoria, contendo:
- categoria de dado e finalidade;
- sistema responsável e cópias/espelhos existentes;
- prazo ou critério objetivo de retenção;
- evento que inicia a contagem;
- hipótese de retenção excepcional e autoridade que a aprova;
- destino ao final do prazo (eliminação, anonimização ou revisão);
- evidência da execução e possibilidade de auditoria.

O sistema deve suportar fluxo controlado de solicitação de acesso, correção, oposição e eliminação, conforme aplicabilidade:
1. registrar solicitação, titular, escopo e prazo operacional;
2. localizar dados e cópias sob controle da organização;
3. validar identidade e autoridade do solicitante;
4. registrar decisão e justificativa;
5. executar correção, anonimização ou eliminação nos sistemas aplicáveis;
6. propagar a decisão aos espelhos e integrações sob controle;
7. registrar exceções de retenção e a respectiva justificativa;
8. emitir evidência de conclusão sem duplicar dados pessoais desnecessários.

Backups imutáveis e cópias históricas devem ter procedimento documentado de expiração ou reaplicação da eliminação na restauração. Uma restauração não pode reintroduzir silenciosamente dados cuja eliminação já foi efetivada. Os prazos concretos não são definidos neste documento: dependem de avaliação jurídica e operacional da organização.

### 20.4 Uso de IA e provedores externos

O contexto 360º não será enviado a modelo ou serviço externo por padrão. Antes de habilitar cada provedor, a organização deverá aprovar e registrar:
- fornecedor, serviço, região e finalidade;
- categorias de dados permitidas e proibidas;
- condições de retenção, treinamento, uso secundário e exclusão pelo fornecedor;
- controles contratuais e de segurança aplicáveis;
- perfis de usuários autorizados;
- procedimento de incidente e desligamento do provedor.

Controles técnicos mínimos:
1. enviar somente os campos estritamente necessários à tarefa;
2. remover ou mascarar identificadores diretos e dados não necessários antes do prompt;
3. filtrar conteúdo sensível e bloquear categorias proibidas;
4. respeitar exatamente o escopo que o usuário solicitante pode consultar;
5. registrar provedor, versão/configuração, finalidade, data e referências internas usadas, sem gravar prompt completo com dados pessoais em logs comuns;
6. se não houver provedor aprovado ou a configuração estiver ausente, desabilitar a função externa e informar indisponibilidade — nunca fazer fallback silencioso para outro provedor;
7. recomendações devem continuar sujeitas a revisão humana e expiração.

Aprovação de um provedor não autoriza automaticamente todas as categorias de dados ou todos os casos de uso.

### 20.5 Fusão reversível e compensação

Fusão não apaga nem reescreve eventos de origem. A operação deve gerar um registro imutável de fusão contendo:
- `mergeId`, pessoa sobrevivente e pessoas incorporadas;
- snapshot/referência dos vínculos afetados antes da operação;
- motivo, solicitante, aprovador distinto, data e versão dos registros;
- identificadores e aliases preservados;
- lista das associações reatribuídas e resultado por item.

A fusão exige prévia, justificativa e confirmação explícita. A pessoa solicitante deve possuir `customers.merge`; a aprovação deve ser realizada por usuário distinto do solicitante, com permissão administrativa específica, atribuída somente ao administrador geral após validação no ADR-002. O solicitante não pode aprovar a própria operação. Se a arquitetura de permissões não permitir separar esses papéis, a fusão permanece bloqueada até ajuste do ADR-002. A execução deve ser atômica ou possuir compensação segura e auditada para falhas parciais.

O desfazimento não apaga o registro de fusão: cria operação compensatória vinculada ao `mergeId`, restaura associações quando não houver conflito posterior e encaminha conflitos para revisão humana. Se houver eventos posteriores que impeçam restauração automática, a operação deve parar sem sobrescrever dados e apresentar relatório de reconciliação. Nenhuma fusão irreversível é permitida nesta fase.

### 20.6 Idempotência da timeline e reprocessamento

Todo evento importado ou produzido por integração/reprocessamento deve possuir chave de idempotência estável no escopo da origem.

Campos mínimos:
- `sourceSystem`, `sourceEventId` e `eventType`;
- `idempotencyKey` única por origem e tipo de evento;
- `occurredAt`, `recordedAt` e `correlationId`;
- versão do contrato de evento.

Regras:
1. Repetir a mesma chave não cria novo evento; retorna o resultado já registrado.
2. A mesma chave com payload materialmente diferente é conflito, não atualização silenciosa.
3. Eventos sem identificador estável de origem devem receber uma chave de ingestão persistida antes de qualquer retry.
4. Deduplicação não pode depender somente de texto, nome, telefone ou proximidade temporal.
5. Reprocessamentos devem ser seguros após falha parcial e produzir relatório de itens aceitos, repetidos, conflitantes e rejeitados.
6. A restrição de unicidade deve ser garantida pela persistência escolhida, não apenas pela interface ou memória do processo.

### 20.7 Critérios de bloqueio para a fase 360.1

A fase 360.1 não começa até que estejam aprovados:
- matriz de finalidade, base legal e retenção;
- segregação de funções na fusão, com solicitante e aprovador distintos, e regra de autorização administrativa;
- contrato de proteção e acesso a identificadores;
- política de provedores de IA, mesmo que a IA permaneça desabilitada inicialmente;
- contrato de fusão reversível;
- contrato de idempotência dos eventos;
- matriz de permissões compatível com o ADR-002;
- ADR de persistência com plano de backup, restauração e migração.

**Status:** contratos especificados para revisão. Esta atualização continua sendo documentação; não cria tabelas, rotas, chaves, integrações, dados reais ou deploy.
