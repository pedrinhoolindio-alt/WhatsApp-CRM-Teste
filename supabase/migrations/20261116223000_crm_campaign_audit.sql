-- Campaign evidence, recipient dossiers and audit trail.
-- Apply only to the dedicated WhatsApp CRM Supabase project.
-- Do not apply to the DEBTV project.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.crm_contacts (
  id uuid primary key default gen_random_uuid(),
  phone text not null unique,
  display_name text,
  whatsapp_name text,
  crm_name text,
  source text not null default 'crm',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint crm_contacts_phone_digits check (phone ~ '^[0-9]{10,15}$')
);

create table if not exists public.crm_whatsapp_senders (
  id uuid primary key default gen_random_uuid(),
  phone text not null unique,
  label text,
  provider text not null default 'baileys',
  connection_status text not null default 'pending'
    check (connection_status in ('pending','connected','disconnected','logged_out','restricted','unknown')),
  last_connected_at timestamptz,
  last_disconnected_at timestamptz,
  last_error_code text,
  last_error_detail text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint crm_whatsapp_senders_phone_digits check (phone ~ '^[0-9]{10,15}$')
);

create table if not exists public.crm_campaigns (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  message_template text not null,
  media_manifest jsonb not null default '[]'::jsonb,
  status text not null default 'draft'
    check (status in ('draft','queued','active','paused','completed','cancelled','failed')),
  created_by text,
  approved_by text,
  approved_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  total_recipients integer not null default 0,
  sent_count integer not null default 0,
  delivered_count integer not null default 0,
  read_count integer not null default 0,
  response_count integer not null default 0,
  failed_count integer not null default 0,
  campaign_cost numeric(12,2) not null default 0,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint crm_campaigns_name_length check (char_length(name) between 1 and 160),
  constraint crm_campaigns_message_length check (char_length(message_template) between 1 and 4000),
  constraint crm_campaigns_cost_nonnegative check (campaign_cost >= 0)
);

create table if not exists public.crm_consents (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid references public.crm_contacts(id) on delete restrict,
  phone text not null,
  status text not null check (status in ('granted','revoked')),
  method text not null,
  source text not null,
  evidence_reference text,
  consent_text text,
  granted_at timestamptz,
  revoked_at timestamptz,
  recorded_by text,
  created_at timestamptz not null default now(),
  constraint crm_consents_phone_digits check (phone ~ '^[0-9]{10,15}$'),
  constraint crm_consents_dates check (
    (status = 'granted' and granted_at is not null) or
    (status = 'revoked' and revoked_at is not null)
  )
);

create table if not exists public.crm_opt_outs (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid references public.crm_contacts(id) on delete restrict,
  phone text not null unique,
  source text not null,
  keyword text,
  requested_at timestamptz not null default now(),
  recorded_by text,
  created_at timestamptz not null default now(),
  constraint crm_opt_outs_phone_digits check (phone ~ '^[0-9]{10,15}$')
);

create table if not exists public.crm_campaign_recipients (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.crm_campaigns(id) on delete restrict,
  contact_id uuid references public.crm_contacts(id) on delete restrict,
  sender_id uuid references public.crm_whatsapp_senders(id) on delete set null,
  phone text not null,
  recipient_name text,
  consent_id uuid references public.crm_consents(id) on delete restrict,
  consent_status_snapshot text not null default 'unknown'
    check (consent_status_snapshot in ('granted','revoked','unknown')),
  consent_recorded_at timestamptz,
  message_body_snapshot text not null,
  media_snapshot jsonb not null default '[]'::jsonb,
  status text not null default 'pending'
    check (status in ('pending','processing','submitted','sent','delivered','read','replied','failed','unknown','cancelled','cancelled_optout','manual_review')),
  attempt_count integer not null default 0,
  whatsapp_message_id text,
  whatsapp_jid text,
  queued_at timestamptz not null default now(),
  processing_started_at timestamptz,
  submitted_at timestamptz,
  sent_at timestamptz,
  delivered_at timestamptz,
  read_at timestamptz,
  responded_at timestamptz,
  failure_code text,
  failure_detail text,
  response_excerpt text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint crm_campaign_recipients_phone_digits check (phone ~ '^[0-9]{10,15}$'),
  constraint crm_campaign_recipients_attempts_nonnegative check (attempt_count >= 0),
  unique (campaign_id, phone)
);

create table if not exists public.crm_message_events (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid references public.crm_campaigns(id) on delete restrict,
  recipient_id uuid references public.crm_campaign_recipients(id) on delete restrict,
  sender_id uuid references public.crm_whatsapp_senders(id) on delete set null,
  phone text not null,
  whatsapp_message_id text,
  event_type text not null
    check (event_type in ('queued','processing','submitted','sent','delivered','read','reply','failed','unknown','sender_disconnected','sender_restricted','opt_out','manual_review','attachment_added')),
  occurred_at timestamptz not null,
  source text not null default 'crm',
  provider_status text,
  event_payload jsonb not null default '{}'::jsonb,
  payload_sha256 text,
  recorded_by text,
  created_at timestamptz not null default now(),
  constraint crm_message_events_phone_digits check (phone ~ '^[0-9]{10,15}$'),
  constraint crm_message_events_hash check (payload_sha256 is null or payload_sha256 ~ '^[a-f0-9]{64}$')
);

create table if not exists public.crm_campaign_conversions (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.crm_campaigns(id) on delete restrict,
  recipient_id uuid references public.crm_campaign_recipients(id) on delete restrict,
  phone text not null,
  amount numeric(12,2) not null default 0,
  product text,
  outcome text not null default 'converted',
  notes text,
  recorded_by text,
  created_at timestamptz not null default now(),
  constraint crm_campaign_conversions_amount_nonnegative check (amount >= 0)
);

create table if not exists public.crm_audit_events (
  id uuid primary key default gen_random_uuid(),
  actor_id text,
  action text not null,
  target_type text not null,
  target_id text,
  request_id text,
  before_json jsonb,
  after_json jsonb,
  event_sha256 text not null,
  created_at timestamptz not null default now(),
  constraint crm_audit_events_hash check (event_sha256 ~ '^[a-f0-9]{64}$')
);

create table if not exists public.crm_evidence_documents (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid references public.crm_campaigns(id) on delete restrict,
  recipient_id uuid references public.crm_campaign_recipients(id) on delete restrict,
  document_type text not null check (document_type in ('campaign_report','recipient_dossier','consent_proof','attachment','other')),
  storage_path text not null unique,
  file_name text not null,
  mime_type text not null default 'application/pdf',
  file_size bigint,
  sha256 text not null,
  generated_by text,
  generated_at timestamptz not null default now(),
  metadata jsonb not null default '{}'::jsonb,
  constraint crm_evidence_documents_hash check (sha256 ~ '^[a-f0-9]{64}$')
);

create index if not exists crm_campaigns_status_created_idx on public.crm_campaigns(status, created_at desc);
create index if not exists crm_recipients_phone_created_idx on public.crm_campaign_recipients(phone, created_at desc);
create index if not exists crm_recipients_campaign_status_idx on public.crm_campaign_recipients(campaign_id, status);
create index if not exists crm_message_events_recipient_time_idx on public.crm_message_events(recipient_id, occurred_at desc);
create index if not exists crm_message_events_phone_time_idx on public.crm_message_events(phone, occurred_at desc);
create index if not exists crm_consents_phone_time_idx on public.crm_consents(phone, created_at desc);
create index if not exists crm_audit_events_target_time_idx on public.crm_audit_events(target_type, target_id, created_at desc);
create index if not exists crm_evidence_documents_recipient_idx on public.crm_evidence_documents(recipient_id, generated_at desc);

-- All application tables are server-only. The current CRM uses its own HttpOnly session
-- and role checks, so browser clients must not query these tables directly.
alter table public.crm_contacts enable row level security;
alter table public.crm_whatsapp_senders enable row level security;
alter table public.crm_campaigns enable row level security;
alter table public.crm_consents enable row level security;
alter table public.crm_opt_outs enable row level security;
alter table public.crm_campaign_recipients enable row level security;
alter table public.crm_message_events enable row level security;
alter table public.crm_campaign_conversions enable row level security;
alter table public.crm_audit_events enable row level security;
alter table public.crm_evidence_documents enable row level security;

revoke all on public.crm_contacts, public.crm_whatsapp_senders, public.crm_campaigns,
  public.crm_consents, public.crm_opt_outs, public.crm_campaign_recipients,
  public.crm_message_events, public.crm_campaign_conversions,
  public.crm_audit_events, public.crm_evidence_documents from anon, authenticated;

grant select, insert, update, delete on public.crm_contacts, public.crm_whatsapp_senders,
  public.crm_campaigns, public.crm_consents, public.crm_opt_outs,
  public.crm_campaign_recipients, public.crm_campaign_conversions,
  public.crm_evidence_documents to service_role;
grant select, insert on public.crm_message_events, public.crm_audit_events to service_role;

-- Append-only evidence: no application role can silently rewrite or delete the event trail.
create or replace function public.crm_reject_evidence_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Evidence records are append-only; create a correcting event instead.';
end;
$$;

drop trigger if exists crm_message_events_immutable on public.crm_message_events;
create trigger crm_message_events_immutable
before update or delete on public.crm_message_events
for each row execute function public.crm_reject_evidence_mutation();

drop trigger if exists crm_audit_events_immutable on public.crm_audit_events;
create trigger crm_audit_events_immutable
before update or delete on public.crm_audit_events
for each row execute function public.crm_reject_evidence_mutation();

-- Private evidence bucket. Only the trusted server using the secret/service key may access it.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('crm-evidence', 'crm-evidence', false, 52428800, array['application/pdf','image/jpeg','image/png'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- No policies are granted to anon/authenticated on this private bucket.
