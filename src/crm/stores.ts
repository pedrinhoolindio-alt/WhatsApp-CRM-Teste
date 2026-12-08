// Leitura e gravação dos arquivos locais do CRM (atribuições, contatos e índice de anexos).
// Extraído do server.ts na F1.4 sem mudar comportamento: mesmos formatos, mesmas
// validações e gravação atômica (arquivo .tmp + rename).
import fs from 'fs';
import path from 'path';
import type { AssignmentRecord, StoredContact, StoredMediaAttachment } from './types.js';

const ASSIGNMENT_STATUSES = ['queue', 'in_progress', 'waiting', 'closed'];
const MEDIA_KINDS = ['image', 'video', 'audio', 'document', 'sticker'];

export function loadAssignmentsFile(file: string, target: Map<string, AssignmentRecord>) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (rows && typeof rows === 'object' && !Array.isArray(rows)) for (const [id, value] of Object.entries(rows)) {
      const item = value as any;
      if (item && ASSIGNMENT_STATUSES.includes(item.status)) target.set(id, { assignedTo: typeof item.assignedTo === 'string' ? item.assignedTo : null, assignedName: typeof item.assignedName === 'string' ? item.assignedName : null, assignedAt: typeof item.assignedAt === 'string' ? item.assignedAt : null, status: item.status });
    }
  } catch { /* Assignment file is created on first update. */ }
}

export function saveAssignmentsFile(file: string, source: Map<string, AssignmentRecord>) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(Object.fromEntries(source), null, 2), { mode: 0o600 });
  fs.renameSync(temp, file);
}

export function contactKey(phone: string, jid: string) {
  return phone ? phone.replace(/\D/g, '') : jid;
}

export function loadContactsFile(file: string, target: Map<string, StoredContact>) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!fs.existsSync(file)) return;
    const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (row?.id && row?.jid) target.set(String(row.id), row as StoredContact);
      }
    }
  } catch (error) {
    console.error('[CRM][contacts] Não foi possível carregar cadastros:', error);
  }
}

export function persistContactsFile(file: string, source: Map<string, StoredContact>) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tempFile = file + '.tmp';
    fs.writeFileSync(tempFile, JSON.stringify([...source.values()], null, 2), 'utf8');
    fs.renameSync(tempFile, file);
  } catch (error) {
    console.error('[CRM][contacts] Não foi possível salvar cadastros:', error);
    throw error;
  }
}

/** Cria ou atualiza o contato em memória (não grava em disco). */
export function upsertContactIn(contacts: Map<string, StoredContact>, input: { jid: string; phone?: string; whatsappName?: string }, now = new Date()) {
  const phone = (input.phone || '').replace(/\D/g, '');
  const id = contactKey(phone, input.jid);
  const previous = contacts.get(id) || [...contacts.values()].find(c =>
    (phone && c.phone === phone) || c.jid === input.jid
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
  try {
    fs.mkdirSync(mediaDir, { recursive: true });
    if (!fs.existsSync(file)) return;

    const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(rows)) return;

    for (const row of rows) {
      const validId = typeof row?.id === 'string' && /^[0-9a-f-]{36}$/i.test(row.id);
      const validStorageName = typeof row?.storageName === 'string' && /^[0-9a-f-]{36}\.[a-z0-9]{1,12}$/i.test(row.storageName);
      if (!validId || !validStorageName || !MEDIA_KINDS.includes(row.kind)) continue;
      if (!Number.isFinite(Number(row.size)) || Number(row.size) < 0) continue;
      target.set(row.id, row as StoredMediaAttachment);
    }
  } catch (error) {
    console.error('[CRM][media] Não foi possível carregar o índice de anexos:', error);
  }
}

export function persistMediaIndexFile(file: string, source: Map<string, StoredMediaAttachment>) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tempFile = file + '.tmp';
  fs.writeFileSync(tempFile, JSON.stringify([...source.values()], null, 2), 'utf8');
  fs.renameSync(tempFile, file);
}
