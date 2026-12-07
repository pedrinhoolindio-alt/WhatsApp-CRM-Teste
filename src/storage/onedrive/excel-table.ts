// Acesso a uma tabela do Excel (pasta de trabalho no OneDrive) via Microsoft Graph.
//
// Cada entidade do CRM é uma tabela do Excel com uma linha de cabeçalho fixa. A primeira
// coluna de toda tabela é `organizationId` e a segunda é `id`; a coluna `version` permite
// detectar alteração concorrente.
//
// Limites conhecidos (documentados em docs/arquitetura/planilhas-onedrive.md):
// - Excel não tem transação nem trava por linha. As gravações passam por uma fila única
//   por tabela neste processo; isso só é seguro com UMA instância do backend gravando.
// - Leituras trazem a tabela inteira em páginas; serve para o piloto, não para grande volume.
import { GraphClient } from './graph-client.js';

export type Cell = string | number | boolean | null;

const NEEDS_TEXT_PREFIX = /^(?:[=+\-@\t\r']|\d+$)/;

/**
 * Converte valor do CRM em célula segura. O Excel trata um apóstrofo inicial como
 * "isto é texto" e não o guarda no valor. Recebem apóstrofo:
 * - texto que começaria com =, +, -, @ (evita injeção de fórmula);
 * - texto só com dígitos (telefone não vira número nem notação científica);
 * - texto que já começa com apóstrofo (para o apóstrofo original não sumir).
 * O comportamento do apóstrofo pela API do Graph precisa ser confirmado no primeiro
 * teste real (pendência registrada no documento de planilhas).
 */
export function toCell(value: unknown): Cell {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean' || typeof value === 'number') return value;
  const text = String(value);
  return NEEDS_TEXT_PREFIX.test(text) ? "'" + text : text;
}

/** Lê célula de volta como texto. */
export function fromCell(value: Cell | undefined): string {
  if (value === null || value === undefined) return '';
  return String(value);
}

type RowsPage = { value: Array<{ index: number; values: Cell[][] }>; '@odata.nextLink'?: string };

export class ExcelTable {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly client: GraphClient,
    /** Ex.: /me/drive/items/{id-da-pasta-de-trabalho} */
    private readonly workbookPath: string,
    private readonly tableName: string,
    readonly columns: readonly string[],
    private readonly pageSize = 500
  ) {
    if (columns[0] !== 'organizationId' || columns[1] !== 'id') throw new Error(`Tabela ${tableName}: as duas primeiras colunas devem ser organizationId e id.`);
  }

  private get rowsPath() {
    return `${this.workbookPath}/workbook/tables/${encodeURIComponent(this.tableName)}/rows`;
  }

  /** Todas as linhas, com o índice de cada uma na tabela (0 = primeira linha de dados). */
  async readAll(): Promise<Array<{ index: number; record: Record<string, string> }>> {
    const out: Array<{ index: number; record: Record<string, string> }> = [];
    for (let skip = 0; ; skip += this.pageSize) {
      const page = await this.client.json<RowsPage>('GET', `${this.rowsPath}?$top=${this.pageSize}&$skip=${skip}`);
      for (const row of page.value) {
        const values = row.values[0] ?? [];
        out.push({ index: row.index, record: Object.fromEntries(this.columns.map((name, i) => [name, fromCell(values[i])])) });
      }
      if (page.value.length < this.pageSize) return out;
    }
  }

  async append(record: Record<string, unknown>): Promise<void> {
    await this.client.json('POST', this.rowsPath, { values: [this.toRow(record)] });
  }

  async replaceAt(index: number, record: Record<string, unknown>): Promise<void> {
    await this.client.json('PATCH', `${this.rowsPath}/itemAt(index=${index})`, { values: [this.toRow(record)] });
  }

  /** Serializa operações de escrita desta tabela dentro do processo. */
  exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private toRow(record: Record<string, unknown>): Cell[] {
    return this.columns.map(name => toCell(record[name]));
  }
}
