-- Saved AI summaries of a day's WhatsApp chats, shown on the reports page.
--
-- A summary costs a model call and up to a minute, so the reports screen opens
-- on the latest one for the day and the owner refreshes it when she wants a
-- newer read. Earlier runs are kept so the day's story can be looked back on.
--
-- Written and read by the server with the service role only. No policies:
-- nothing here is queried by an app user directly.

create table if not exists public.daily_chat_summaries (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  -- The Riyadh calendar day summarised.
  day date not null,
  -- Who ran it (team_members row); kept if that row goes.
  requested_by uuid references public.team_members(id) on delete set null,
  -- The whole summary as the apps render it.
  report jsonb not null,
  ai_unavailable boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists daily_chat_summaries_day_recent_idx
  on public.daily_chat_summaries (restaurant_id, day, created_at desc);

alter table public.daily_chat_summaries enable row level security;
revoke all on public.daily_chat_summaries from public, anon, authenticated;
grant select, insert, delete on public.daily_chat_summaries to service_role;
