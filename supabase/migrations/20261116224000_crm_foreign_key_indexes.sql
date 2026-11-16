-- Cover all foreign keys for predictable joins and delete/update checks.
create index if not exists crm_consents_contact_id_idx on public.crm_consents(contact_id);
create index if not exists crm_opt_outs_contact_id_idx on public.crm_opt_outs(contact_id);
create index if not exists crm_recipients_contact_id_idx on public.crm_campaign_recipients(contact_id);
create index if not exists crm_recipients_sender_id_idx on public.crm_campaign_recipients(sender_id);
create index if not exists crm_recipients_consent_id_idx on public.crm_campaign_recipients(consent_id);
create index if not exists crm_message_events_campaign_id_idx on public.crm_message_events(campaign_id);
create index if not exists crm_message_events_sender_id_idx on public.crm_message_events(sender_id);
create index if not exists crm_conversions_campaign_id_idx on public.crm_campaign_conversions(campaign_id);
create index if not exists crm_conversions_recipient_id_idx on public.crm_campaign_conversions(recipient_id);
create index if not exists crm_evidence_campaign_id_idx on public.crm_evidence_documents(campaign_id);
