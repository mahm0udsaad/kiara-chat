\set ON_ERROR_STOP on
begin;
create function pg_temp.merge_preview(host uuid, guest uuid, extra jsonb default '{}'::jsonb) returns uuid language sql as $$
 insert into public.order_service_previews(restaurant_id,order_id,actor_user_id,expected_version,progress_snapshot,payload)
 select h.restaurant_id,h.id,'11111111-1111-1111-1111-111111111111',h.version,
  '{"started":null,"completed":null,"returned":null}',
  jsonb_build_object('name','بديكير، مساج','minutes',120,'durationMinutes',180,
   'startsAt',h.arrival_at+interval '60 min','oldEnd',h.arrival_at+interval '60 min','newEnd',h.arrival_at+interval '180 min',
   'mergeOrderId',g.id,'mergeVersion',g.version,'specialistTitle','تحديث','driverTitle','تحديث') || extra
 from public.driver_orders h, public.driver_orders g where h.id=host and g.id=guest returning id;
$$;
create function pg_temp.approve_merge(host uuid,pid uuid) returns jsonb language sql as $$
 select public.kiara_approve_service_change('2ba8f6c8-aff9-4147-8f13-cdcb732de698',host,pid,
 '11111111-1111-1111-1111-111111111111','a0000000-0000-0000-0000-000000000001','admin','نص الأخصائية','نص السائق');
$$;
do $$
declare
 tenant constant uuid := '2ba8f6c8-aff9-4147-8f13-cdcb732de698';
 conv constant uuid := 'd0000000-0000-0000-0000-000000000001';
 sp constant uuid := 'b0000000-0000-0000-0000-000000000001';
 dr constant uuid := 'c0000000-0000-0000-0000-000000000001';
 host uuid; guest uuid; other uuid; dist uuid; pid uuid; host_price numeric;
begin
 insert into public.districts(restaurant_id,name,trip_price) values(tenant,'حي اختبار الضم',25) returning id into dist;
 insert into public.driver_orders(restaurant_id,conversation_id,specialist_id,driver_id,arrival_at,customer_location,customer_phone,duration_minutes,status,district_id)
 values(tenant,conv,sp,dr,'2036-01-01 12:00Z','الرياض','+966555000001',60,'sent',dist) returning id,price into host,host_price;
 insert into public.driver_orders(restaurant_id,conversation_id,specialist_id,arrival_at,customer_location,customer_phone,duration_minutes,status,district_id)
 values(tenant,conv,sp,'2036-01-01 13:01Z','الرياض','+966555000002',120,'pending',dist) returning id into guest;
 insert into public.order_visit_services(restaurant_id,order_id,source_id,name,minutes,starts_at) values
  (tenant,guest,'merge-a','بديكير',60,'2036-01-01 13:01Z'),(tenant,guest,'merge-b','مساج',60,'2036-01-01 14:01Z');

 pid:=pg_temp.merge_preview(host,guest,'{"mergeOrderId":null}');
 perform kiara_test.raises(format('select pg_temp.approve_merge(%L,%L)',host,pid),'SCHEDULE_CONFLICT','without merging, the next booking still blocks');
 pid:=pg_temp.merge_preview(host,guest,'{"minutes":90}');
 perform kiara_test.raises(format('select pg_temp.approve_merge(%L,%L)',host,pid),'MERGE_CONFLICT','services changed since the preview are refused');
 pid:=pg_temp.merge_preview(host,guest,'{"mergeVersion":99}');
 perform kiara_test.raises(format('select pg_temp.approve_merge(%L,%L)',host,pid),'MERGE_CONFLICT','a booking edited since the preview is refused');
 pid:=pg_temp.merge_preview(host,guest);
 update public.driver_orders set specialist_id=null where id=guest;
 perform kiara_test.raises(format('select pg_temp.approve_merge(%L,%L)',host,pid),'MERGE_CONFLICT','a booking for another specialist is refused');
 update public.driver_orders set specialist_id=sp where id=guest;

 insert into public.driver_orders(restaurant_id,conversation_id,driver_id,arrival_at,customer_location,customer_phone,duration_minutes,status)
 values(tenant,conv,dr,'2036-01-01 14:30Z','الرياض','+966555000003',60,'sent') returning id into other;
 perform kiara_test.raises(format('select pg_temp.approve_merge(%L,%L)',host,pid),'SCHEDULE_CONFLICT','another live job for the driver still blocks');
 update public.driver_orders set status='cancelled',dispatch_state='cancelled' where id=other;

 -- Closed in Rekaz already, as on 2026-11-30: still joins. Cancelled does not.
 insert into public.rekaz_reservations(restaurant_id,source_id,payload_hash,arrival_at,customer_phone,status,payload)
 values(tenant,'merge-a','h1','2036-01-01 13:01Z','+966555000002','Cancelled','{"service":"بديكير","durationMinutes":60}');
 pid:=pg_temp.merge_preview(host,guest,'{"sourceId":"merge-a","sourceHash":"h1"}');
 perform kiara_test.raises(format('select pg_temp.approve_merge(%L,%L)',host,pid),'REKAZ_CHANGED','a booking cancelled in Rekaz is refused');
 update public.rekaz_reservations set status='Done' where source_id='merge-a';
 perform kiara_test.raises(format('select pg_temp.approve_merge(%L,%L)',host,
   pg_temp.merge_preview(host,guest,'{"mergeOrderId":null,"sourceId":"merge-a","sourceHash":"h1"}')),'REKAZ_CHANGED','an ordinary Done service is still refused');
 perform pg_temp.approve_merge(host,pid);
 perform kiara_test.ok((select count(*)=2 from public.order_visit_services where order_id=host and merged_from_order_id=guest),'every service reaches the specialist''s visit');
 perform kiara_test.ok((select duration_minutes=180 and price=host_price from public.driver_orders where id=host),'the visit is extended and its fare is unchanged');
 perform kiara_test.ok((select status='pending' and merged_into_order_id=host and driver_id is null and district_id is null and price is null from public.driver_orders where id=guest),'the booking stays live with no driver or fare');
 perform kiara_test.ok((select count(*)=2 from public.order_service_notifications where order_id=host),'the specialist and driver are each told once');
 perform kiara_test.ok((select count(*)=1 from public.operation_events where aggregate_id=guest and event_type='order.merged_into_visit'),'the merge is in the audit trail');
 perform kiara_test.ok((pg_temp.approve_merge(host,pid)->>'replayed')='true','a retry does not merge twice');

 perform kiara_test.raises(format('update public.driver_orders set driver_id=%L where id=%L',dr,guest),'مضموم','no driver on a merged booking');
 perform kiara_test.raises(format('update public.driver_orders set status=''sent'' where id=%L',guest),'مضموم','a merged booking cannot be sent');
 perform kiara_test.raises(format('update public.driver_orders set status=''cancelled'' where id=%L',guest),'مضموم','a merged booking cannot be cancelled alone');
 perform kiara_test.raises(format('update public.driver_orders set district_id=%L where id=%L',dist,guest),'مضموم','no fare on a merged booking');
 update public.driver_orders set duration_minutes=125 where id=guest;

 update public.driver_orders set status='cancelled',dispatch_state='cancelled' where id=host;
 perform kiara_test.ok((select merged_into_order_id is null and status='pending' from public.driver_orders where id=guest),'cancelling the visit frees the booking');
 perform kiara_test.ok((select count(*)=2 from public.order_visit_services where order_id=guest and merged_from_order_id is null),'and gives its services back');
 update public.driver_orders set driver_id=dr where id=guest;
 perform kiara_test.ok((select driver_id=dr from public.driver_orders where id=guest),'a freed booking can be dispatched normally');
end $$;
rollback;
