-- Initial schema for elitetraderpro, rebuilt from src/integrations/supabase/types.ts
-- and from how the server code reads and writes each table.
--
-- Every query runs server-side through the service-role client (supabaseAdmin),
-- which bypasses RLS. RLS is turned on with no policies so the public
-- publishable key cannot read or write anything, including stored Deriv tokens.

create extension if not exists pgcrypto with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;
create extension if not exists supabase_vault with schema vault;

-- ---------------------------------------------------------------------------
-- Shared trigger: keep updated_at current on every UPDATE.
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- client_sessions: one row per Deriv login, upserted on every heartbeat.
-- ---------------------------------------------------------------------------
create table public.client_sessions (
  loginid             text primary key,
  name                text,
  email               text,
  currency            text,
  balance             numeric     not null default 0,
  is_virtual          boolean     not null default false,
  is_trading          boolean     not null default false,
  open_trades         integer     not null default 0,
  token               text,
  user_agent          text,
  first_seen          timestamptz not null default now(),
  last_seen           timestamptz not null default now(),
  activity_at         timestamptz,
  last_trade_at       timestamptz,
  last_login_event_id text,
  last_alert_sent_at  timestamptz
);

create index client_sessions_last_seen_idx on public.client_sessions (last_seen desc);

-- ---------------------------------------------------------------------------
-- client_trades: settled contracts mirrored from clients and the overnight run.
-- Upserts use onConflict "loginid,contract_id" with ignoreDuplicates.
-- ---------------------------------------------------------------------------
create table public.client_trades (
  id          uuid        primary key default gen_random_uuid(),
  loginid     text        not null,
  contract_id text        not null,
  symbol      text,
  direction   text,
  stake       numeric     not null default 0,
  profit      numeric     not null default 0,
  status      text        not null default 'settled',
  settled_at  timestamptz not null default now(),
  created_at  timestamptz not null default now(),
  constraint client_trades_loginid_contract_id_key unique (loginid, contract_id)
);

create index client_trades_settled_at_idx on public.client_trades (settled_at desc);
create index client_trades_loginid_settled_at_idx on public.client_trades (loginid, settled_at desc);

-- ---------------------------------------------------------------------------
-- live_auto_trade: single global switch row, id = 'global'.
-- ---------------------------------------------------------------------------
create table public.live_auto_trade (
  id            text        primary key default 'global',
  enabled       boolean     not null default false,
  symbol        text        not null default 'R_100',
  contract_type text        not null default 'DIGITOVER',
  barrier       text        not null default '1',
  stake         numeric     not null default 0.35,
  batch_count   integer     not null default 10,
  updated_at    timestamptz not null default now()
);

create trigger live_auto_trade_set_updated_at
  before update on public.live_auto_trade
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- overnight_ai_settings: single config row, id = 'main'
-- (created on demand by ensureOvernightSettingsRow).
-- ---------------------------------------------------------------------------
create table public.overnight_ai_settings (
  id             text        primary key default 'main',
  enabled        boolean     not null default false,
  stake          numeric     not null default 0.35,
  contract_count integer     not null default 10,
  start_hour     integer     not null default 21 check (start_hour between 0 and 23),
  stop_hour      integer     not null default 6  check (stop_hour between 0 and 23),
  timezone       text        not null default 'Africa/Nairobi',
  updated_at     timestamptz not null default now()
);

create trigger overnight_ai_settings_set_updated_at
  before update on public.overnight_ai_settings
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- overnight_ai_runs: one row per nightly run. run_key is the per-day lock:
-- executeOvernightRun treats a unique violation (23505) as "already ran".
-- ---------------------------------------------------------------------------
create table public.overnight_ai_runs (
  id                uuid        primary key default gen_random_uuid(),
  run_key           text        not null,
  status            text        not null default 'running',
  symbol            text,
  strategy          text,
  barrier           text,
  analyzed_win_rate numeric,
  eligible_accounts integer     not null default 0,
  placed_contracts  integer     not null default 0,
  failed_contracts  integer     not null default 0,
  settled_profit    numeric     not null default 0,
  details           jsonb       not null default '{}'::jsonb,
  started_at        timestamptz not null default now(),
  completed_at      timestamptz,
  constraint overnight_ai_runs_run_key_key unique (run_key)
);

create index overnight_ai_runs_started_at_idx on public.overnight_ai_runs (started_at desc);

-- ---------------------------------------------------------------------------
-- rot_display_state: shared display numbers for the special ROT login.
-- ---------------------------------------------------------------------------
create table public.rot_display_state (
  loginid      text        primary key,
  delta        numeric     not null default 0,
  ladder_index integer     not null default 0,
  updated_at   timestamptz not null default now()
);

create trigger rot_display_state_set_updated_at
  before update on public.rot_display_state
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- shared_master_tokens: copy-trading token pool (capped at 200 rows in code).
-- ---------------------------------------------------------------------------
create table public.shared_master_tokens (
  id             uuid        primary key default gen_random_uuid(),
  label          text        not null default 'Master token',
  token          text        not null,
  submitter_name text,
  submitter_hint text,
  created_at     timestamptz not null default now(),
  constraint shared_master_tokens_token_key unique (token)
);

create index shared_master_tokens_created_at_idx on public.shared_master_tokens (created_at desc);

-- ---------------------------------------------------------------------------
-- sites: white-label site config (in the generated types, not yet used in code).
-- ---------------------------------------------------------------------------
create table public.sites (
  id            uuid        primary key default gen_random_uuid(),
  domain        text        not null,
  name          text        not null,
  tagline       text,
  logo_url      text,
  primary_color text,
  accent_color  text,
  app_id        text,
  admin_loginid text,
  features      text[]      default '{}'::text[],
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint sites_domain_key unique (domain)
);

create trigger sites_set_updated_at
  before update on public.sites
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Row level security: on everywhere, no policies. Only service_role gets in.
-- ---------------------------------------------------------------------------
alter table public.client_sessions       enable row level security;
alter table public.client_trades         enable row level security;
alter table public.live_auto_trade       enable row level security;
alter table public.overnight_ai_settings enable row level security;
alter table public.overnight_ai_runs     enable row level security;
alter table public.rot_display_state     enable row level security;
alter table public.shared_master_tokens  enable row level security;
alter table public.sites                 enable row level security;

-- ---------------------------------------------------------------------------
-- configure_overnight_ai_cron: called by setOvernightAiEnabled via rpc().
--
-- Turning it on stores the callback secret in Vault and schedules a pg_cron job
-- that POSTs to <app>/api/public/overnight-ai with "Authorization: Bearer <secret>".
-- The endpoint only trades during the 21:00 hour in Africa/Nairobi (18:00 UTC,
-- Kenya has no DST) and locks one run per day, so the job fires every 15 minutes
-- inside that hour: the extra calls are no-ops and they cover a missed request.
-- Turning it off removes the job.
-- ---------------------------------------------------------------------------
create or replace function public.configure_overnight_ai_cron(
  callback_url    text,
  callback_secret text,
  should_enable   boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job_name    constant text := 'overnight-ai-nightly';
  v_secret_name constant text := 'overnight_ai_cron_secret';
  v_secret_id   uuid;
begin
  if not should_enable then
    if exists (select 1 from cron.job where jobname = v_job_name) then
      perform cron.unschedule(v_job_name);
    end if;
    return;
  end if;

  if callback_url is null or callback_url !~ '^https?://' then
    raise exception 'callback_url must be an http(s) URL, got %', coalesce(callback_url, 'null');
  end if;
  if callback_secret is null or length(callback_secret) < 16 then
    raise exception 'callback_secret must be at least 16 characters';
  end if;

  select id into v_secret_id from vault.secrets where name = v_secret_name;
  if v_secret_id is null then
    perform vault.create_secret(callback_secret, v_secret_name, 'Bearer secret for /api/public/overnight-ai');
  else
    perform vault.update_secret(v_secret_id, callback_secret);
  end if;

  -- cron.schedule with an existing job name replaces that job.
  perform cron.schedule(
    v_job_name,
    '*/15 18 * * *',
    format(
      $cmd$
      select net.http_post(
        url := %L,
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (
            select decrypted_secret from vault.decrypted_secrets where name = %L
          )
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 120000
      );
      $cmd$,
      callback_url,
      v_secret_name
    )
  );
end;
$$;

revoke all on function public.configure_overnight_ai_cron(text, text, boolean) from public, anon, authenticated;
grant execute on function public.configure_overnight_ai_cron(text, text, boolean) to service_role;
