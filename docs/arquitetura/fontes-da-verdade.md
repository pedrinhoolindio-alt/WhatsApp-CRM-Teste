# Matriz de fontes da verdade e recuperação

**Base:** `main` em `ebffc2e54996c1eb19bcb4ce930dd2c14cf05fc1`. Esta matriz descreve o comportamento implementado, não uma arquitetura futura desejada.

| Domínio | Fonte primária atual | Cópia / recuperação | Comportamento e risco |
|---|---|---|---|
| Identidade do proprietário | Variáveis do ambiente do backend: e-mail, nome e hash scrypt da senha | Nenhuma cópia de identidade no OneDrive | Produção falha fechada sem credenciais válidas. Segredos ficam fora do repositório. |
| Sessões web | Memória do processo (`Map` em `src/auth.ts`) | Nenhuma | Sessão expira em 12 h; reiniciar o servidor encerra as sessões. |
| Segredo TOTP | Variável `CRM_OWNER_TOTP_SECRET` no ambiente | Nenhuma | Segredo não deve ser exportado ou registrado em logs. |
| Último passo TOTP aceito | `data/owner-totp.json` | Nenhuma | Persistido antes da criação da sessão para impedir reutilização do código após reinício. |
| Contatos | `data/contacts.json`, carregado em memória e salvo pelo backend | Tabela `Contatos` no Excel, se o espelho estiver habilitado | Arquivo local é a fonte primária; Excel recebe cópia assíncrona. |
| Atribuições e status | `data/conversation-assignments.json`, carregado em memória e salvo pelo backend | Campos da tabela `Conversas` no Excel; restauração só preenche atribuições ausentes | Arquivo local prevalece quando existe. |
| Conversas | Memória do processo (`Map` em `server.ts`) | Tabela `Conversas` no Excel, se o espelho estiver habilitado | Sem sincronização concluída, reinício/perda do processo pode perder alterações recentes. |
| Mensagens | Memória dentro das conversas | Tabela `Mensagens` no Excel, se o espelho estiver habilitado | Não há arquivo local transacional. A cópia é assíncrona e restaurada na partida quando configurada. |
| Binários de anexos | Arquivos em `data/media/` (ou `CRM_MEDIA_DIR`) | Pasta `/CRM/Anexos` no OneDrive, se o espelho estiver habilitado | O índice local `data/media-index.json` relaciona IDs e arquivos. Hash é conferido na leitura do adaptador. |
| Índice de anexos | `data/media-index.json` | Metadados na tabela `Anexos` do Excel | A tabela do Excel é cópia; binário e índice local são a fonte operacional. |
| Sessão WhatsApp/Baileys | `.baileys_auth/` (ou `WHATSAPP_AUTH_DIR`) no host | Nenhuma no espelho atual | Segredo operacional. Perda pode exigir novo pareamento; não compartilhar entre instâncias. |
| Checkpoint do espelho | `data/planilhas-espelho.json` | Reconciliação relendo as tabelas quando checkpoint ausente/corrompido | Registra o que foi copiado; não é o dado principal. Arquivo corrompido é preservado para análise. |
| Trava do espelho | `data/planilhas-espelho.lock` | Nenhuma | Impede dois processos com o mesmo diretório de dados de sincronizarem ao mesmo tempo. |
| Campanhas | Não implementadas na `main` atual | Nenhuma | O motor antigo dependente de Firestore não está presente; não documentar como ativo. |
| Preferências de interface | Não classificadas nesta etapa | — | Não afirmar que `localStorage` guarda dados operacionais sem inventário específico. |

## Integridade dos arquivos locais (F1.6 — primeira fatia)

- Arquivo ausente é permitido quando o domínio ainda não foi criado.
- Arquivo ilegível, JSON malformado, raiz inválida ou registro incompatível interrompe a partida com erro explícito; o arquivo original é preservado para recuperação.
- Escritas usam temporário no mesmo diretório, permissões `0600`, sincronização do conteúdo e troca atômica por rename.
- A política não valida ainda a integridade de cada binário de mídia no carregamento; o ciclo completo de hash, arquivo ausente/corrompido e recuperação permanece pendente na F1.6.

## Regras de operação derivadas do código

1. `CRM_STORAGE_BACKEND` assume `legacy` por padrão. Nesse modo, não há cópia para planilhas nem restauração do histórico a partir delas.
2. Com `CRM_STORAGE_BACKEND=planilhas`, o backend mantém arquivos locais como fonte e sincroniza contatos, conversas, mensagens e anexos em segundo plano via Power Automate.
3. A restauração de conversas/mensagens ocorre na partida, antes de iniciar o espelho; ela acrescenta histórico ausente e preserva o que já chegou à memória.
4. A cópia pode ficar atrasada até o próximo ciclo (15 s por padrão, configurável). Falha do fluxo mantém itens pendentes e é exposta no status administrativo.
5. Limite observado do fluxo: até 5.000 linhas por tabela; aviso a partir de 4.500. O adaptador lê a tabela inteira, não é adequado a volume ilimitado.
6. O desenho exige uma única instância gravadora. A fila de escrita do Excel é local ao processo, não uma trava distribuída.
7. Espelho não é backup independente. A estratégia de backup/restauração de diretórios, dados e anexos continua sendo trabalho da F1.6.

## Fontes de implementação

- `src/auth.ts` e `server.ts`: autenticação, sessões, TOTP e montagem do estado.
- `src/crm/stores.ts`: leitura/gravação dos arquivos locais de contatos, atribuições e índice de anexos.
- `src/storage/config.ts`, `src/storage/bootstrap.ts`: configuração e ativação opcional do espelho.
- `src/storage/spreadsheet-mirror.ts`: cópia assíncrona e checkpoint.
- `src/storage/spreadsheet-restore.ts`: restauração do histórico.
- `src/storage/onedrive/*`: transporte Power Automate, tabelas e repositórios.
- `tests/sem-firebase.test.mjs`: barreira de regressão contra Firebase/Firestore.