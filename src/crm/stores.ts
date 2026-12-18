// Leitura e gravação dos arquivos locais do CRM (atribuições, contatos e índice de anexos).
// F1.6: arquivo ausente é permitido; arquivo ilegível/corrompido interrompe a partida para
// impedir que o CRM suba vazio e sobrescreva dados que ainda podem ser recuperados.
import { companyOfId, scopedId } from './company-scope.js';
import fs from 'fs';
import path from 'path';
import type { AssignmentRecord, StoredContact, StoredMediaAttachment } from './types.js';

const ASSIGNMENT_STATUSES = ['queue', 'in_progress', 'waiting', 'closed'];
const MEDIA_KINDS = ['image', 'video', 'audio', 'document', 'sticker'];

export class LocalStoreReadError extends Error {
  constructor(file: string, reason: 'corrompido' | 'não pôde ser lido') {
    super(`Arquivo local ${reason}: ${file}. O CRM não continuará para evitar sobrescrever dados. Restaure ou corrija o arquivo antes de reiniciar.`);
    this.name = 'LocalStoreReadError';
  }
}

/** Lê JSON sem transformar falha de leitura ou corrupção em um armazenamento vazio. */
export function readJsonStore(file: string): unknown | null {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw new LocalStoreReadError(file, 'não pôde ser lido');
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null) throw new Error('Raiz JSON nula.');
    return parsed;
  } catch {
    // O arquivo original permanece intacto no caminho original para recuperação manual.
    throw new LocalStoreReadError(file, 'corrompido');
  }
}

export function writeJsonAtomically(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.tmp';
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(temp, 'w', 0o600);
    fs.fchmodSync(descriptor, 0o600);
    fs.writeFileSync(descriptor, JSON.stringify(value, null, 2), 'utf8');
    // Garante que o conteúdo temporário foi enviado ao sistema de arquivos antes do rename.
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.renameSync(temp, file);
    fs.chmodSync(file, 0o600);
    // Em sistemas que permitem fsync em diretório, persiste também a troca do nome.
    let directory: number | undefined;
    try {
      directory = fs.openSync(path.dirname(file), 'r');
      fs.fsyncSync(directory);
    } catch {
      // Alguns sistemas/FS não suportam fsync de diretório; o arquivo já foi sincronizado.
    } finally {
      if (directory !== undefined) fs.closeSync(directory);
    }
  } catch (error) {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch {}
    }
    try { fs.rmSync(temp, { force: true }); } catch {}
    throw error;
  }
}

function requireArray(value: unknown, file: string): unknown[] {
  if (!Array.isArray(value)) throw new LocalStoreReadError(file, 'corrompido');
  return value;
}

export function loadAssignmentsFile(file: string, target: Map<string, AssignmentRecord>) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const rows = readJsonStore(file);
  if (rows === null) return;
  if (!rows || typeof rows !== 'object' || Array.isArray(rows)) throw new LocalStoreReadError(file, 'corrompido');
  for (const [id, value] of Object.entries(rows)) {
    const item = value as any;
    const nullableStrings = ['assignedTo', 'assignedName', 'assignedAt'];
    if (!item || typeof item !== 'object' || Array.isArray(item) || !ASSIGNMENT_STATUSES.includes(item.status)
      || nullableStrings.some(key => item[key] !== undefined && item[key] !== null && typeof item[key] !== 'string')
      || (item.statusVersion !== undefined && !(Number.isSafeInteger(item.statusVersion) && item.statusVersion >= 0))
      || (item.statusChangedAt !== undefined && item.statusChangedAt !== null && typeof item.statusChangedAt !== 'string')
      || (item.observations !== undefined && (typeof item.observations !== 'string' || item.observations.length > 2000))
      || ['firstReplyAt', 'lastCustomerMessageAt', 'lastReplyAt'].some(key => item[key] !== undefined && (typeof item[key] !== 'string' || !Number.isFinite(Date.parse(item[key]))))
      || (item.serviceEvents !== undefined && (!Array.isArray(item.serviceEvents) || item.serviceEvents.some((event: any) =>
        !event || typeof event !== 'object' || Array.isArray(event)
        || !['queue_entered', 'claimed', 'assigned', 'waiting_started', 'resumed', 'closed'].includes(event.type)
        || typeof event.at !== 'string' || !Number.isFinite(Date.parse(event.at))
        || (event.actorId !== null && typeof event.actorId !== 'string')
        || (event.assignedTo !== null && typeof event.assignedTo !== 'string'))))) {
      throw new LocalStoreReadError(file, 'corrompido');
    }
    target.set(id, {
      assignedTo: typeof item.assignedTo === 'string' ? item.assignedTo : null,
      assignedName: typeof item.assignedName === 'string' ? item.assignedName : null,
      assignedAt: typeof item.assignedAt === 'string' ? item.assignedAt : null,
      status: item.status,
      ...(item.statusVersion !== undefined ? { statusVersion: item.statusVersion } : {}),
      ...(typeof item.statusChangedAt === 'string' ? { statusChangedAt: item.statusChangedAt } : {}),
      ...(typeof item.observations === 'string' ? { observations: item.observations } : {}),
      ...(typeof item.firstReplyAt === 'string' ? { firstReplyAt: item.firstReplyAt } : {}),
      ...(typeof item.lastCustomerMessageAt === 'string' ? { lastCustomerMessageAt: item.lastCustomerMessageAt } : {}),
      ...(typeof item.lastReplyAt === 'string' ? { lastReplyAt: item.lastReplyAt } : {}),
      ...(typeof item.closeReason === 'string' ? { closeReason: item.closeReason.slice(0, 60) } : {}),
      ...(typeof item.closeNote === 'string' ? { closeNote: item.closeNote.slice(0, 1000) } : {}),
      ...(['quente', 'morna', 'fria'].includes(item.heat) ? { heat: item.heat } : {}),
      ...(typeof item.heatReason === 'string' ? { heatReason: item.heatReason.slice(0, 300) } : {}),
      ...(typeof item.stagePoint === 'string' ? { stagePoint: item.stagePoint.slice(0, 60) } : {}),
      ...(typeof item.heatAt === 'string' ? { heatAt: item.heatAt } : {}),
      ...(item.serviceEvents !== undefined ? { serviceEvents: item.serviceEvents } : {})
    });
  }
}

export function saveAssignmentsFile(file: string, source: Map<string, AssignmentRecord>) {
  writeJsonAtomically(file, Object.fromEntries(source));
}

export function contactKey(phone: string, jid: string) {
  return phone ? phone.replace(/\D/g, '') : jid;
}

export function loadContactsFile(file: string, target: Map<string, StoredContact>) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const value = readJsonStore(file);
  if (value === null) return;
  const rows = requireArray(value, file);
  for (const row of rows) {
    const item = row as any;
    if (!item || typeof item !== 'object' || Array.isArray(item)
      || ['id', 'jid', 'phone', 'whatsappName', 'crmName', 'updatedAt'].some(key => typeof item[key] !== 'string' || !item[key] && ['id', 'jid'].includes(key))) {
      throw new LocalStoreReadError(file, 'corrompido');
    }
    target.set(item.id, item as StoredContact);
  }
}

export function persistContactsFile(file: string, source: Map<string, StoredContact>) {
  try {
    writeJsonAtomically(file, [...source.values()]);
  } catch (error) {
    console.error('[CRM][contacts] Não foi possível salvar cadastros:', error);
    throw error;
  }
}

/** Cria ou atualiza o contato em memória (não grava em disco). */
export function upsertContactIn(contacts: Map<string, StoredContact>, input: { jid: string; phone?: string; whatsappName?: string; companyId?: string }, now = new Date()) {
  const phone = (input.phone || '').replace(/\D/g, '');
  // Multiempresa: o contato é da empresa (id com a marca dela; empresa 1 = id de sempre).
  const id = scopedId(contactKey(phone, input.jid), input.companyId);
  const company = companyOfId(id);
  const previous = contacts.get(id) || [...contacts.values()].find(c =>
    companyOfId(c.id) === company && ((phone && c.phone === phone) || c.jid === input.jid)
  );
  const contact: StoredContact = {
    id: previous?.id || id,
    jid: input.jid || previous?.jid || '',
    phone: phone || previous?.phone || '',
    whatsappName: input.whatsappName?.trim() || previous?.whatsappName || '',
    crmName: previous?.crmName || '',
    updatedAt: now.toISOString()
  };
  contacts.set(contact.id, contact);
  return contact;
}

export function loadMediaIndexFile(file: string, mediaDir: string, target: Map<string, StoredMediaAttachment>) {
  fs.mkdirSync(mediaDir, { recursive: true });
  const value = readJsonStore(file);
  if (value === null) return;
  const rows = requireArray(value, file);
  for (const row of rows) {
    const item = row as any;
    const validId = typeof item?.id === 'string' && /^[0-9a-f-]{36}$/i.test(item.id);
    const validStorageName = typeof item?.storageName === 'string' && /^[0-9a-f-]{36}\.[a-z0-9]{1,12}$/i.test(item.storageName);
    const validText = ['originalName', 'mimetype', 'url', 'createdAt'].every(key => typeof item?.[key] === 'string');
    if (!validId || !validStorageName || !MEDIA_KINDS.includes(item?.kind)
      || !Number.isFinite(item?.size) || item.size < 0 || !validText
      || (item.sha256 !== undefined && (typeof item.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(item.sha256)))) {
      throw new LocalStoreReadError(file, 'corrompido');
    }
    target.set(item.id, item as StoredMediaAttachment);
  }
}

export function persistMediaIndexFile(file: string, source: Map<string, StoredMediaAttachment>) {
  writeJsonAtomically(file, [...source.values()]);
}
