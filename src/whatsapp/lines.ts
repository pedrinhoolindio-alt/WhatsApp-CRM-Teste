// Números de WhatsApp do CRM ("linhas"), gravados em data/whatsapp-lines.json.
//
// Compatibilidade: sem o arquivo, existe um número só, "principal", que usa a pasta de sessão
// de sempre (WHATSAPP_AUTH_DIR ou .baileys_auth). Assim a sessão que já está pareada continua
// funcionando sem ler QR de novo. Os números novos ficam em <pasta da sessão>-numeros/<id>.
//
// Cada número pertence a uma empresa (companyId). Por enquanto só existe a empresa 1; o campo
// já existe para a etapa de várias empresas.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { writeJsonAtomically } from '../crm/stores.js';

export const DEFAULT_LINE_ID = 'principal';
export const DEFAULT_COMPANY_ID = 'empresa-1';
export const MAX_LINES = 10;
export const MAX_LINE_NAME = 40;

export type WhatsAppLine = {
  id: string;
  name: string;
  companyId: string;
  /** Ligado: conecta na partida (se já pareado) e reconecta sozinho. Desligado: fica parado. */
  enabled: boolean;
  createdAt: string;
};

const ID_PATTERN = /^[a-z0-9-]{1,40}$/;

export function defaultLines(): WhatsAppLine[] {
  return [{ id: DEFAULT_LINE_ID, name: 'Número principal', companyId: DEFAULT_COMPANY_ID, enabled: true, createdAt: new Date(0).toISOString() }];
}

export function cleanLineName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_LINE_NAME);
  return name || null;
}

function validLine(value: any): value is WhatsAppLine {
  return value && typeof value === 'object'
    && typeof value.id === 'string' && ID_PATTERN.test(value.id)
    && typeof value.name === 'string' && value.name.trim().length > 0
    && typeof value.companyId === 'string' && value.companyId.length > 0
    && typeof value.enabled === 'boolean';
}

/** Pasta das credenciais de cada número. A do principal é a de sempre. */
export function lineAuthDir(baseAuthDir: string, lineId: string): string {
  if (lineId === DEFAULT_LINE_ID) return baseAuthDir;
  return path.join(path.resolve(baseAuthDir) + '-numeros', lineId);
}

export class LinesStore {
  private lines: WhatsAppLine[];

  constructor(private readonly file: string) {
    this.lines = this.read();
  }

  private read(): WhatsAppLine[] {
    if (!fs.existsSync(this.file)) return defaultLines();
    // Arquivo ilegível ou fora do formato: o CRM não sobe (falha fechada), como as contas.
    const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    const list = Array.isArray(parsed?.lines) ? parsed.lines : null;
    if (!list || !list.every(validLine)) throw new Error('data/whatsapp-lines.json está fora do formato esperado.');
    const ids = new Set(list.map((line: WhatsAppLine) => line.id));
    if (ids.size !== list.length) throw new Error('data/whatsapp-lines.json tem números repetidos.');
    return list.map((line: WhatsAppLine) => ({ id: line.id, name: line.name, companyId: line.companyId, enabled: line.enabled, createdAt: typeof line.createdAt === 'string' ? line.createdAt : new Date(0).toISOString() }));
  }

  private save(next: WhatsAppLine[]) {
    writeJsonAtomically(this.file, { version: 1, lines: next });
    this.lines = next;
  }

  list(): WhatsAppLine[] { return this.lines.map(line => ({ ...line })); }

  get(id: string): WhatsAppLine | undefined {
    const line = this.lines.find(item => item.id === id);
    return line ? { ...line } : undefined;
  }

  add(name: string, companyId = DEFAULT_COMPANY_ID): WhatsAppLine {
    if (this.lines.length >= MAX_LINES) throw new Error(`O CRM aceita até ${MAX_LINES} números.`);
    let id = '';
    do { id = 'n-' + randomBytes(5).toString('hex'); } while (this.lines.some(line => line.id === id));
    const line: WhatsAppLine = { id, name, companyId, enabled: true, createdAt: new Date().toISOString() };
    this.save([...this.lines, line]);
    return { ...line };
  }

  update(id: string, patch: { name?: string; enabled?: boolean }): WhatsAppLine {
    const index = this.lines.findIndex(line => line.id === id);
    if (index < 0) throw new Error('Número não encontrado.');
    const next = this.lines.map((line, i) => i === index ? { ...line, ...(patch.name !== undefined ? { name: patch.name } : {}), ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}) } : line);
    this.save(next);
    return { ...next[index] };
  }

  remove(id: string) {
    if (!this.lines.some(line => line.id === id)) return;
    this.save(this.lines.filter(line => line.id !== id));
  }
}
