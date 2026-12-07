// Acesso a uma tabela do Excel (pasta de trabalho no OneDrive).
//
// Cada entidade do CRM é uma tabela do Excel com cabeçalho fixo. As três primeiras colunas
// de toda tabela são `rowKey` (organizationId|id, chave única da linha), `organizationId`
// e `id`; a coluna `version` permite detectar alteração concorrente.
//
// O transporte é plugável. O caminho escolhido é o FlowTableTransport
// (power-automate.ts): fluxos do Power Automate na conta do Pedro, com o conector
// Excel Online (Business), sem registro de app no Entra ID.
//
// Limites conhecidos (docs/arquitetura/planilhas-onedrive.md):
// - Excel não tem transação nem trava por linha. As gravações passam por uma fila única
//   por tabela neste processo; isso só é seguro com UMA instância do backend gravando.
// - Leituras trazem a tabela inteira; serve para o piloto, não para grande volume.
export type Cell = string | number | boolean | null;
export type Row = Record<string, string>;

const NEEDS_TEXT_PREFIX = /^(?:[=+\-@\t\r']|\d+$)/;

/**
 * Converte valor do CRM em célula segura. O Excel trata um apóstrofo inicial como
 * "isto é texto" e não o guarda no valor. Recebem apóstrofo:
 * - texto que começaria com =, +, -, @ (evita injeção de fórmula);
 * - texto só com dígitos (telefone não vira número nem notação científica);
 * - texto que já começa com apóstrofo (para o apóstrofo original não sumir).
 * Esse comportamento precisa ser confirmado no primeiro teste real com a planilha
 * (pendência registrada no documento de planilhas).
 */
export function toCell(value: unknown): Cell {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean' || typeof value === 'number') return value;
  const text = String(value);
  return NEEDS_TEXT_PREFIX.test(text) ? "'" + text : text;
}

/** Lê célula de volta como texto. */
export function fromCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value);
}

export const rowKeyOf = (organizationId: string, id: string) => `${organizationId}|${id}`;

export interface TableTransport {
  /** Todas as linhas da tabela, já como texto por coluna. */
  readAll(table: string, columns: readonly string[]): Promise<Row[]>;
  append(table: string, columns: readonly string[], cells: Record<string, Cell>): Promise<void>;
  /** Substitui a linha cuja coluna rowKey é igual a `rowKey`. */
  update(table: string, columns: readonly string[], rowKey: string, cells: Record<string, Cell>): Promise<void>;
}

export class ExcelTable {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly transport: TableTransport,
    private readonly tableName: string,
    readonly columns: readonly string[]
  ) {
    if (columns[0] !== 'rowKey' || columns[1] !== 'organizationId' || columns[2] !== 'id') {
      throw new Error(`Tabela ${tableName}: as três primeiras colunas devem ser rowKey, organizationId e id.`);
    }
  }

  readAll(): Promise<Row[]> {
    return this.transport.readAll(this.tableName, this.columns);
  }

  append(record: Record<string, unknown>): Promise<void> {
    return this.transport.append(this.tableName, this.columns, this.toCells(record));
  }

  update(record: Record<string, unknown>): Promise<void> {
    const cells = this.toCells(record);
    return this.transport.update(this.tableName, this.columns, rowKeyOf(String(record.organizationId), String(record.id)), cells);
  }

  /** Serializa operações de escrita desta tabela dentro do processo. */
  exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private toCells(record: Record<string, unknown>): Record<string, Cell> {
    const withKey: Record<string, unknown> = { ...record, rowKey: rowKeyOf(String(record.organizationId), String(record.id)) };
    return Object.fromEntries(this.columns.map(name => [name, toCell(withKey[name])]));
  }
}
