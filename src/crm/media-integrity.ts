// F1.6: integridade dos anexos guardados em data/media.
// Cada anexo novo leva o SHA-256 do arquivo no índice (media-index.json). Antes de entregar
// um anexo, o servidor confere tamanho e hash: um arquivo trocado, truncado ou corrompido
// nunca é entregue como se fosse o original. Na partida, uma auditoria lista anexos ausentes,
// corrompidos e arquivos sem índice, e calcula o hash dos anexos antigos que ainda não o têm.
// Nada é apagado, exceto restos de download interrompido (.part) que não estão em andamento
// e pararam há mais de uma hora. O download entrega exatamente os bytes conferidos.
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

/**
 * Caminho do arquivo do anexo, ou null quando o nome não é um nome simples de arquivo.
 * F1.6: só nomes sem separador são aceitos, então não há diretório intermediário dentro da
 * pasta de anexos que possa ser um link para fora; o arquivo final é aberto com O_NOFOLLOW.
 */
export function mediaFilePath(mediaDir: string, media: Pick<StoredMediaAttachment, 'storageName'>) {
  const name = media.storageName;
  if (typeof name !== 'string' || !name || name === '.' || name === '..' || /[\\/\0]/.test(name)) return null;
  return path.join(path.resolve(mediaDir), name);
}

const OPEN_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);

/**
 * Abre o anexo uma única vez (sem seguir link) e confere pelo mesmo descritor.
 * Com `keepBytes`, devolve em `bytes` exatamente o conteúdo que foi conferido: é o que a rota
 * de download envia, então nada lido fora da conferência chega ao cliente, mesmo que o
 * arquivo seja trocado ou truncado depois. Sem `keepBytes` (auditoria), só calcula o hash.
 * 'unverified' = tamanho certo, mas o registro é anterior ao hash.
 */
export async function verifyMediaFile(mediaDir: string, media: StoredMediaAttachment, keepBytes = false): Promise<MediaFileCheck & { bytes?: Buffer }> {
  const filePath = mediaFilePath(mediaDir, media);
  if (!filePath) return { state: 'invalid_path', filePath: '' };
  let handle: fs.promises.FileHandle;
  try {
    handle = await fs.promises.open(filePath, OPEN_FLAGS);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') return { state: 'missing', filePath };
    if (code === 'ELOOP' || code === 'EISDIR' || code === 'ENOTDIR') return { state: 'not_file', filePath };
    throw error;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return { state: 'not_file', filePath };
    if (stat.size !== media.size) return { state: 'size_mismatch', filePath };
    const hash = createHash('sha256');
    let length = 0;
    let bytes: Buffer | undefined;
    if (keepBytes) {
      bytes = await handle.readFile();
      hash.update(bytes);
      length = bytes.length;
    } else {
      for await (const chunk of handle.createReadStream({ autoClose: false })) { hash.update(chunk as Buffer); length += (chunk as Buffer).length; }
    }
    // Truncado ou aumentado durante a leitura.
    if (length !== media.size) return { state: 'size_mismatch', filePath };
    const sha256 = hash.digest('hex');
    if (!media.sha256) return { state: 'unverified', filePath, sha256, bytes };
    if (sha256 !== media.sha256) return { state: 'hash_mismatch', filePath, sha256 };
    return { state: 'ok', filePath, sha256, bytes };
  } finally {
    await handle.close();
  }
}

/**
 * F1.6: downloads em andamento neste processo. O recebimento registra o nome do .part antes
 * de criá-lo e tira ao terminar; a auditoria nunca apaga um nome registrado aqui.
 */
const activePartials = new Set<string>();
export function trackPartialFile(name: string) {
  activePartials.add(name);
  return () => { activePartials.delete(name); };
}
export function isPartialFileActive(name: string) {
  return activePartials.has(name);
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
      // Download em andamento neste processo nunca é apagado, por mais antigo que seja.
      if (isPartialFileActive(entry.name)) continue;
      const stat = await fs.promises.lstat(fullPath).catch(() => null);
      // Sem registro de download ativo: só remove o que parou há mais de 1 hora (proteção
      // extra caso outro processo esteja usando a mesma pasta, o que não é suportado).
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
