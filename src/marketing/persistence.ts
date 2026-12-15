import { isCompanyId } from '../accounts/companies-store.js';

/**
 * Minimal PostgreSQL interfaces keep the tenant boundary independently testable
 * and avoid coupling domain code to a specific driver.
 */
export interface MarketingSqlClient {
  query<T = unknown>(sql: string, values?: unknown[]): Promise<{ rows: T[]; rowCount?: number | null }>;
  release(): void;
}

export interface MarketingSqlPool {
  connect(): Promise<MarketingSqlClient>;
}

export interface MarketingTenantTransaction {
  query<T = unknown>(sql: string, values?: unknown[]): Promise<{ rows: T[]; rowCount?: number | null }>;
}

export class MarketingPersistenceNotConfiguredError extends Error {
  constructor() {
    super('A persistência PostgreSQL da Central de Marketing não está configurada.');
    this.name = 'MarketingPersistenceNotConfiguredError';
  }
}

/**
 * Executes every tenant operation inside one database transaction.
 * SET LOCAL is deliberately transaction-scoped: pooled connections cannot
 * retain a previous company's app.company_id after COMMIT/ROLLBACK.
 */
export async function withMarketingTenantTransaction<T>(
  pool: MarketingSqlPool,
  companyId: string,
  work: (tx: MarketingTenantTransaction) => Promise<T>
): Promise<T> {
  if (!isCompanyId(companyId)) throw new Error('Empresa inválida para operação de marketing.');

  const client = await pool.connect();
  let transactionOpen = false;

  try {
    await client.query('BEGIN');
    transactionOpen = true;

    // set_config(..., true) is equivalent to SET LOCAL and parameterizes the tenant id.
    await client.query("SELECT set_config('app.company_id', $1, true)", [companyId]);

    const result = await work({
      query: <R = unknown>(sql: string, values?: unknown[]) => client.query<R>(sql, values)
    });

    await client.query('COMMIT');
    transactionOpen = false;
    return result;
  } catch (error) {
    if (transactionOpen) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Preserve the original operation error; the pool/client will be released.
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Fail closed when database mode is selected but no connection string exists.
 * There is intentionally no automatic fallback to local JSON on database errors.
 */
export function readMarketingPersistenceMode(env: NodeJS.ProcessEnv = process.env): 'local' | 'postgres' {
  const raw = (env.CRM_MARKETING_STORAGE || 'local').trim().toLowerCase();
  if (raw !== 'local' && raw !== 'postgres') {
    throw new Error('CRM_MARKETING_STORAGE deve ser local ou postgres.');
  }
  if (raw === 'postgres' && !env.CRM_MARKETING_DATABASE_URL?.trim()) {
    throw new Error('CRM_MARKETING_DATABASE_URL é obrigatória quando CRM_MARKETING_STORAGE=postgres.');
  }
  return raw;
}
