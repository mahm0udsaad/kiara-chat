-- A second specialist can join a visit after it was sent.
--
-- Until now the edit command only knew the primary specialist, so the one way
-- to add a colleague after dispatch was «إرسال فريق إضافي»: a new order with its
-- own driver trip. When she rides in the same car, that counted a trip the
-- driver never made. The second specialist now joins the same order through
-- the same audited, versioned edit command.
do $migration$
declare
  v_oid oid;
  v_before text;
  v_after text;
begin
  select p.oid into v_oid
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname = 'kiara_command_update_driver_order';
  if v_oid is null then
    raise exception 'kiara_command_update_driver_order was not found';
  end if;
  v_before := pg_get_functiondef(v_oid);
  if position('secondSpecialistId' in v_before) > 0 then
    return;
  end if;

  v_after := replace(
    v_before,
    '''doorPhotoPath'', ''districtId''',
    '''doorPhotoPath'', ''districtId'', ''secondSpecialistId'''
  );
  if v_after = v_before then raise exception 'order patch allow-list was not found'; end if;

  -- The table constraint already refuses a second specialist equal to the
  -- first or without one; these checks say so by name instead of as a
  -- constraint violation, on the values the row will hold after the patch.
  v_before := v_after;
  v_after := replace(
    v_before,
    '  insert into public.command_receipts (',
    '  if p_patch ? ''secondSpecialistId''
    and nullif(p_patch->>''secondSpecialistId'', '''') is not null
    and not exists (
      select 1 from public.specialists
      where id = (p_patch->>''secondSpecialistId'')::uuid
        and restaurant_id = p_restaurant_id
        and is_active = true
    ) then
    raise exception using errcode = ''P0001'', message = ''SECOND_SPECIALIST_NOT_AVAILABLE'';
  end if;
  if (p_patch ? ''secondSpecialistId'' or p_patch ? ''specialistId'')
    and (case when p_patch ? ''secondSpecialistId''
      then nullif(p_patch->>''secondSpecialistId'', '''')::uuid
      else v_order.second_specialist_id end) is not null then
    if (case when p_patch ? ''specialistId''
      then nullif(p_patch->>''specialistId'', '''')::uuid
      else v_order.specialist_id end) is null then
      raise exception using errcode = ''P0001'', message = ''SECOND_SPECIALIST_NEEDS_PRIMARY'';
    end if;
    if (case when p_patch ? ''specialistId''
      then nullif(p_patch->>''specialistId'', '''')::uuid
      else v_order.specialist_id end)
      = (case when p_patch ? ''secondSpecialistId''
      then nullif(p_patch->>''secondSpecialistId'', '''')::uuid
      else v_order.second_specialist_id end) then
      raise exception using errcode = ''P0001'', message = ''SPECIALISTS_MUST_DIFFER'';
    end if;
  end if;

  insert into public.command_receipts ('
  );
  if v_after = v_before then raise exception 'order receipt insertion point was not found'; end if;

  v_before := v_after;
  v_after := replace(
    v_before,
    '    door_photo_path = case when p_patch ? ''doorPhotoPath''',
    '    second_specialist_id = case when p_patch ? ''secondSpecialistId''
      then nullif(p_patch->>''secondSpecialistId'', '''')::uuid else second_specialist_id end,
    door_photo_path = case when p_patch ? ''doorPhotoPath'''
  );
  if v_after = v_before then raise exception 'order second specialist update point was not found'; end if;

  execute v_after;
end;
$migration$;
