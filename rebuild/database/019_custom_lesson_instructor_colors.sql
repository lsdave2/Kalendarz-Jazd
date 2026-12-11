-- Include the assigned instructor's calendar color in each custom booking.
create or replace function public.hb_calendar(p_from date,p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare admin boolean; begin
  if p_from is null or p_to is null or p_to<p_from or p_to>p_from+93 then raise exception 'Choose a date range of at most 94 days'; end if;
  admin:=exists(select 1 from horsebook.admin_members where user_id=auth.uid());
  return jsonb_build_object('lessons',(select coalesce(jsonb_agg(
    (case when admin then to_jsonb(l) else to_jsonb(l)-'notes' end)
    || jsonb_build_object('instructor_name',i.name,'instructor_color',i.color,'series_revision',s.revision,'bookings',(
      select coalesce(jsonb_agg((case when admin then to_jsonb(b) else
        jsonb_build_object('id',b.id,'client_id',b.client_id,'horse_id',b.horse_id,'removed',b.removed,'attendance',b.attendance) end)
        || jsonb_build_object('client_name',coalesce(b.guest_name,c.name),'horse_name',h.name,'instructor_name',bi.name)
        || (case when l.kind='custom' then jsonb_build_object('instructor_id',b.instructor_id,'instructor_color',bi.color) else '{}'::jsonb end)
        order by coalesce(b.guest_name,c.name),b.id),'[]') from horsebook.bookings b left join horsebook.clients c on c.id=b.client_id
          left join horsebook.horses h on h.id=b.horse_id left join horsebook.instructors bi on bi.id=b.instructor_id
        where b.lesson_id=l.id and (admin or not b.removed))) order by l.date,l.start_minute,l.id),'[]')
    from horsebook.lessons l left join horsebook.instructors i on i.id=l.instructor_id left join horsebook.series s on s.id=l.series_id
    where l.date between p_from and p_to),
    'events',(select coalesce(jsonb_agg(to_jsonb(e) order by e.date,e.start_minute,e.id),'[]') from horsebook.events e where e.date between p_from and p_to),
    'settings',(select coalesce(jsonb_agg(to_jsonb(x)),'[]') from horsebook.settings x));
end $$;

insert into horsebook.schema_version values(19);
