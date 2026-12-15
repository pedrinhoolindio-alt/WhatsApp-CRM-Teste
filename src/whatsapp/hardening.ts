// Peças do endurecimento S1/S2/S7/S8 (revisão pré-deploy), separadas do server.ts para
// poderem ser testadas sem subir o servidor nem conectar o WhatsApp.
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';

type UserLike = { role?: string } | undefined;

/**
 * S2/S8: fecha a árvore inteira: pastas 0700 e arquivos 0600, recursivamente.
 * Links simbólicos não são seguidos (nem alterados): um link para fora da pasta não deixa
 * o servidor mexer em arquivos de outro lugar.
 */
export function restrictTree(root: string) {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const visit = (dir: string) => {
    try {
      fs.chmodSync(dir, 0o700);
    } catch (error) {
      // Volumes persistentes de hospedagens podem montar a raiz com permissões
      // controladas pelo host. Não falhe a inicialização por EPERM apenas na raiz;
      // continue restringindo todas as pastas e arquivos internos.
      if (dir !== root || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
    }
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) fs.chmodSync(full, 0o600);
    }
  };
  if (fs.lstatSync(root).isSymbolicLink()) return; // a raiz configurada é um link: não percorre
  visit(root);
}

export type WhatsAppStatus = {
  connected: boolean; connecting: boolean; hasQr: boolean; socketAvailable: boolean;
  lastConnectionDiagnosis: Record<string, unknown> | null;
  /** F1.7: próxima tentativa automática ou motivo de não tentar. */
  reconnect?: unknown;
};

/** S1: GET /api/whatsapp/status, só para administrador (sem sessão o requireAuth já deu 401). */
export function whatsappStatusHandler(getStatus: () => WhatsAppStatus, currentUser: (req: Request) => UserLike) {
  return (req: Request, res: Response) => {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: 'Sessão expirada. Entre novamente.' });
    if (user.role !== 'admin') return res.status(403).json({ error: 'Somente o administrador pode ver o diagnóstico do WhatsApp.' });
    return res.json(getStatus());
  };
}

type SocketLike = { data: { crmUser?: UserLike }; emit: (event: string, payload?: unknown) => unknown };

/** S7: eventos sensíveis (como o QR Code, que permite parear o número) só para administradores. */
export function emitToAdmins(sockets: Iterable<SocketLike>, event: string, payload?: unknown) {
  for (const client of sockets) {
    if (client.data.crmUser?.role === 'admin') client.emit(event, payload);
  }
}

/**
 * S7: mensagem de erro vinda do Baileys/WhatsApp antes de ir para log ou diagnóstico.
 * Troca sequências longas de dígitos (números de telefone, ids) e endereços @s.whatsapp.net /
 * @lid por marcadores, e limita o tamanho.
 */
export function sanitizeExternalError(message: unknown): string | null {
  if (typeof message !== 'string' || !message.trim()) return null;
  return message
    .replace(/[\w.+-]*@(s\.whatsapp\.net|lid|hosted\.lid|g\.us|c\.us)/gi, '[jid]')
    .replace(/\d{7,}/g, '[número]')
    .slice(0, 200);
}
