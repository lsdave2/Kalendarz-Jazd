drop function public.hb_resolve_login_email(text);
drop function public.hb_resolve_admin_login_email(text);
drop table horsebook.admin_login_aliases;
alter table horsebook.instructor_members drop column login_name;

-- Keep the existing admin/instructor calendar projections behind a membership check.
alter function public.hb_calendar(date,date) set schema horsebook;
alter function horsebook.hb_calendar(date,date) rename to calendar_for_staff;
revoke all on function horsebook.calendar_for_staff(date,date) from public,anon,authenticated;

create function public.hb_calendar(p_from date,p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists(select 1 from horsebook.admin_members where user_id=auth.uid())
     and not exists(select 1 from horsebook.instructor_members where user_id=auth.uid()) then
    raise exception 'Staff access required' using errcode='42501';
  end if;
  return horsebook.calendar_for_staff(p_from,p_to);
end $$;
revoke all on function public.hb_calendar(date,date) from public,anon,authenticated;
grant execute on function public.hb_calendar(date,date) to authenticated;

insert into horsebook.schema_version values(23);
