-- Central de Marketing: schema de persistência para Neon PostgreSQL.
-- Aplicar somente em um banco NOVO/de homologação. Não aponta para bancos de outros projetos.
-- A aplicação deve usar um usuário sem BYPASSRLS e definir app.company_id por transação.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS marketing_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('image','video')),
  original_name text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 104857600),
  storage_key text NOT NULL UNIQUE,
  checksum_sha256 char(64) NOT NULL,
  width integer CHECK (width IS NULL OR width > 0),
  height integer CHECK (height IS NULL OR height > 0),
  duration_ms integer CHECK (duration_ms IS NULL OR duration_ms > 0),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE(company_id, id)
);
CREATE INDEX IF NOT EXISTS marketing_assets_company_created_idx
  ON marketing_assets(company_id, created_at DESC) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS marketing_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id text NOT NULL,
  provider text NOT NULL CHECK (provider IN ('meta','tiktok')),
  provider_account_id text NOT NULL,
  account_name text,
  encrypted_access_token text NOT NULL,
  encrypted_refresh_token text,
  encrypted_page_token text,
  scopes text[] NOT NULL DEFAULT '{}',
  expires_at timestamptz,
  connected_by text NOT NULL,
  connected_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  disconnected_at timestamptz,
  UNIQUE(company_id, provider, provider_account_id)
);
CREATE INDEX IF NOT EXISTS marketing_connections_company_idx
  ON marketing_connections(company_id, provider) WHERE disconnected_at IS NULL;

CREATE TABLE IF NOT EXISTS marketing_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id text NOT NULL,
  caption text NOT NULL DEFAULT '',
  placements text[] NOT NULL DEFAULT '{}',
  status text NOT NULL CHECK (status IN ('draft','scheduled','publishing','published','partial','failed','cancelled')),
  scheduled_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id, id)
);
CREATE INDEX IF NOT EXISTS marketing_posts_company_schedule_idx
  ON marketing_posts(company_id, scheduled_at) WHERE status = 'scheduled';

CREATE TABLE IF NOT EXISTS marketing_post_channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id text NOT NULL,
  post_id uuid NOT NULL,
  channel text NOT NULL CHECK (channel IN ('instagram','facebook','tiktok')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','queued','publishing','published','failed','cancelled')),
  provider_post_id text,
  last_error_code text,
  published_at timestamptz,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  idempotency_key text NOT NULL,
  UNIQUE(company_id, post_id, channel),
  UNIQUE(company_id, idempotency_key),
  FOREIGN KEY(company_id, post_id) REFERENCES marketing_posts(company_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS marketing_post_channels_due_idx
  ON marketing_post_channels(company_id, status);

CREATE TABLE IF NOT EXISTS marketing_post_assets (
  company_id text NOT NULL,
  post_id uuid NOT NULL,
  asset_id uuid NOT NULL,
  position integer NOT NULL DEFAULT 0,
  PRIMARY KEY(post_id, asset_id),
  FOREIGN KEY(company_id, post_id) REFERENCES marketing_posts(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY(company_id, asset_id) REFERENCES marketing_assets(company_id, id)
);

CREATE TABLE IF NOT EXISTS marketing_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id text NOT NULL,
  name text NOT NULL,
  platforms text[] NOT NULL CHECK (cardinality(platforms) > 0),
  objective text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending_approval','paused','active','completed','rejected','error')),
  budget_type text NOT NULL CHECK (budget_type IN ('daily','lifetime')),
  budget_amount_minor bigint NOT NULL CHECK (budget_amount_minor > 0),
  currency char(3) NOT NULL DEFAULT 'BRL',
  starts_at timestamptz NOT NULL,
  ends_at timestamptz,
  destination_url text,
  targeting jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  approved_by text,
  approved_at timestamptz,
  UNIQUE(company_id, id),
  CHECK (ends_at IS NULL OR ends_at > starts_at),
  CHECK (status NOT IN ('active') OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS marketing_campaigns_company_created_idx
  ON marketing_campaigns(company_id, created_at DESC);

CREATE TABLE IF NOT EXISTS marketing_campaign_assets (
  company_id text NOT NULL,
  campaign_id uuid NOT NULL,
  asset_id uuid NOT NULL,
  PRIMARY KEY(campaign_id, asset_id),
  FOREIGN KEY(company_id, campaign_id) REFERENCES marketing_campaigns(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY(company_id, asset_id) REFERENCES marketing_assets(company_id, id)
);

CREATE TABLE IF NOT EXISTS marketing_insights (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id text NOT NULL,
  campaign_id uuid NOT NULL,
  platform text NOT NULL CHECK (platform IN ('meta','tiktok')),
  period_start date NOT NULL,
  period_end date NOT NULL,
  spend_minor bigint NOT NULL DEFAULT 0 CHECK (spend_minor >= 0),
  impressions bigint NOT NULL DEFAULT 0 CHECK (impressions >= 0),
  reach bigint CHECK (reach IS NULL OR reach >= 0),
  clicks bigint NOT NULL DEFAULT 0 CHECK (clicks >= 0),
  leads bigint NOT NULL DEFAULT 0 CHECK (leads >= 0),
  conversions bigint NOT NULL DEFAULT 0 CHECK (conversions >= 0),
  raw_metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id, campaign_id, platform, period_start, period_end),
  FOREIGN KEY(company_id, campaign_id) REFERENCES marketing_campaigns(company_id, id) ON DELETE CASCADE,
  CHECK (period_end >= period_start)
);

CREATE TABLE IF NOT EXISTS marketing_audit_events (
  id bigserial PRIMARY KEY,
  company_id text NOT NULL,
  actor_id text NOT NULL,
  event_type text NOT NULL,
  resource_type text NOT NULL,
  resource_id text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS marketing_audit_company_created_idx
  ON marketing_audit_events(company_id, created_at DESC);

-- Defesa em profundidade: todas as tabelas de tenant exigem app.company_id na conexão.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'marketing_assets','marketing_connections','marketing_posts',
    'marketing_post_channels','marketing_post_assets','marketing_campaigns',
    'marketing_campaign_assets','marketing_insights','marketing_audit_events'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (company_id = nullif(current_setting(''app.company_id'', true), '''')) WITH CHECK (company_id = nullif(current_setting(''app.company_id'', true), ''''))',
      t
    );
  END LOOP;
END $$;

COMMIT;
