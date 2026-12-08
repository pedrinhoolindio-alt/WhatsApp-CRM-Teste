# ADR-001 — Fontes da verdade e persistência atual do CRM

- **Status:** aceito como registro do estado atual da `main`; não aprova uma arquitetura-alvo futura.
- **Data:** 08/12/2026.
- **Base:** `ebffc2e54996c1eb19bcb4ce930dd2c14cf05fc1` (F1.4 + roadmap F1.5–F1.9).
- **Escopo:** identificar onde cada dado é efetivamente gravado e de onde é recuperado.
- **Não autoriza:** migração, troca de armazenamento, acesso ao tenant, alteração de dados reais ou deploy.

## Contexto verificado

A `main` atual não usa Firebase nem Firestore. `package.json` não declara essas dependências, `src/auth.ts` implementa autenticação local do proprietário, e `tests/sem-firebase.test.mjs` verifica imports, dependências, configurações e referências residuais críticas. O antigo motor de campanhas Firestore não está presente no código atual.

O armazenamento é híbrido e não equivale a um banco transacional:
- alguns domínios são persistidos em arquivos locais;
- conversas e mensagens ficam em memória durante a execução;
- quando habilitado, OneDrive/Excel recebe uma cópia assíncrona via Power Automate;
- na inicialização, o CRM pode ler conversas e mensagens dessa cópia para recompor o histórico em memória.

## Decisão registrada

1. **Estado operacional atual:** o backend e seus arquivos locais são a fonte primária para contatos, atribuições e anexos; conversas e mensagens têm estado ativo em memória.
2. **OneDrive/Excel:** permanece como espelho e mecanismo complementar de recuperação, habilitado somente com `CRM_STORAGE_BACKEND=planilhas`. Não é a fonte primária nem um banco transacional.
3. **Firebase/Firestore:** não faz parte da arquitetura atual e não deve ser reintroduzido por documentação, dependência ou código sem nova decisão explícita.
4. **Microsoft Graph, Entra ID e SharePoint Lists:** não fazem parte do caminho implementado atual. Uma proposta anterior baseada nesses serviços não é autorização de implementação.
5. **Banco transacional futuro:** não está escolhido neste ADR. PostgreSQL, Dataverse, Azure SQL ou outra opção exigem comparação e decisão explícita própria antes de implementação.
6. **Sessão Baileys:** continua local no host, separada dos dados do CRM; não deve ser copiada para Excel/OneDrive nem incluída em backup comum sem procedimento específico de segredo.

## Controles F1.6 já aplicados

Os três arquivos JSON locais (`contacts.json`, `conversation-assignments.json` e `media-index.json`) são carregados de forma fail-closed: ausência é permitida, mas falha de leitura, JSON inválido, raiz com tipo incorreto ou registro fora do contrato interrompe a inicialização. O arquivo problemático permanece intacto no caminho original; o CRM não inicia com coleção vazia que possa sobrescrevê-lo.

As gravações desses arquivos usam temporário no mesmo diretório, modo `0600`, `fsync` do conteúdo e `rename` atômico; quando suportado, também sincronizam o diretório. Isso reduz risco de arquivo parcial, mas não substitui backup nem protege contra falha física do disco.

## Consequências e limites

- Se o diretório de dados local for perdido, contatos, atribuições e índice de anexos dependem dos arquivos locais; a disponibilidade do espelho pode ajudar apenas nos domínios que ele copia.
- Conversas e mensagens não são gravadas em arquivo local. Sem espelho habilitado e sincronizado, reiniciar o processo perde o histórico em memória.
- Com espelho habilitado, o histórico é restaurado a partir das tabelas de Excel na inicialização; a restauração acrescenta o que falta e não substitui estado já presente em memória.
- A sincronização é assíncrona: uma gravação ainda pendente no momento de uma falha pode não estar na planilha.
- O fluxo limita leitura a 5.000 linhas por tabela; o código avisa a partir de 4.500. As leituras trazem tabelas inteiras/paginadas pelo adaptador.
- Excel não oferece transações nem trava distribuída por linha. O código serializa gravações por tabela dentro do processo e usa trava do espelho por diretório de dados. Operação com uma única instância gravadora é requisito.
- O fluxo HTTP do Power Automate é Premium e a URL assinada é segredo de backend. A continuidade também depende da conta, licença e fluxo configurado.
- O espelho não substitui backup testado: ainda é necessário definir retenção, cópia independente e ensaio de restauração.

## Revisão futura

Este ADR deve ser revisto antes de:
- transformar Excel/OneDrive em fonte primária;
- introduzir um banco de dados transacional;
- habilitar múltiplas instâncias;
- ativar campanhas ou processamento concorrente;
- alterar autenticação, identidade ou modelo de acesso.

Qualquer mudança deve vir com matriz atualizada, plano de migração/rollback e testes de contrato e recuperação.