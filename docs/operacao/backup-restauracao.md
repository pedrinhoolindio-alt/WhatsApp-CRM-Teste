# Backup e restauração de `data/` (F1.6 / preparação F1.9)

A rotina base é coberta por `tests/f16-backup.test.mjs` e a cobertura adicional dos dados F1.8 por `tests/f19-backup-f18-data.test.mjs`. Ela não agenda backups nem envia arquivos para fora do servidor: frequência, destino externo e retenção são decisões de implantação que exigem autorização explícita.

## O que entra e o que fica de fora

O backup copia os arquivos regulares encontrados em `CRM_DATA_DIR` (padrão `./data`), inclusive subpastas. Não é uma lista fechada de extensões. Entre os dados atuais, entram:

| Entra no backup | Uso |
| --- | --- |
| `contacts.json`, `conversation-assignments.json`, `media-index.json` | Contatos, atribuições e índice de anexos |
| `users.json` | Contas dos atendentes, permissões e hashes de senha |
| `settings.json` | Horário de atendimento e limites de SLA |
| `audit/audit-AAAA-MM.log` | Trilha de auditoria |
| `media/` | Anexos recebidos e enviados |
| `planilhas-espelho.json`, `owner-totp.json` | Estado do espelho e proteção contra reutilização do TOTP do administrador |

Ficam de fora:
- A sessão do WhatsApp: `WHATSAPP_AUTH_DIR`, qualquer pasta `.baileys_auth` e qualquer pasta que contenha `creds.json`.
- Temporários e travas: arquivos terminados em `.tmp`, `.part` ou `.lock`.
- Anexos em `CRM_MEDIA_DIR` fora de `data/` (o comando avisa).

A sessão do WhatsApp dá acesso à conta. Ela não vai para o backup comum. Depois de uma restauração, conecte o WhatsApp de novo pelo QR Code. Links simbólicos são recusados.

## Comandos

```bash
npm run data:backup  -- /caminho/backup-2026-12-08      # copia CRM_DATA_DIR (padrão ./data)
npm run data:verify  -- /caminho/backup-2026-12-08      # confere tamanho e SHA-256 de cada arquivo
npm run data:restore -- /caminho/backup-2026-12-08 /caminho/data-nova
```

- O backup é uma pasta comum com um `manifest.json` (caminho, tamanho e SHA-256 de cada arquivo). Os arquivos são gravados com permissão 0600.
- **O backup pode ser feito com o CRM ligado.** As gravações do CRM são atômicas, e os índices são copiados antes dos anexos. Um anexo que chega durante a cópia vira, no máximo, um arquivo sem índice. Nunca fica um índice apontando para um arquivo ausente.
- **A restauração nunca sobrescreve.** O destino precisa estar vazio ou não existir. Tudo é conferido antes de qualquer gravação. A pasta é montada numa pasta temporária exclusiva, criada ao lado, e só troca de nome no fim; ou tudo é restaurado ou nada é.
- O verificador recusa backup alterado, incompleto, com arquivos extras, links simbólicos ou sessão do WhatsApp.

## Restaurar em produção (roteiro, quando houver deploy)

1. Pare o CRM.
2. Mova a pasta `data/` atual para outro nome. Não apague: ela pode ser necessária para comparar.
3. Rode `npm run data:verify -- <backup>`.
4. Rode `npm run data:restore -- <backup> <caminho-de-data-nova>`.
5. Suba o CRM. A partida é fail-closed: se algum arquivo estiver ruim, o CRM não sobe e o original fica intacto.
6. Confira `/api/storage/status`, a tela de auditoria e a lista de contas; conecte o WhatsApp pelo QR Code.

Antes do primeiro deploy, ensaie com uma **cópia sintética ou cópia protegida de `data/`**, nunca com a pasta de produção. A aprovação deste procedimento e a escolha do destino externo ainda fazem parte da F1.9.
