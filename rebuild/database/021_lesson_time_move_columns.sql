create or replace function horsebook.clear_lesson_calendar_column() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (new.date,new.start_minute,new.duration_minutes) is distinct from (old.date,old.start_minute,old.duration_minutes)
    and current_setting('horsebook.keep_calendar_column',true) is distinct from 'on' then
    new.calendar_column:=null;
  end if;
  return new;
end $$;

create function horsebook.move_lesson_time(p_operation_id uuid,p_lesson_id uuid,p_expected_revision integer,
  p_start_minute integer,p_columns jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare cached jsonb; l horsebook.lessons; selected_column integer;
begin
  cached:=horsebook.begin_operation(p_operation_id,'move_lesson_time',
    jsonb_build_object('id',p_lesson_id,'revision',p_expected_revision,'start_minute',p_start_minute)
    || case when p_columns is null then '{}'::jsonb else jsonb_build_object('columns',p_columns) end);
  if cached is not null then return cached; end if;
  select * into l from horsebook.lessons where id=p_lesson_id for update;
  if not found or l.revision is distinct from p_expected_revision then
    raise exception 'Lesson changed or no longer exists; reload before moving' using errcode='40001';
  end if;
  if l.status='cancelled' then raise exception 'Cancelled lessons cannot be dragged'; end if;
  if p_start_minute is null or p_start_minute<0 or p_start_minute+l.duration_minutes>1440 then
    raise exception 'Lesson start must keep the lesson within its day';
  end if;
  if p_start_minute<>l.start_minute then
    if p_columns is not null then
      if jsonb_typeof(p_columns)<>'array' then raise exception 'Expected a lesson column plan'; end if;
      select c.calendar_column into selected_column
        from jsonb_to_recordset(p_columns) as c(id uuid,calendar_column integer) where c.id=l.id;
      if selected_column is null or exists(select 1 from jsonb_to_recordset(p_columns) as c(id uuid,calendar_column integer)
        group by c.id having count(*)>1 or c.id is null or min(c.calendar_column)<0 or count(c.calendar_column)=0) then
        raise exception 'Invalid lesson column plan';
      end if;
      if exists(select 1 from jsonb_to_recordset(p_columns) as c(id uuid,revision integer)
        left join horsebook.lessons peer on peer.id=c.id
        where peer.id is null or peer.date<>l.date or peer.status<>'scheduled' or peer.revision is distinct from c.revision) then
        raise exception 'A lesson in the column plan changed; reload before moving' using errcode='40001';
      end if;
      if exists(with planned as (
        select peer.id,c.calendar_column,case when peer.id=l.id then p_start_minute else peer.start_minute end as start_minute,peer.duration_minutes
        from jsonb_to_recordset(p_columns) as c(id uuid,calendar_column integer) join horsebook.lessons peer on peer.id=c.id)
        select 1 from planned a join planned b on a.id<b.id and a.calendar_column=b.calendar_column
          and a.start_minute<b.start_minute+b.duration_minutes and b.start_minute<a.start_minute+a.duration_minutes) then
        raise exception 'Overlapping lessons cannot share a calendar column';
      end if;
      perform set_config('horsebook.keep_calendar_column','on',true);
    end if;
    update horsebook.lessons set start_minute=p_start_minute,calendar_column=selected_column,revision=revision+1 where id=l.id;
    if p_columns is not null then
      perform set_config('horsebook.keep_calendar_column','off',true);
      update horsebook.lessons peer set calendar_column=c.calendar_column,revision=peer.revision+1
        from jsonb_to_recordset(p_columns) as c(id uuid,calendar_column integer)
        where peer.id=c.id and peer.id<>l.id and peer.calendar_column is distinct from c.calendar_column;
    end if;
    update horsebook.bookings set revision=revision+1,
      review_status=case when last_decision_id is not null
        and ((l.date + make_interval(mins=>l.start_minute+l.duration_minutes)) at time zone 'Europe/Warsaw') <= now()
        and ((l.date + make_interval(mins=>p_start_minute+l.duration_minutes)) at time zone 'Europe/Warsaw') > now()
        then 'needs_review' else review_status end
      where lesson_id=l.id and not removed;
  end if;
  return horsebook.finish_operation(p_operation_id,(select to_jsonb(x)||jsonb_build_object('bookings',(
    select coalesce(jsonb_agg(to_jsonb(b) order by b.id),'[]') from horsebook.bookings b where b.lesson_id=l.id))
    from horsebook.lessons x where x.id=l.id));
end $$;
revoke all on function horsebook.move_lesson_time(uuid,uuid,integer,integer,jsonb) from public,anon,authenticated;

-- Preserve the existing RPC signature and operation payload for older frontends and pending retries.
create or replace function public.hb_move_lesson_time(p_operation_id uuid,p_lesson_id uuid,p_expected_revision integer,p_start_minute integer)
returns jsonb language sql security definer set search_path = '' as $$
  select horsebook.move_lesson_time(p_operation_id,p_lesson_id,p_expected_revision,p_start_minute,null);
$$;

create function public.hb_move_lesson_time(p_operation_id uuid,p_lesson_id uuid,p_expected_revision integer,p_start_minute integer,p_columns jsonb)
returns jsonb language sql security definer set search_path = '' as $$
  select horsebook.move_lesson_time(p_operation_id,p_lesson_id,p_expected_revision,p_start_minute,p_columns);
$$;
revoke all on function public.hb_move_lesson_time(uuid,uuid,integer,integer,jsonb) from public,anon,authenticated;
grant execute on function public.hb_move_lesson_time(uuid,uuid,integer,integer,jsonb) to authenticated;

create or replace function public.hb_health() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('schema_version',1,'lesson_time_columns',true,'admin',exists(
    select 1 from horsebook.admin_members where user_id=auth.uid()));
$$;

insert into horsebook.schema_version values(21);
