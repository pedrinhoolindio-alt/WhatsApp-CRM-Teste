import type { MarketingTenantTransaction } from './persistence.js';

export interface MarketingAssetInput {
  id: string; companyId: string; kind: 'image' | 'video'; originalName: string;
  mimeType: string; sizeBytes: number; storageKey: string; checksumSha256: string; createdBy: string;
}
export interface MarketingPostInput {
  id: string; companyId: string; caption: string; placements: string[]; status: string;
  scheduledAt: string | null; createdBy: string; assetIds: string[];
}
export interface MarketingCampaignInput {
  id: string; companyId: string; name: string; platforms: string[]; objective: string;
  status: string; budgetType: string; budgetAmountMinor: number; currency: string;
  startsAt: string; endsAt: string | null; destinationUrl: string | null;
  targeting: Record<string, unknown>; createdBy: string; creativeAssetIds: string[];
}
type Row = Record<string, any>;

const dateString = (value: unknown): string | null => {
  if (value == null) return null;
  return value instanceof Date ? value.toISOString() : String(value);
};

function mapAsset(row: Row) {
  return {
    id: row.id, companyId: row.company_id, kind: row.kind, originalName: row.original_name,
    mimeType: row.mime_type, sizeBytes: Number(row.size_bytes), storageKey: row.storage_key,
    checksumSha256: String(row.checksum_sha256).trim(), createdBy: row.created_by,
    createdAt: dateString(row.created_at)
  };
}
function mapPost(row: Row) {
  return {
    id: row.id, companyId: row.company_id, caption: row.caption, placements: row.placements,
    status: row.status, scheduledAt: dateString(row.scheduled_at), createdBy: row.created_by,
    createdAt: dateString(row.created_at), updatedAt: dateString(row.updated_at),
    assetIds: row.asset_ids || []
  };
}
function mapCampaign(row: Row) {
  return {
    id: row.id, companyId: row.company_id, name: row.name, platforms: row.platforms,
    objective: row.objective, status: row.status, budgetType: row.budget_type,
    budgetAmountMinor: Number(row.budget_amount_minor), currency: row.currency,
    startsAt: dateString(row.starts_at), endsAt: dateString(row.ends_at),
    destinationUrl: row.destination_url, targeting: row.targeting || {},
    createdBy: row.created_by, createdAt: dateString(row.created_at),
    updatedAt: dateString(row.updated_at), creativeAssetIds: row.asset_ids || []
  };
}

/**
 * SQL repository. Every method requires the transaction-scoped tenant context
 * supplied by withMarketingTenantTransaction; it never accepts a pool directly.
 */
export class MarketingPostgresRepository {
  constructor(private readonly tx: MarketingTenantTransaction, private readonly companyId: string) {
    if (!companyId) throw new Error('Empresa obrigatória para o repositório de marketing.');
  }

  async getState() {
    const [assets, posts, campaigns] = await Promise.all([
      this.tx.query<Row>(
        `SELECT id, company_id, kind, original_name, mime_type, size_bytes, storage_key,
                checksum_sha256, created_by, created_at
           FROM marketing_assets WHERE deleted_at IS NULL ORDER BY created_at DESC`
      ),
      this.tx.query<Row>(
        `SELECT p.id, p.company_id, p.caption, p.placements, p.status, p.scheduled_at,
                p.created_by, p.created_at, p.updated_at,
                COALESCE(array_agg(pa.asset_id) FILTER (WHERE pa.asset_id IS NOT NULL), '{}') AS asset_ids
           FROM marketing_posts p
           LEFT JOIN marketing_post_assets pa ON pa.post_id = p.id
          GROUP BY p.id ORDER BY p.created_at DESC`
      ),
      this.tx.query<Row>(
        `SELECT c.id, c.company_id, c.name, c.platforms, c.objective, c.status,
                c.budget_type, c.budget_amount_minor, c.currency, c.starts_at, c.ends_at,
                c.destination_url, c.targeting, c.created_by, c.created_at, c.updated_at,
                COALESCE(array_agg(ca.asset_id) FILTER (WHERE ca.asset_id IS NOT NULL), '{}') AS asset_ids
           FROM marketing_campaigns c
           LEFT JOIN marketing_campaign_assets ca ON ca.campaign_id = c.id
          GROUP BY c.id ORDER BY c.created_at DESC`
      )
    ]);
    return {
      assets: assets.rows.map(mapAsset),
      posts: posts.rows.map(mapPost),
      campaigns: campaigns.rows.map(mapCampaign)
    };
  }

  async createAsset(input: MarketingAssetInput) {
    this.assertCompany(input.companyId);
    const result = await this.tx.query<Row>(
      `INSERT INTO marketing_assets
        (id, company_id, kind, original_name, mime_type, size_bytes, storage_key, checksum_sha256, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING id, company_id, kind, original_name, mime_type, size_bytes, storage_key,
                 checksum_sha256, created_by, created_at`,
      [input.id, input.companyId, input.kind, input.originalName, input.mimeType,
       input.sizeBytes, input.storageKey, input.checksumSha256, input.createdBy]
    );
    if (!result.rows[0]) throw new Error('O banco não retornou o arquivo criado.');
    return mapAsset(result.rows[0]);
  }

  async createPost(input: MarketingPostInput) {
    this.assertCompany(input.companyId);
    const result = await this.tx.query<Row>(
      `INSERT INTO marketing_posts
        (id, company_id, caption, placements, status, scheduled_at, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       RETURNING id, company_id, caption, placements, status, scheduled_at, created_by, created_at, updated_at`,
      [input.id, input.companyId, input.caption, input.placements, input.status, input.scheduledAt, input.createdBy]
    );
    const row = result.rows[0];
    if (!row) throw new Error('O banco não retornou a publicação criada.');
    for (const assetId of [...new Set(input.assetIds)]) {
      await this.tx.query(
        'INSERT INTO marketing_post_assets (company_id, post_id, asset_id) VALUES ($1,$2,$3)',
        [this.companyId, input.id, assetId]
      );
    }
    return mapPost({ ...row, asset_ids: [...new Set(input.assetIds)] });
  }

  async createCampaign(input: MarketingCampaignInput) {
    this.assertCompany(input.companyId);
    const result = await this.tx.query<Row>(
      `INSERT INTO marketing_campaigns
        (id, company_id, name, platforms, objective, status, budget_type, budget_amount_minor,
         currency, starts_at, ends_at, destination_url, targeting, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14)
       RETURNING id, company_id, name, platforms, objective, status, budget_type,
                 budget_amount_minor, currency, starts_at, ends_at, destination_url,
                 targeting, created_by, created_at, updated_at`,
      [input.id, input.companyId, input.name, input.platforms, input.objective, input.status,
       input.budgetType, input.budgetAmountMinor, input.currency, input.startsAt, input.endsAt,
       input.destinationUrl, JSON.stringify(input.targeting), input.createdBy]
    );
    const row = result.rows[0];
    if (!row) throw new Error('O banco não retornou a campanha criada.');
    for (const assetId of [...new Set(input.creativeAssetIds)]) {
      await this.tx.query(
        'INSERT INTO marketing_campaign_assets (company_id, campaign_id, asset_id) VALUES ($1,$2,$3)',
        [this.companyId, input.id, assetId]
      );
    }
    return mapCampaign({ ...row, asset_ids: [...new Set(input.creativeAssetIds)] });
  }

  async softDeleteUnusedAsset(assetId: string): Promise<boolean> {
    const result = await this.tx.query(
      `UPDATE marketing_assets a SET deleted_at = now()
        WHERE a.id = $1 AND a.deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM marketing_post_assets pa WHERE pa.company_id = a.company_id AND pa.asset_id = a.id)
          AND NOT EXISTS (SELECT 1 FROM marketing_campaign_assets ca WHERE ca.company_id = a.company_id AND ca.asset_id = a.id)`,
      [assetId]
    );
    return (result.rowCount ?? 0) > 0;
  }

  private assertCompany(companyId: string) {
    if (companyId !== this.companyId) throw new Error('A operação tentou gravar dados de outra empresa.');
  }
}
