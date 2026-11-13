import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export type PersistedConversation = {
  id: string;
  name: string;
  phone: string;
  lastMessage: string;
  time: string;
  unread: number;
  messages: any[];
};

export type PersistedAssignment = {
  assignedTo: string | null;
  assignedName: string | null;
  assignedAt: string | null;
  status: 'queue' | 'in_progress' | 'waiting' | 'closed';
};

const dataDir = path.resolve(process.env.CRM_DATA_DIR || path.join(process.cwd(), 'data'));
fs.mkdirSync(dataDir, { recursive: true });
const dbPath = path.resolve(process.env.CRM_DATABASE_PATH || path.join(dataDir, 'conversacrm.sqlite'));
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

export const database = new Database(dbPath);
database.pragma('journal_mode = WAL');
database.pragma('synchronous = FULL');
database.pragma('foreign_keys = ON');
database.pragma('busy_timeout = 5000');

database.exec(`
  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    data_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS conversation_assignments (
    conversation_id TEXT PRIMARY KEY,
    assigned_to TEXT,
    assigned_name TEXT,
    assigned_at TEXT,
    status TEXT NOT NULL CHECK (status IN ('queue', 'in_progress', 'waiting', 'closed')),
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_assignments_assigned_to
    ON conversation_assignments(assigned_to);
`);

const upsertConversation = database.prepare(`
  INSERT INTO conversations (id, data_json, updated_at)
  VALUES (@id, @data_json, @updated_at)
  ON CONFLICT(id) DO UPDATE SET
    data_json = excluded.data_json,
    updated_at = excluded.updated_at
`);
const upsertAssignment = database.prepare(`
  INSERT INTO conversation_assignments
    (conversation_id, assigned_to, assigned_name, assigned_at, status, updated_at)
  VALUES (@id, @assignedTo, @assignedName, @assignedAt, @status, @updatedAt)
  ON CONFLICT(conversation_id) DO UPDATE SET
    assigned_to = excluded.assigned_to,
    assigned_name = excluded.assigned_name,
    assigned_at = excluded.assigned_at,
    status = excluded.status,
    updated_at = excluded.updated_at
`);

export function loadConversations(): PersistedConversation[] {
  const rows = database.prepare('SELECT data_json FROM conversations ORDER BY updated_at DESC').all() as Array<{ data_json: string }>;
  return rows.flatMap(row => {
    try {
      const parsed = JSON.parse(row.data_json);
      return parsed && typeof parsed.id === 'string' && Array.isArray(parsed.messages) ? [parsed as PersistedConversation] : [];
    } catch {
      console.error('[CRM][database] Registro de conversa inválido ignorado durante leitura.');
      return [];
    }
  });
}

export function saveConversation(conversation: PersistedConversation): void {
  upsertConversation.run({
    id: conversation.id,
    data_json: JSON.stringify(conversation),
    updated_at: new Date().toISOString()
  });
}

export function loadAssignments(): Array<[string, PersistedAssignment]> {
  const rows = database.prepare('SELECT conversation_id, assigned_to, assigned_name, assigned_at, status FROM conversation_assignments').all() as Array<{
    conversation_id: string; assigned_to: string | null; assigned_name: string | null;
    assigned_at: string | null; status: PersistedAssignment['status'];
  }>;
  return rows.map(row => [row.conversation_id, {
    assignedTo: row.assigned_to,
    assignedName: row.assigned_name,
    assignedAt: row.assigned_at,
    status: row.status
  }] as [string, PersistedAssignment]);
}

export function saveAssignments(records: Array<[string, PersistedAssignment]>): void {
  const writeAll = database.transaction(() => {
    const updatedAt = new Date().toISOString();
    for (const [id, assignment] of records) upsertAssignment.run({ id, ...assignment, updatedAt });
  });
  writeAll();
}

export function migrateLegacyJson(): void {
  const legacyConversations = path.join(dataDir, 'conversations.json');
  const legacyAssignments = path.join(dataDir, 'conversation-assignments.json');
  const conversationCount = (database.prepare('SELECT COUNT(*) AS count FROM conversations').get() as { count: number }).count;
  const assignmentCount = (database.prepare('SELECT COUNT(*) AS count FROM conversation_assignments').get() as { count: number }).count;

  const migrate = database.transaction(() => {
    if (conversationCount === 0 && fs.existsSync(legacyConversations)) {
      const rows = JSON.parse(fs.readFileSync(legacyConversations, 'utf8'));
      if (!Array.isArray(rows)) throw new Error('O arquivo legado de conversas não contém uma lista.');
      for (const row of rows) {
        if (!row || typeof row.id !== 'string' || !Array.isArray(row.messages)) continue;
        upsertConversation.run({ id: row.id, data_json: JSON.stringify(row), updated_at: new Date().toISOString() });
      }
    }
    if (assignmentCount === 0 && fs.existsSync(legacyAssignments)) {
      const rows = JSON.parse(fs.readFileSync(legacyAssignments, 'utf8'));
      if (!rows || typeof rows !== 'object' || Array.isArray(rows)) throw new Error('O arquivo legado de atribuições tem formato inválido.');
      for (const [id, value] of Object.entries(rows)) {
        const item = value as any;
        if (!item || !['queue', 'in_progress', 'waiting', 'closed'].includes(item.status)) continue;
        upsertAssignment.run({
          id,
          assignedTo: typeof item.assignedTo === 'string' ? item.assignedTo : null,
          assignedName: typeof item.assignedName === 'string' ? item.assignedName : null,
          assignedAt: typeof item.assignedAt === 'string' ? item.assignedAt : null,
          status: item.status,
          updatedAt: new Date().toISOString()
        });
      }
    }
  });
  migrate();
}
