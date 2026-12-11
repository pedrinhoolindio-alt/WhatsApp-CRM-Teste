// F1.6: integridade dos anexos guardados em data/media.
// Cada anexo novo leva o SHA-256 do arquivo no índice (media-index.json). Antes de entregar
// um anexo, o servidor confere tamanho e hash: um arquivo trocado, truncado ou corrompido
// nunca é entregue como se fosse o original. Na partida, uma auditoria lista anexos ausentes,
// corrompidos e arquivos sem índice, e calcula o hash dos anexos antigos que ainda não o têm.
// Nada é apagado, exceto restos de download interrompido (.part) que não estão em andamento
// e pararam há mais de uma hora. O download entrega exatamente os bytes conferidos.
// F1.7: a pasta de anexos fica só para o dono do processo (0700, conferida antes de o servidor
// atender; sem isso o CRM não sobe), arquivos 0600 (a auditoria corrige os antigos) e a auditoria conta entradas do índice que nenhuma mensagem
// usa, sem apagar nada: a política de retenção ainda não foi decidida.
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import type { StoredConversation, StoredMediaAttachment } from './types.js';

/** F1.7: anexos são dados de contato; só o usuário do processo lê a pasta e os arquivos. */
export const MEDIA_DIR_MODE = 0o700;
export const MEDIA_FILE_MODE = 0o600;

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
  /** F1.7: arquivos que estavam legíveis por outros usuários e foram restritos (0600). */
  permissionsFixed: number;
  /** F1.7: arquivos cuja permissão não pôde ser conferida ou restrita (erro de acesso ou de E/S). */
  permissionErrors: number;
  /** F1.7: entradas do índice sem mensagem que as use (ver unreferencedMedia). */
  unreferenced?: UnreferencedMediaReport;
};

export type UnreferencedMediaReport = {
  /** false quando o histórico em memória não é completo e a contagem não seria confiável. */
  known: boolean;
  reason?: 'historico_incompleto';
  /** Entradas sem mensagem, mais antigas que o prazo de carência. Não são apagadas. */
  count: number;
  ids: string[];
  graceHours: number;
  checkedAt: string;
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
  const report: MediaAuditReport = { checkedAt: new Date(now).toISOString(), total: mediaFiles.size, ok: 0, hashed: 0, missing: [], corrupt: [], orphanFiles: 0, partialFilesRemoved: 0, permissionsFixed: 0, permissionErrors: 0 };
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
    const fullPath = path.join(mediaDir, entry.name);
    if (entry.isFile()) {
      const result = await restrictFileMode(fullPath);
      if (result === 'fixed') report.permissionsFixed++;
      else if (result === 'error') report.permissionErrors++;
    }
    if (referenced.has(entry.name)) continue;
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

export class MediaDirUnsafeError extends Error {
  constructor(message: string) { super(message); this.name = 'MediaDirUnsafeError'; }
}

type DirFs = Pick<typeof fs, 'mkdirSync' | 'openSync' | 'fstatSync' | 'fchmodSync' | 'closeSync' | 'lstatSync'>;

/**
 * F1.7: garante, antes de o servidor atender, que a pasta de anexos existe e é só do usuário
 * do processo (0700). Cria a pasta se faltar. Abre sem seguir link simbólico e confere e
 * altera pelo mesmo descritor. Qualquer outra situação (link simbólico no lugar da pasta,
 * arquivo com o mesmo nome, falta de acesso, erro ao alterar a permissão ou permissão que
 * continua aberta depois da alteração) lança MediaDirUnsafeError: o CRM não sobe, em vez de
 * seguir guardando anexos numa pasta que outros usuários podem ler.
 * Devolve true quando precisou restringir a permissão.
 */
export function ensureMediaDirPrivate(mediaDir: string, fsImpl: DirFs = fs, platform: NodeJS.Platform = process.platform): boolean {
  const fail = (detail: string) => new MediaDirUnsafeError(`Pasta de anexos (CRM_MEDIA_DIR) insegura: ${detail}. Corrija a pasta e reinicie o CRM.`);
  try {
    fsImpl.mkdirSync(mediaDir, { recursive: true, mode: MEDIA_DIR_MODE });
  } catch (error) {
    throw fail(`não foi possível criar (${(error as NodeJS.ErrnoException)?.code ?? 'erro'})`);
  }
  let fd: number;
  try {
    fd = fsImpl.openSync(mediaDir, fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY ?? 0) | (fs.constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ELOOP' || code === 'ENOTDIR') {
      // No Linux, O_DIRECTORY + O_NOFOLLOW sobre um link dá ENOTDIR; lstat diz o que há ali.
      let isLink = code === 'ELOOP';
      try { isLink = isLink || fsImpl.lstatSync(mediaDir).isSymbolicLink(); } catch { /* mantém */ }
      throw fail(isLink ? 'é um link simbólico; use uma pasta real' : 'existe um arquivo com esse nome');
    }
    throw fail(`não foi possível abrir (${code ?? 'erro'})`);
  }
  try {
    const before = fsImpl.fstatSync(fd);
    if (!before.isDirectory()) throw fail('não é uma pasta');
    // No Windows o modo POSIX não existe (o Node sempre informa 0o777 e fchmod em pasta dá EPERM):
    // quem protege a pasta são as permissões (ACL) do perfil do usuário. Só a conferência de
    // pasta real, sem link, vale ali.
    if (platform === 'win32') return false;
    if ((before.mode & 0o077) === 0) return false;
    try {
      fsImpl.fchmodSync(fd, MEDIA_DIR_MODE);
    } catch (error) {
      throw fail(`não foi possível restringir a permissão para 0700 (${(error as NodeJS.ErrnoException)?.code ?? 'erro'})`);
    }
    const after = fsImpl.fstatSync(fd);
    if ((after.mode & 0o077) !== 0) throw fail('a permissão continua aberta para outros usuários depois da alteração');
    return true;
  } finally {
    fsImpl.closeSync(fd);
  }
}

/**
 * F1.7: restringe um arquivo de anexo a 0600. Abre sem seguir link simbólico e altera pelo
 * descritor. 'skipped' = sumiu, é link ou não é arquivo comum; 'error' = falha de acesso ou de
 * E/S (contada no relatório; a pasta 0700 continua protegendo o arquivo).
 */
async function restrictFileMode(target: string): Promise<'ok' | 'fixed' | 'skipped' | 'error'> {
  let handle: fs.promises.FileHandle;
  try {
    handle = await fs.promises.open(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    return code === 'ENOENT' || code === 'ELOOP' ? 'skipped' : 'error';
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return 'skipped';
    if ((stat.mode & 0o077) === 0) return 'ok';
    await handle.chmod(MEDIA_FILE_MODE);
    return ((await handle.stat()).mode & 0o077) === 0 ? 'fixed' : 'error';
  } catch {
    return 'error';
  } finally {
    await handle.close();
  }
}

export const UNREFERENCED_GRACE_MS = 24 * 60 * 60 * 1000;

/**
 * F1.7: entradas do índice de anexos que nenhuma mensagem usa. Acontece, por exemplo, quando o
 * processo cai entre gravar o arquivo enviado e receber a confirmação do WhatsApp. Só é
 * confiável com o histórico completo em memória (planilhas lidas na partida sem perto do
 * limite de linhas); fora disso devolve known=false. Entradas mais novas que a carência são
 * ignoradas (um envio pode estar em andamento). Nada é apagado aqui.
 */
export function unreferencedMedia(
  mediaFiles: Map<string, StoredMediaAttachment>,
  conversations: Iterable<StoredConversation>,
  { historyComplete, now = Date.now(), graceMs = UNREFERENCED_GRACE_MS }: { historyComplete: boolean; now?: number; graceMs?: number }
): UnreferencedMediaReport {
  const base = { graceHours: Math.round(graceMs / 3_600_000), checkedAt: new Date(now).toISOString() };
  if (!historyComplete) return { known: false, reason: 'historico_incompleto', count: 0, ids: [], ...base };
  const used = new Set<string>();
  for (const conversation of conversations) for (const message of conversation.messages) if (message.attachment?.id) used.add(message.attachment.id);
  const ids: string[] = [];
  for (const media of mediaFiles.values()) {
    if (used.has(media.id)) continue;
    const created = Date.parse(media.createdAt);
    if (Number.isFinite(created) && now - created < graceMs) continue;
    ids.push(media.id);
  }
  // Até 100 ids no status (são UUIDs, sem dado de contato); a contagem é sempre a total.
  return { known: true, count: ids.length, ids: ids.slice(0, 100), ...base };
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
    partialFilesRemoved: report.partialFilesRemoved,
    permissionsFixed: report.permissionsFixed,
    permissionErrors: report.permissionErrors,
    ...(report.unreferenced ? { unreferenced: report.unreferenced.known ? report.unreferenced.count : 'desconhecido' } : {})
  };
}
