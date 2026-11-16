# Supabase: campanhas, histórico e dossiês

## Objetivo

Migrar a persistência de campanhas/evidências do Firestore para um projeto Supabase dedicado ao WhatsApp CRM. O Firebase Admin atualmente usado em `src/auth.ts` permanece responsável pela autenticação nesta etapa; não misturar a migração do banco de campanhas com a migração de usuários/sessões.

## Projeto Supabase criado

- Projeto dedicado: `whatsapp-crm`
- Project ref: `kexyhkcbdfwckigyvmet`
- Região: `sa-east-1` (São Paulo)
- URL: `https://kexyhkcbdfwckigyvmet.supabase.co`
- Estado: ativo e saudável
- Migrations aplicadas: `crm_campaign_audit` e `crm_foreign_key_indexes`
- Validação: 10 tabelas CRM, RLS habilitado nas 10, bucket privado `crm-evidence` e 2 triggers de imutabilidade confirmados.

O projeto DEBTV não foi acessado para alteração nem recebeu migrations.

## Estado da integração

- O esquema está versionado em `supabase/migrations/20261116223000_crm_campaign_audit.sql`.
- O projeto Supabase conectado disponível no momento é `DEBTV`, que contém tabelas de licenças, dispositivos e playlists do app DEBTV. **Não aplicar esta migração nesse projeto.**
- O CRM ainda precisa de um projeto Supabase próprio, URL e chave secreta configuradas no ambiente do servidor.
- Nunca colocar `SUPABASE_SECRET_KEY` / `SUPABASE_SERVICE_ROLE_KEY` no frontend, no Google AI Studio ou no repositório.

## Variáveis do servidor

```env
SUPABASE_URL=https://<project-ref>.supabase.co
SUPABASE_SECRET_KEY=sb_secret_...
# Compatibilidade com projetos que ainda usam a chave legada:
# SUPABASE_SERVICE_ROLE_KEY=...
```

Use apenas uma chave secreta no backend. A chave publishable/anon não concede acesso ao banco porque as tabelas têm RLS habilitado e não possuem políticas para usuários do navegador.

## Modelo de dados

- `crm_contacts`: cadastro canônico do destinatário.
- `crm_whatsapp_senders`: números e estado das sessões Baileys.
- `crm_campaigns`: conteúdo, status e indicadores da campanha.
- `crm_consents` / `crm_opt_outs`: autorização e descadastramento.
- `crm_campaign_recipients`: fotografia do conteúdo e consentimento no momento do envio, status e horários.
- `crm_message_events`: trilha cronológica de envio, entrega, leitura, resposta e falhas; append-only.
- `crm_campaign_conversions`: conversões e receita atribuídas.
- `crm_audit_events`: ações administrativas append-only.
- `crm_evidence_documents`: PDFs e documentos com SHA-256 em bucket privado.

## Regras de evidência

1. Diferenciar tentativa/submissão, envio confirmado, entrega, leitura e resposta.
2. Não inferir leitura a partir de entrega, nem entrega a partir de retorno de `sendMessage()`.
3. Quando o provedor não fornecer um evento, registrar como indisponível/desconhecido; não fabricar confirmação.
4. Registrar o conteúdo efetivamente enviado em `message_body_snapshot`, incluindo legenda e referências de mídia.
5. Guardar cada evento técnico em `crm_message_events`; corrigir com novo evento, nunca editar o evento antigo.
6. O PDF individual deve listar a origem dos dados, período consultado, remetente, conteúdo, identificadores, eventos e hash do arquivo.
7. O relatório é um registro técnico do CRM, não um certificado de leitura pelo titular nem garantia de resultado jurídico.

## Implantação segura

1. Criar projeto Supabase dedicado ao WhatsApp CRM (não usar DEBTV).
2. Configurar as variáveis acima somente no ambiente de servidor.
3. Aplicar a migration versionada.
4. Verificar RLS, bucket privado e advisors.
5. Integrar o worker de campanhas ao novo repositório Supabase e fazer importação controlada do histórico Firestore.
6. Validar o dossiê com uma campanha de teste e comparar cada evento com os logs originais antes de habilitar produção.

## Observação sobre migração

O histórico que ainda existe apenas no Firestore não aparece automaticamente no Supabase. A migração deve preservar os IDs originais, timestamps, estados e payloads disponíveis, marcando lacunas como desconhecidas. Não transformar dados antigos incompletos em provas de entrega/leitura.
