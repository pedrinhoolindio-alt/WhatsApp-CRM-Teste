# Backup e restauração de `data/` (F1.6)

Esta preparação é testada em `tests/f16-backup.test.mjs`. Ela ainda não agenda nada: rodar com frequência e guardar fora do servidor é uma decisão de implantação, que só acontece com o ok do Pedro.

## O que entra e o que fica de fora

| Entra no backup | Fica de fora |
| --- | --- |
| `contacts.json`, `conversation-assignments.json`, `media-index.json` | Sessão do WhatsApp: `WHATSAPP_AUTH_DIR`, qualquer pasta `.baileys_auth` e qualquer pasta com `creds.json` |
| `media/` (anexos) | Temporários e travas: `*.tmp`, `*.part`, `*.lock` |
| `planilhas-espelho.json`, `owner-totp.json` | Anexos em `CRM_MEDIA_DIR` fora de `data/` (o comando avisa) |
| `deals.json` e `activities.json` (funil de negócios e atividades; restauração conferida em `tests/funil-negocios.test.mjs`) e qualquer outro arquivo da raiz de `data/` | |

A sessão do WhatsApp dá acesso à conta. Ela não vai para o backup comum. Depois de uma restauração, conecte o WhatsApp de novo pelo QR Code.

## Comandos

```bash
npm run data:backup  -- /caminho/backup-2026-12-08      # copia CRM_DATA_DIR (padrão ./data)
npm run data:verify  -- /caminho/backup-2026-12-08      # confere tamanho e SHA-256 de cada arquivo
npm run data:restore -- /caminho/backup-2026-12-08 /caminho/data-nova
```

- O backup é uma pasta comum com os arquivos e um `manifest.json` (caminho, tamanho e SHA-256). Os arquivos são gravados com permissão 0600.
- **O backup pode ser feito com o CRM ligado.** As gravações do CRM são atômicas, e os índices são copiados antes dos anexos. Um anexo que chega durante a cópia vira, no máximo, um arquivo sem índice. Nunca fica um índice apontando para um arquivo ausente.
- **Links simbólicos não são aceitos:** na origem, em qualquer pasta ou arquivo dentro do backup, no destino da restauração e no destino do backup. Os caminhos do manifest são validados do mesmo jeito em qualquer sistema: não aceitam `\`, NUL, `:`, unidade do Windows, UNC, `.` ou `..`.
- **A restauração nunca sobrescreve.** O destino precisa estar vazio ou não existir. Tudo é conferido antes de qualquer gravação. A pasta é montada numa pasta temporária exclusiva, criada ao lado, e só troca de nome no fim, então ou tudo é restaurado ou nada é. Uma pasta temporária de outra execução nunca é apagada. Um backup alterado, incompleto ou com sessão do WhatsApp é recusado.

## Restaurar em produção (roteiro, quando houver deploy)

1. Pare o CRM.
2. Mova a pasta `data/` atual para outro nome. Não apague: ela pode ser necessária para comparar.
3. Rode `npm run data:restore -- <backup> <caminho de data/>`.
4. Suba o CRM. A partida é fail-closed (#67): se algum arquivo estiver ruim, o CRM não sobe e o original fica intacto.
5. Confira em `/api/storage/status` o campo `media` (auditoria de anexos, #70) e conecte o WhatsApp pelo QR Code.

Antes do primeiro deploy, ensaie com uma **cópia** de `data/`, nunca com a pasta de produção.
