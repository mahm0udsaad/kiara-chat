-- The linked Rekaz session (2026-12-07).
--
-- The row holds live session cookies for the salon's Rekaz account, so no app
-- user may read it — only the server, through the service role. These cases
-- pin that down and walk the states the server writes: linked, refused
-- (paused), re-linked.

\set ON_ERROR_STOP on
set client_min_messages = notice;

\set tenant '\'2ba8f6c8-aff9-4147-8f13-cdcb732de698\''

do $$
begin
  perform kiara_test.ok(
    (select relrowsecurity from pg_class where oid = 'public.rekaz_connections'::regclass),
    'rekaz_connections has row level security on'
  );
  perform kiara_test.ok(
    not exists (select 1 from pg_policies where tablename = 'rekaz_connections'),
    'rekaz_connections has no policies: no app user path in'
  );
  perform kiara_test.ok(
    not has_table_privilege('authenticated', 'public.rekaz_connections', 'select'),
    'a signed-in app user cannot read the session cookies'
  );
  perform kiara_test.ok(
    not has_table_privilege('anon', 'public.rekaz_connections', 'select'),
    'an anonymous caller cannot read the session cookies'
  );
end $$;

set role service_role;

-- Linked.
insert into public.rekaz_connections (restaurant_id, status, session_cookies, rekaz_email, connected_at, last_ok_at)
values (:tenant, 'connected', '{".AspNetCore.Identity.Application":"abc"}', 'owner@example.com', now(), now())
on conflict (restaurant_id) do update set status = excluded.status, session_cookies = excluded.session_cookies;

-- Refused: the pull pauses and drops the dead cookies.
update public.rekaz_connections
   set status = 'expired', expired_at = now(), last_error = 'رفض ركاز الجلسة (HTTP 401)', session_cookies = null
 where restaurant_id = :tenant;

reset role;

do $$
begin
  perform kiara_test.ok(
    (select status = 'expired' and session_cookies is null
       from public.rekaz_connections where restaurant_id = '2ba8f6c8-aff9-4147-8f13-cdcb732de698'),
    'a refused session is stored as paused with no cookies'
  );
  perform kiara_test.raises(
    $q$update public.rekaz_connections set status = 'paused'
        where restaurant_id = '2ba8f6c8-aff9-4147-8f13-cdcb732de698'$q$,
    'rekaz_connections_status_check',
    'status only takes none / connected / expired'
  );
  perform kiara_test.raises(
    $q$insert into public.rekaz_connections (restaurant_id)
       values ('2ba8f6c8-aff9-4147-8f13-cdcb732de698')$q$,
    'rekaz_connections_pkey',
    'one connection per restaurant'
  );
end $$;
