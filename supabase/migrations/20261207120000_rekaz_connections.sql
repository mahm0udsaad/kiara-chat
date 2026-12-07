-- The salon's signed-in Rekaz session, linked by an admin from the web.
--
-- On 2026-12-06 Rekaz started requiring a one-time code (SMS or email) at
-- sign-in, so the server can no longer log in with a stored password. An admin
-- now signs in once from «الإعدادات ← ربط ركاز», types the code Rekaz sends,
-- and the server keeps the session cookies Rekaz returns. The booking pull
-- reads with those cookies until Rekaz ends the session; then the row goes to
-- `expired`, the pull stops trying, and the banner asks for a new link.
--
-- The Rekaz password is never stored. The cookies are a live session to the
-- salon's Rekaz account, so the table is service-role only: RLS on, no
-- policies, no grants to app users.

create table if not exists public.rekaz_connections (
  restaurant_id uuid primary key references public.restaurants(id) on delete cascade,
  -- connected: session works · expired: Rekaz refused it, pulls paused until a
  -- new link · none: never linked or disconnected.
  status text not null default 'none'
    check (status in ('none', 'connected', 'expired')),
  -- Cookie name → value, as Rekaz set them. Rotated on every read.
  session_cookies jsonb,
  -- A sign-in waiting for its code. Kept apart so a half-finished link never
  -- replaces a session that still works.
  pending_cookies jsonb,
  pending_expires_at timestamptz,
  pending_methods text[],
  pending_masked_phone text,
  pending_masked_email text,
  -- Which Rekaz login was used, for display only.
  rekaz_email text,
  connected_by uuid references public.team_members(id) on delete set null,
  connected_at timestamptz,
  last_ok_at timestamptz,
  expired_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);

alter table public.rekaz_connections enable row level security;
revoke all on public.rekaz_connections from public, anon, authenticated;
grant select, insert, update, delete on public.rekaz_connections to service_role;
