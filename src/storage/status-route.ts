// GET /api/storage/status: situação da cópia para as planilhas, só para administrador.
// A rota fica atrás do requireAuth do servidor (sem sessão → 401 antes de chegar aqui).
// A resposta nunca inclui a URL do fluxo.
import type { Request, Response } from 'express';
import type { StorageRuntime } from './bootstrap.js';
import type { RestoreStatus } from './spreadsheet-restore.js';
import type { MediaAuditReport } from '../crm/media-integrity.js';

type UserLike = { role?: string; kind?: string } | undefined;

export function storageStatusHandler(storage: Pick<StorageRuntime, 'mirror'>, currentUser: (req: Request) => UserLike, restore?: () => RestoreStatus, media?: () => MediaAuditReport | null) {
  return (req: Request, res: Response) => {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: 'Sessão expirada. Entre novamente.' });
    if (user.role !== 'admin' || user.kind === 'user') return res.status(403).json({ error: 'Somente o administrador pode ver o armazenamento.' });
    // F1.6: o relatório de anexos aparece nos dois modos (com e sem planilhas).
    const mediaPart = media ? { media: media() } : {};
    if (!storage.mirror) return res.json({ backend: 'legacy', ...mediaPart });
    return res.json(restore ? { ...storage.mirror.status(), restore: restore(), ...mediaPart } : { ...storage.mirror.status(), ...mediaPart });
  };
}
