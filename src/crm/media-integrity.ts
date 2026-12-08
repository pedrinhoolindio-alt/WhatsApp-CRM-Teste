// F1.6: integridade dos anexos guardados em data/media.
// Cada anexo novo leva o SHA-256 do arquivo no índice (media-index.json). Antes de entregar
// um anexo, o servidor confere tamanho e hash: um arquivo trocado, truncado ou corrompido
// nunca é entregue como se fosse o original. Na partida, uma auditoria lista anexos ausentes,
// corrompidos e arquivos sem índice, e calcula o hash dos anexos antigos que ainda não o têm.
// Nada é apagado, exceto restos de download interrompido (.part) com mais de uma hora.
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import type { StoredMediaAttachment } from './types.js';

export type MediaFileState = 'ok' | 'unverified' | 'missing' | 'not_file' | 'invalid_path' | 'size_mismatch' | 'hash_mismatch';

export type MediaFileCheck = { state: MediaFileState; filePath: string; sha256?: string };

export type MediaAuditReport = {
  checkedAt: string;
  total: number;
  ok: number;
  /** Anexos antigos que ganharam hash nesta auditoria. */
  hashed: number;
  missing: string[];
  corrupt: { id: string; reason: 'size_mismatch' | 'hash_mismatch' | 'not_file' | 'invalid_path' }[];
  /** Arquivos na pasta de anexos que nenhum registro do índice usa. Não são apagados. */
  orphanFiles: number;
  /** Restos de download interrompido (.part) removidos. */
  partialFilesRemoved: number;
};

export const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const PARTIAL_MAX_AGE_MS = 60 * 60 * 1000;

export function sha256Of(buffer: Buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** Caminho do arquivo do anexo, ou null quando o nome escaparia da pasta de anexos. */
export function mediaFilePath(mediaDir: string, media: Pick<StoredMediaAttachment, 'storageName'>) {
  const root = path.resolve(mediaDir);
  const filePath = path.resolve(mediaDir, media.storageName);
  return filePath.startsWith(root + path.sep) ? filePath : null;
}

/**
 * Confere um anexo contra o índice. 'unverified' = tamanho certo, mas o registro é anterior ao
 * hash; o sha256 calculado volta junto para quem quiser completá-lo.
 */
export async function verifyMediaFile(mediaDir: string, media: StoredMediaAttachment): Promise<MediaFileCheck> {
  const filePath = mediaFilePath(mediaDir, media);
  if (!filePath) return { state: 'invalid_path', filePath: '' };
  let stat: fs.Stats;
  try {
    stat = await fs.promises.lstat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { state: 'missing', filePath };
    throw error;
  }
  if (!stat.isFile()) return { state: 'not_file', filePath };
  if (stat.size !== media.size) return { state: 'size_mismatch', filePath };
  const sha256 = await sha256File(filePath);
  if (!media.sha256) return { state: 'unverified', filePath, sha256 };
  return { state: sha256 === media.sha256 ? 'ok' : 'hash_mismatch', filePath, sha256 };
}

/**
 * Lembra os arquivos já conferidos (pelo inode, tamanho e data de alteração) para não recalcular
 * o hash a cada download. Qualquer alteração no arquivo invalida a lembrança.
 */
export function createMediaVerifier(mediaDir: string) {
  const verified = new Map<string, string>();
  const fingerprint = (stat: fs.Stats) => `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  return async (media: StoredMediaAttachment): Promise<MediaFileCheck> => {
    const filePath = mediaFilePath(mediaDir, media);
    if (filePath) {
      const stat = await fs.promises.lstat(filePath).catch(() => null);
      if (stat?.isFile() && verified.get(media.id) === fingerprint(stat) + ':' + (media.sha256 ?? '')) return { state: media.sha256 ? 'ok' : 'unverified', filePath };
    }
    const check = await verifyMediaFile(mediaDir, media);
    if (check.state === 'ok' || check.state === 'unverified') {
      const stat = await fs.promises.lstat(check.filePath).catch(() => null);
      if (stat?.isFile()) verified.set(media.id, fingerprint(stat) + ':' + (media.sha256 ?? ''));
    } else {
      verified.delete(media.id);
    }
    return check;
  };
}

/**
 * Auditoria da pasta de anexos. Não altera o índice: devolve em `hashes` o sha256 dos anexos
 * antigos que estão íntegros em tamanho, para o servidor gravar (ou descartar se falhar).
 */
export async function auditMediaStore(mediaDir: string, mediaFiles: Map<string, StoredMediaAttachment>, now = Date.now()) {
  const report: MediaAuditReport = { checkedAt: new Date(now).toISOString(), total: mediaFiles.size, ok: 0, hashed: 0, missing: [], corrupt: [], orphanFiles: 0, partialFilesRemoved: 0 };
  const hashes = new Map<string, string>();
  for (const media of mediaFiles.values()) {
    const check = await verifyMediaFile(mediaDir, media);
    if (check.state === 'ok') report.ok++;
    else if (check.state === 'unverified') { report.ok++; hashes.set(media.id, check.sha256!); }
    else if (check.state === 'missing') report.missing.push(media.id);
    else report.corrupt.push({ id: media.id, reason: check.state });
  }

  const referenced = new Set([...mediaFiles.values()].map(media => media.storageName));
  let entries: fs.Dirent[] = [];
  try {
    entries = await fs.promises.readdir(mediaDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
  }
  for (const entry of entries) {
    if (referenced.has(entry.name)) continue;
    const fullPath = path.join(mediaDir, entry.name);
    if (entry.isFile() && entry.name.endsWith('.part')) {
      const stat = await fs.promises.stat(fullPath).catch(() => null);
      // Um download em andamento também usa .part: só remove os que pararam há mais de 1 hora.
      if (stat && now - stat.mtimeMs > PARTIAL_MAX_AGE_MS) {
        await fs.promises.rm(fullPath, { force: true });
        report.partialFilesRemoved++;
      }
      continue;
    }
    report.orphanFiles++;
  }
  return { report, hashes };
}

/** Resumo para o log, sem nomes de arquivo nem dados de contato. */
export function describeMediaAudit(report: MediaAuditReport) {
  return {
    total: report.total,
    ok: report.ok,
    hashed: report.hashed,
    missing: report.missing.length,
    corrupt: report.corrupt.length,
    orphanFiles: report.orphanFiles,
    partialFilesRemoved: report.partialFilesRemoved
  };
}
