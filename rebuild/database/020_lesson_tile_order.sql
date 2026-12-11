alter table horsebook.lessons add column calendar_column integer check (calendar_column>=0);

create function horsebook.clear_lesson_calendar_column() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (new.date,new.start_minute,new.duration_minutes) is distinct from (old.date,old.start_minute,old.duration_minutes) then
    new.calendar_column:=null;
  end if;
  return new;
end $$;

create trigger lessons_clear_calendar_column before update of date,start_minute,duration_minutes on horsebook.lessons
for each row execute function horsebook.clear_lesson_calendar_column();
revoke all on function horsebook.clear_lesson_calendar_column() from public,anon,authenticated;

create function public.hb_reorder_lesson_tiles(p_operation_id uuid,p_lesson_id uuid,p_expected_revision integer,
  p_column integer,p_peer_id uuid,p_peer_revision integer,p_peer_column integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare cached jsonb; lesson horsebook.lessons; peer horsebook.lessons;
begin
  cached:=horsebook.begin_operation(p_operation_id,'reorder_lesson_tiles',jsonb_build_object('id',p_lesson_id,
    'revision',p_expected_revision,'column',p_column,'peer_id',p_peer_id,'peer_revision',p_peer_revision,'peer_column',p_peer_column));
  if cached is not null then return cached; end if;
  select * into lesson from horsebook.lessons where id=p_lesson_id;
  select * into peer from horsebook.lessons where id=p_peer_id;
  if lesson.id is null or peer.id is null or lesson.revision is distinct from p_expected_revision or peer.revision is distinct from p_peer_revision then
    raise exception 'Lesson changed or no longer exists; reload before reordering' using errcode='40001';
  end if;
  if lesson.id=peer.id or lesson.date<>peer.date or lesson.status<>'scheduled' or peer.status<>'scheduled'
    or lesson.start_minute>=peer.start_minute+peer.duration_minutes or peer.start_minute>=lesson.start_minute+lesson.duration_minutes then
    raise exception 'Reordering requires two overlapping scheduled lessons';
  end if;
  if p_column is null or p_peer_column is null or least(p_column,p_peer_column)<0 or p_column=p_peer_column then
    raise exception 'Choose two different calendar columns';
  end if;
  update horsebook.lessons set calendar_column=case when id=lesson.id then p_column else p_peer_column end,revision=revision+1
    where id in (lesson.id,peer.id);
  return horsebook.finish_operation(p_operation_id,jsonb_build_object('lesson_id',lesson.id,'peer_id',peer.id));
end $$;

revoke all on function public.hb_reorder_lesson_tiles(uuid,uuid,integer,integer,uuid,integer,integer) from public,anon,authenticated;
grant execute on function public.hb_reorder_lesson_tiles(uuid,uuid,integer,integer,uuid,integer,integer) to authenticated;

insert into horsebook.schema_version values(20);
