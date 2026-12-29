-- Kiara's loyalty card.
--
-- A customer gets one card (one per phone), opens it from a personal link or a
-- QR the specialist shows, and adds it to Apple Wallet. The owner's offers
-- (2026-12-29):
--   * welcome: a percentage off for some days after the card is made;
--   * services: after N paid services, a free one, to be used within M days;
--   * massage: after N paid massage sessions, a free one.
-- Points for spending were left out for now.
--
-- Staff record every visit. The services are filled in from the customer's
-- Rekaz bookings and staff confirm them; nothing is counted without a person.
-- A Rekaz booking can be counted once (loyalty_counted_bookings).
--
-- When a row of stamps is full the customer taps «احصلي على المكافأة»: those
-- stamps come off, the row starts again, and the reward is held for her
-- (loyalty_rewards) until staff mark it given or it expires.
--
-- The Wallet side follows Apple's PassKit web service: the phone registers each
-- installed pass with a push token; when a card changes we push an empty APNs
-- message and the phone pulls the new pass. A message the owner sends to card
-- holders rides the same path — it is a pass field with a change message, so
-- it shows on the lock screen.
--
-- Every table is service-role only (RLS on, no policies): staff reach the data
-- through the app's API routes, customers through their unguessable card token,
-- and Apple through the per-pass authentication token.

create table if not exists public.loyalty_settings (
  restaurant_id uuid primary key references public.restaurants(id) on delete cascade,
  -- Off hides the program from staff screens and stops new cards; existing
  -- cards keep working so a customer's stamps never vanish.
  enabled boolean not null default true,
  -- 0 switches the welcome discount off.
  welcome_percent integer not null default 15 check (welcome_percent between 0 and 90),
  welcome_days integer not null default 40 check (welcome_days between 1 and 365),
  services_required integer not null default 3 check (services_required between 2 and 12),
  services_reward text not null default 'بدكير يد أو بدكير قدم',
  -- Days to use a finished reward, counted from the last stamp. 0 = no limit.
  services_reward_days integer not null default 30 check (services_reward_days between 0 and 365),
  massage_required integer not null default 5 check (massage_required between 2 and 12),
  massage_reward text not null default 'جلسة مساج',
  massage_reward_days integer not null default 0 check (massage_reward_days between 0 and 365),
  card_title text not null default 'بطاقة ولاء كيارا',
  terms text,
  updated_by uuid references public.team_members(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists public.loyalty_cards (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  -- E.164 with the plus, the format every other phone column uses.
  customer_phone text not null,
  customer_name text,
  -- In the customer's link (/card/<token>). Unguessable; it is the only thing
  -- standing between a stranger and her name and visit count.
  public_token text not null unique,
  -- Apple's identity for the pass, and the secret Apple sends back with every
  -- web-service call for it.
  serial_number text not null unique,
  auth_token text not null,
  -- Paid services / massage sessions toward the next reward. `*_full_until` is
  -- the last moment a full row can be used, fixed when it filled (null = no
  -- limit, or not full).
  services_stamps integer not null default 0 check (services_stamps >= 0),
  services_full_until timestamptz,
  massage_stamps integer not null default 0 check (massage_stamps >= 0),
  massage_full_until timestamptz,
  lifetime_visits integer not null default 0 check (lifetime_visits >= 0),
  -- Fixed when the card is made, so changing the offer later never takes back
  -- what this customer was promised.
  welcome_percent integer not null default 0,
  welcome_until timestamptz,
  -- The latest message to this card's holder, shown on the pass.
  last_message text,
  last_message_at timestamptz,
  created_by uuid references public.team_members(id) on delete set null,
  created_at timestamptz not null default now(),
  -- Bumped on every change to what the pass shows: it is the pass's
  -- Last-Modified and the "updated since" tag Apple asks with.
  updated_at timestamptz not null default now(),
  -- First time a device registered the pass, i.e. it was added to Wallet.
  wallet_added_at timestamptz,
  unique (restaurant_id, customer_phone)
);

create index if not exists loyalty_cards_updated_idx
  on public.loyalty_cards (restaurant_id, updated_at desc);

create table if not exists public.loyalty_events (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  card_id uuid not null references public.loyalty_cards(id) on delete cascade,
  kind text not null
    check (kind in ('enrolled', 'visit', 'visit_undo', 'reward_claimed', 'reward_redeemed',
                    'reward_expired', 'message', 'invited')),
  -- Which row a reward event is about.
  track text check (track in ('services', 'massage')),
  -- What a visit added.
  services_added integer not null default 0,
  massage_added integer not null default 0,
  undone_at timestamptz,
  note text,
  actor_user_id uuid,
  actor_team_member_id uuid references public.team_members(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists loyalty_events_card_idx
  on public.loyalty_events (card_id, created_at desc);

-- Rewards the customer claimed, or staff gave straight from a full row.
create table if not exists public.loyalty_rewards (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  card_id uuid not null references public.loyalty_cards(id) on delete cascade,
  track text not null check (track in ('services', 'massage')),
  -- As promised when she earned it.
  reward_text text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  redeemed_at timestamptz
);

create index if not exists loyalty_rewards_card_idx
  on public.loyalty_rewards (card_id, created_at);

-- Rekaz bookings already turned into stamps. The key is what stops one booking
-- being counted twice, whoever records it.
create table if not exists public.loyalty_counted_bookings (
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  source_id text not null,
  card_id uuid not null references public.loyalty_cards(id) on delete cascade,
  event_id uuid not null references public.loyalty_events(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (restaurant_id, source_id)
);

-- One row per (device, pass). Apple gives a push token per registration.
create table if not exists public.loyalty_wallet_registrations (
  device_library_id text not null,
  serial_number text not null
    references public.loyalty_cards(serial_number) on delete cascade,
  push_token text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (device_library_id, serial_number)
);

create index if not exists loyalty_wallet_registrations_serial_idx
  on public.loyalty_wallet_registrations (serial_number);

-- What the owner sent to card holders, as sent.
create table if not exists public.loyalty_messages (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  body text not null,
  -- null = every card.
  card_id uuid references public.loyalty_cards(id) on delete set null,
  cards_count integer not null default 0,
  devices_count integer not null default 0,
  sent_by uuid references public.team_members(id) on delete set null,
  sent_by_user_id uuid,
  sent_at timestamptz not null default now()
);

/*
 * Stamp changes happen here, under a row lock, so two staff recording at once
 * both count and a reward can never be used twice. Returns the card as it is
 * after the change; raises with a short code the API turns into Arabic.
 */
create or replace function public.loyalty_apply(
  p_card_id uuid,
  p_kind text,
  p_actor_user_id uuid default null,
  p_actor_team_member_id uuid default null,
  p_note text default null,
  -- The notice staff approved for this change; it becomes the card's message
  -- in the same write, so the phone gets one update carrying both.
  p_message text default null,
  -- For a reward: which row.
  p_track text default null,
  -- For a visit: what it adds, and the Rekaz bookings it came from.
  p_services integer default 0,
  p_massage integer default 0,
  p_bookings text[] default null,
  -- The counts that notice was written for. A mismatch means someone else
  -- changed the card meanwhile, and the text would be wrong.
  p_expected_services integer default null,
  p_expected_massage integer default null
) returns public.loyalty_cards
language plpgsql
security definer
set search_path = public
as $$
declare
  v_card public.loyalty_cards;
  v_set public.loyalty_settings;
  v_visit public.loyalty_events;
  v_event_id uuid := gen_random_uuid();
  v_reward_id uuid;
  v_ready boolean;
begin
  select * into v_card from public.loyalty_cards where id = p_card_id for update;
  if not found then
    raise exception 'LOYALTY_CARD_NOT_FOUND';
  end if;

  -- The column defaults are the program until the owner saves her own.
  insert into public.loyalty_settings (restaurant_id)
    values (v_card.restaurant_id) on conflict (restaurant_id) do nothing;
  select * into v_set from public.loyalty_settings
    where restaurant_id = v_card.restaurant_id;

  -- A full row nobody used in time starts again before anything else happens.
  if v_card.services_full_until < now() and v_card.services_stamps >= v_set.services_required then
    v_card.services_stamps := v_card.services_stamps % v_set.services_required;
    v_card.services_full_until := null;
    insert into public.loyalty_events (restaurant_id, card_id, kind, track)
      values (v_card.restaurant_id, v_card.id, 'reward_expired', 'services');
  end if;
  if v_card.massage_full_until < now() and v_card.massage_stamps >= v_set.massage_required then
    v_card.massage_stamps := v_card.massage_stamps % v_set.massage_required;
    v_card.massage_full_until := null;
    insert into public.loyalty_events (restaurant_id, card_id, kind, track)
      values (v_card.restaurant_id, v_card.id, 'reward_expired', 'massage');
  end if;

  if (p_expected_services is not null and v_card.services_stamps <> p_expected_services)
     or (p_expected_massage is not null and v_card.massage_stamps <> p_expected_massage) then
    raise exception 'LOYALTY_CARD_CHANGED';
  end if;

  if p_kind = 'visit' then
    if coalesce(p_services, 0) not between 0 and 20 or coalesce(p_massage, 0) not between 0 and 20
       or coalesce(p_services, 0) + coalesce(p_massage, 0) = 0 then
      raise exception 'LOYALTY_NOTHING_TO_ADD';
    end if;
    v_card.services_stamps := v_card.services_stamps + coalesce(p_services, 0);
    v_card.massage_stamps := v_card.massage_stamps + coalesce(p_massage, 0);
    v_card.lifetime_visits := v_card.lifetime_visits + 1;

  elsif p_kind = 'visit_undo' then
    select * into v_visit from public.loyalty_events
      where card_id = p_card_id and kind = 'visit' and undone_at is null
      order by created_at desc limit 1;
    if not found then
      raise exception 'LOYALTY_NOTHING_TO_UNDO';
    end if;
    if v_card.services_stamps < v_visit.services_added
       or v_card.massage_stamps < v_visit.massage_added then
      raise exception 'LOYALTY_UNDO_USED';
    end if;
    v_card.services_stamps := v_card.services_stamps - v_visit.services_added;
    v_card.massage_stamps := v_card.massage_stamps - v_visit.massage_added;
    v_card.lifetime_visits := greatest(v_card.lifetime_visits - 1, 0);
    update public.loyalty_events set undone_at = now() where id = v_visit.id;
    delete from public.loyalty_counted_bookings where event_id = v_visit.id;

  elsif p_kind in ('reward_claimed', 'reward_redeemed') then
    if p_track is null or p_track not in ('services', 'massage') then
      raise exception 'LOYALTY_BAD_KIND';
    end if;
    -- Staff give the reward she is already holding first, oldest first.
    if p_kind = 'reward_redeemed' then
      update public.loyalty_rewards set redeemed_at = now()
        where id = (
          select id from public.loyalty_rewards
            where card_id = p_card_id and track = p_track and redeemed_at is null
              and (expires_at is null or expires_at >= now())
            order by created_at limit 1
        )
        returning id into v_reward_id;
    end if;
    if v_reward_id is null then
      v_ready := case p_track
        when 'services' then v_card.services_stamps >= v_set.services_required
        else v_card.massage_stamps >= v_set.massage_required end;
      if not v_ready then
        raise exception 'LOYALTY_REWARD_NOT_READY';
      end if;
      insert into public.loyalty_rewards
        (restaurant_id, card_id, track, reward_text, expires_at, redeemed_at)
      values (
        v_card.restaurant_id, v_card.id, p_track,
        case p_track when 'services' then v_set.services_reward else v_set.massage_reward end,
        case p_track when 'services' then v_card.services_full_until else v_card.massage_full_until end,
        case when p_kind = 'reward_redeemed' then now() end
      );
      if p_track = 'services' then
        v_card.services_stamps := v_card.services_stamps - v_set.services_required;
        v_card.services_full_until := null;
      else
        v_card.massage_stamps := v_card.massage_stamps - v_set.massage_required;
        v_card.massage_full_until := null;
      end if;
    end if;

  else
    raise exception 'LOYALTY_BAD_KIND';
  end if;

  -- The time limit starts when a row fills and goes when it is no longer full.
  if v_card.services_stamps < v_set.services_required then
    v_card.services_full_until := null;
  elsif v_card.services_full_until is null and v_set.services_reward_days > 0 then
    v_card.services_full_until := now() + make_interval(days => v_set.services_reward_days);
  end if;
  if v_card.massage_stamps < v_set.massage_required then
    v_card.massage_full_until := null;
  elsif v_card.massage_full_until is null and v_set.massage_reward_days > 0 then
    v_card.massage_full_until := now() + make_interval(days => v_set.massage_reward_days);
  end if;

  update public.loyalty_cards
     set services_stamps = v_card.services_stamps,
         services_full_until = v_card.services_full_until,
         massage_stamps = v_card.massage_stamps,
         massage_full_until = v_card.massage_full_until,
         lifetime_visits = v_card.lifetime_visits,
         last_message = coalesce(nullif(btrim(p_message), ''), last_message),
         last_message_at = case when nullif(btrim(p_message), '') is null
                                then last_message_at else now() end,
         updated_at = now()
   where id = p_card_id
   returning * into v_card;

  insert into public.loyalty_events
    (id, restaurant_id, card_id, kind, track, services_added, massage_added, note,
     actor_user_id, actor_team_member_id, created_at)
  values
    (v_event_id, v_card.restaurant_id, v_card.id, p_kind, p_track,
     case when p_kind = 'visit' then coalesce(p_services, 0) else 0 end,
     case when p_kind = 'visit' then coalesce(p_massage, 0) else 0 end,
     p_note, p_actor_user_id, p_actor_team_member_id, clock_timestamp());

  if p_kind = 'visit' and coalesce(cardinality(p_bookings), 0) > 0 then
    begin
      insert into public.loyalty_counted_bookings (restaurant_id, source_id, card_id, event_id)
        select v_card.restaurant_id, b, v_card.id, v_event_id
          from (select distinct unnest(p_bookings) as b) picked;
    exception when unique_violation then
      raise exception 'LOYALTY_BOOKING_COUNTED';
    end;
  end if;

  return v_card;
end;
$$;

alter table public.loyalty_settings enable row level security;
alter table public.loyalty_cards enable row level security;
alter table public.loyalty_events enable row level security;
alter table public.loyalty_rewards enable row level security;
alter table public.loyalty_counted_bookings enable row level security;
alter table public.loyalty_wallet_registrations enable row level security;
alter table public.loyalty_messages enable row level security;

revoke all on public.loyalty_settings, public.loyalty_cards, public.loyalty_events,
  public.loyalty_rewards, public.loyalty_counted_bookings,
  public.loyalty_wallet_registrations, public.loyalty_messages
  from public, anon, authenticated;
grant select, insert, update, delete on public.loyalty_settings, public.loyalty_cards,
  public.loyalty_events, public.loyalty_rewards, public.loyalty_counted_bookings,
  public.loyalty_wallet_registrations, public.loyalty_messages
  to service_role;

revoke all on function public.loyalty_apply(uuid, text, uuid, uuid, text, text, text,
  integer, integer, text[], integer, integer)
  from public, anon, authenticated;
grant execute on function public.loyalty_apply(uuid, text, uuid, uuid, text, text, text,
  integer, integer, text[], integer, integer)
  to service_role;
