-- Phase 7: background Web Push delivery state.
--
-- Additive follow-up to Phase 4/4.1/5/5.2. It adds delivery-claim metadata and
-- subscription deactivation metadata only. Existing signal events, deliveries,
-- checkpoints, lease fencing, ownership constraints, and RLS policies are left
-- intact. Push subscriptions become server-written: authenticated clients keep
-- own-row SELECT (still enforced by push_subscriptions_select_own) but direct
-- INSERT/UPDATE/DELETE through PostgREST is revoked. The server-side route
-- handlers use the privileged DATABASE_URL role, which is unaffected.

-- ---------------------------------------------------------------------------
-- Push subscriptions: reversible deactivation for permanently invalid endpoints
-- ---------------------------------------------------------------------------

alter table public.push_subscriptions
  add column if not exists disabled_at timestamptz;

alter table public.push_subscriptions
  add column if not exists disabled_reason text;

alter table public.push_subscriptions
  add column if not exists last_failure_at timestamptz;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'push_subscriptions_disabled_reason_length_check'
      and conrelid = 'public.push_subscriptions'::regclass
  ) then
    alter table public.push_subscriptions
      add constraint push_subscriptions_disabled_reason_length_check
      check (disabled_reason is null or length(disabled_reason) <= 100);
  end if;
end;
$$;

create index if not exists push_subscriptions_active_idx
  on public.push_subscriptions (user_id)
  where disabled_at is null;

-- ---------------------------------------------------------------------------
-- Notification deliveries: claim fencing, retry schedule, safe error metadata
-- ---------------------------------------------------------------------------

alter table public.notification_deliveries
  add column if not exists next_attempt_at timestamptz;

alter table public.notification_deliveries
  add column if not exists last_error_code text;

alter table public.notification_deliveries
  add column if not exists last_error_at timestamptz;

alter table public.notification_deliveries
  add column if not exists claim_token uuid;

alter table public.notification_deliveries
  add column if not exists claim_expires_at timestamptz;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'notification_deliveries_error_code_length_check'
      and conrelid = 'public.notification_deliveries'::regclass
  ) then
    alter table public.notification_deliveries
      add constraint notification_deliveries_error_code_length_check
      check (last_error_code is null or length(last_error_code) <= 100);
  end if;
end;
$$;

create index if not exists notification_deliveries_due_idx
  on public.notification_deliveries (status, next_attempt_at, created_at)
  where status in ('pending', 'failed', 'processing');

create index if not exists notification_deliveries_subscription_status_idx
  on public.notification_deliveries (push_subscription_id, status);

-- ---------------------------------------------------------------------------
-- Server-only subscription writes
-- ---------------------------------------------------------------------------

revoke insert, update, delete on public.push_subscriptions from authenticated;
grant select on public.push_subscriptions to authenticated;
grant all on public.push_subscriptions to service_role;

comment on column public.push_subscriptions.disabled_at is
  'Set when a push service reports the endpoint permanently invalid. Active subscriptions have a null value.';

comment on column public.notification_deliveries.claim_token is
  'Fencing token held by the worker that claimed the delivery attempt. Completion must present the same token.';

comment on column public.notification_deliveries.claim_expires_at is
  'When an unfinished claim becomes recoverable after a worker restart or crash.';

comment on column public.notification_deliveries.next_attempt_at is
  'Earliest retry time for transient delivery failures. Null means no scheduled retry.';

comment on column public.notification_deliveries.last_error_code is
  'Bounded, non-sensitive failure classification only; provider messages and payloads are never stored.';
