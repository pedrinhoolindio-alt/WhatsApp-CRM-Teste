# Persistência gratuita — Central de Marketing

## Objetivo
Preparar a migração do módulo de Marketing do JSON/disco local para PostgreSQL (Neon Free) e object storage privado (Cloudflare R2 Free), sem alterar o runtime atual do WhatsApp.

## Decisão de arquitetura
- **Neon PostgreSQL:** metadados de mídia, conexões, posts, canais, campanhas, insights e auditoria.
- **Cloudflare R2:** binários de fotos e vídeos; bucket privado, chaves com prefixo por tenant e URLs pré-assinadas de curta duração.
- **Node/Express atual:** continua como backend principal nesta fase. Baileys, Socket.IO e arquivos de sessão não serão movidos para Workers.
- **Workers:** ficam fora do caminho crítico do CRM/WhatsApp nesta etapa. Poderão ser avaliados depois para tarefas HTTP isoladas.

## Isolamento multiempresa
1. O servidor deriva `company_id` exclusivamente da sessão autenticada.
2. Toda operação PostgreSQL executa dentro de transação e define `SET LOCAL app.company_id = ...`.
3. Todas as tabelas de Marketing têm RLS habilitado e `FORCE ROW LEVEL SECURITY`.
4. O usuário SQL da aplicação não pode ser superuser nem ter `BYPASSRLS`.
5. O object key é gerado no servidor: `companies/{companyId}/marketing/{assetId}/{safeFilename}`. Nunca aceitar chave enviada pelo browser.
6. Downloads e uploads usam URL pré-assinada curta; bucket não é público.
7. Campanhas permanecem em draft/paused; qualquer ativação remota exigirá aprovação explícita e auditoria.

## Artefatos
- `docs/marketing-neon-schema.sql`: esquema inicial com RLS, índices, constraints e auditoria.
- Este documento: plano de adoção e critérios de aceite.

## Sequência segura de implementação
1. Criar um projeto Neon dedicado ao CRM (não reutilizar RADAR EDU, DEBTV CORE ou outros bancos).
2. Aplicar o SQL em branch de homologação e verificar as políticas com dois company_id distintos.
3. Criar bucket R2 privado e guardar credenciais somente no backend.
4. Implementar adaptadores PostgreSQL e S3/R2 atrás de interfaces; manter o JSON como fallback temporário de leitura, não como escrita dupla indefinida.
5. Migrar rotas de Marketing para repositórios assíncronos e operações tenant-scoped.
6. Migrar uploads com checksum, limite, MIME/signature check e URLs assinadas.
7. Criar testes de isolamento cruzado, concorrência, falha de storage, repetição idempotente e migração/rollback.
8. Só então trocar a configuração do ambiente de homologação. Produção permanece intocada até aprovação.

## Critérios de aceite
- Empresa A não consegue listar, ler, alterar ou apagar dados/objetos da empresa B, mesmo adulterando IDs.
- Consulta sem `app.company_id` retorna zero linhas e escrita é bloqueada.
- Nenhum token OAuth aparece em payloads, logs ou URLs.
- Upload interrompido não cria registro órfão; falha no banco remove o objeto recém-enviado.
- Repetição de requisição não duplica post, canal ou campanha.
- Nenhuma campanha é ativada automaticamente.
- WhatsApp conecta, reconecta e mantém sessões após reinício do serviço.

## Custos e limites
A arquitetura usa ofertas gratuitas, sujeitas a cotas, suspensão por inatividade e mudanças de fornecedor. Não há garantia de estabilidade ou capacidade para 10 empresas ativas sem teste de carga. O projeto Neon e o bucket R2 ainda precisam ser criados/configurados; este PR não cria recursos externos nem armazena segredos.
