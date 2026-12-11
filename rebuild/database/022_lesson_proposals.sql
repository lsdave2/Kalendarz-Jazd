create table horsebook.instructor_members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  login_name text not null unique check (login_name ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  display_name text not null check (btrim(display_name)<>'')
);

-- A proposal can refer to a new lesson or to one that has since been deleted.
create table horsebook.lesson_proposals (
  id uuid primary key default gen_random_uuid(),
  lesson_id uuid not null unique,
  base_revision integer,
  revision integer not null default 1,
  before_lesson jsonb,
  after_lesson jsonb not null,
  submitters jsonb not null,
  updated_at timestamptz not null default now()
);
alter table horsebook.instructor_members enable row level security;
alter table horsebook.lesson_proposals enable row level security;
revoke all on horsebook.instructor_members,horsebook.lesson_proposals from public,anon,authenticated;
create trigger audit_lesson_proposals after insert or update or delete on horsebook.lesson_proposals
  for each row execute function horsebook.audit_change();

create function public.hb_resolve_login_email(p_identifier text) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(public.hb_resolve_admin_login_email(p_identifier),(
    select u.email::text from horsebook.instructor_members m join auth.users u on u.id=m.user_id
    where m.login_name=lower(btrim(p_identifier))));
$$;

create or replace function public.hb_health() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('schema_version',1,'lesson_time_columns',true,'lesson_proposals',true,
    'admin',is_admin,'instructor_name',instructor_name,
    'proposal_count',case when is_admin or instructor_name is not null then (select count(*) from horsebook.lesson_proposals) end)
  from (select exists(select 1 from horsebook.admin_members where user_id=auth.uid()) as is_admin,
    (select display_name from horsebook.instructor_members where user_id=auth.uid()) as instructor_name) roles;
$$;

create function public.hb_instructor_references() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists(select 1 from horsebook.instructor_members where user_id=auth.uid()) then
    raise exception 'Instructor access required' using errcode='42501';
  end if;
  return jsonb_build_object(
    'clients',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'archived',archived) order by name,id),'[]') from horsebook.clients),
    'horses',(select coalesce(jsonb_agg(to_jsonb(h) order by name,id),'[]') from horsebook.horses h),
    'instructors',(select coalesce(jsonb_agg(to_jsonb(i)-'lesson_rate' order by name,id),'[]') from horsebook.instructors i),
    'settings',(select coalesce(jsonb_agg(to_jsonb(s) order by key),'[]') from horsebook.settings s),
    'last_lesson_start_minute',(select coalesce((
      select (a.after_row->>'start_minute')::integer from horsebook.audit_events a
      where a.table_name='lessons' and a.before_row is null and a.after_row->>'id'=l.id::text
      order by a.created_at,a.id limit 1
    ),l.start_minute) from horsebook.lessons l order by l.created_at desc,l.id desc limit 1));
end $$;

-- Use the same writer lock, audit context and request cache as admin operations.
create function horsebook.begin_member_operation(op uuid, op_name text, payload jsonb, actor uuid, actor_name text)
returns jsonb language plpgsql set search_path = '' as $$
declare existing horsebook.operations;
begin
  if op is null then raise exception 'Operation ID is required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('horsebook.business-write',0));
  select * into existing from horsebook.operations where id=op;
  if found then
    if existing.name<>op_name or existing.request<>payload or existing.actor_id<>actor then
      raise exception 'Operation ID was reused with a different request' using errcode='22023';
    end if;
    if existing.result is null then raise exception 'Incomplete operation'; end if;
    return existing.result;
  end if;
  insert into horsebook.operations(id,name,request,actor_id,actor_name) values(op,op_name,payload,actor,actor_name);
  perform set_config('horsebook.operation_id',op::text,true);
  return null;
end $$;

create or replace function horsebook.begin_operation(op uuid, op_name text, payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid:=horsebook.require_admin();
begin
  return horsebook.begin_member_operation(op,op_name,payload,actor,
    (select display_name from horsebook.admin_members where user_id=actor));
end $$;

-- This projection is shared by the editor and queue. Financial fields stay on
-- the live bookings, apart from the editable price of a custom participant.
create function horsebook.proposal_lesson(lid uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id',l.id,'date',l.date,'start_minute',l.start_minute,'duration_minutes',l.duration_minutes,
    'kind',l.kind,'title',l.title,'instructor_id',l.instructor_id,'status',l.status,'notes',l.notes,'bookings',(
      select coalesce(jsonb_agg(jsonb_build_object('id',b.id,'client_id',case when l.kind<>'custom' then b.client_id end,
        'client_name',coalesce(b.guest_name,c.name),'horse_id',b.horse_id,'instructor_id',case when l.kind='custom' then b.instructor_id end)
        || case when l.kind='custom' then jsonb_build_object('cash_amount',b.cash_amount) else '{}'::jsonb end order by b.id),'[]')
      from horsebook.bookings b left join horsebook.clients c on c.id=b.client_id where b.lesson_id=l.id and not b.removed))
  from horsebook.lessons l where l.id=lid;
$$;

create function horsebook.normalize_lesson_proposal(lid uuid, draft jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  lesson_date date:=(draft->>'date')::date;
  starts integer:=(draft->>'start_minute')::integer;
  duration integer:=(draft->>'duration_minutes')::integer;
  lesson_kind text:=draft->>'kind';
  lesson_status text:=draft->>'status';
  instructor uuid:=(draft->>'instructor_id')::uuid;
  item jsonb; booking_id uuid; cid uuid; hid uuid; iid uuid; participant text; price numeric(12,2);
  match_count integer;
  bookings jsonb:='[]';
  booking_ids uuid[]:=array[]::uuid[];
  client_ids uuid[]:=array[]::uuid[];
  new_names text[]:=array[]::text[];
begin
  if lesson_date is null or starts is null or starts<0 or duration is null or duration not between 5 and 720
    or starts+duration>1440 or lesson_kind is null or lesson_kind not in ('individual','group','custom')
    or lesson_status is null or lesson_status not in ('scheduled','cancelled') then
    raise exception 'Invalid lesson details';
  end if;
  if lesson_kind='custom' then instructor:=null; end if;
  if instructor is not null and not exists(select 1 from horsebook.instructors where id=instructor) then
    raise exception 'Unknown instructor';
  end if;
  if jsonb_typeof(draft->'bookings') is distinct from 'array' or jsonb_array_length(draft->'bookings') not between 1 and 50
    or (lesson_kind='individual' and jsonb_array_length(draft->'bookings')<>1) then
    raise exception 'Invalid participant count';
  end if;
  for item in select value from jsonb_array_elements(draft->'bookings') loop
    booking_id:=(item->>'id')::uuid;
    cid:=case when lesson_kind<>'custom' then (item->>'client_id')::uuid end;
    hid:=(item->>'horse_id')::uuid;
    iid:=case when lesson_kind='custom' then (item->>'instructor_id')::uuid end;
    participant:=btrim(item->>'client_name');
    if cid is null and lesson_kind<>'custom' then
      select count(*),min(id::text)::uuid into match_count,cid from horsebook.clients
        where not archived and lower(btrim(name))=lower(participant);
      if match_count>1 then raise exception 'Several clients have this name; select an existing client'; end if;
      if cid is null and exists(select 1 from horsebook.clients where archived and lower(btrim(name))=lower(participant)) then
        raise exception 'This client is archived; restore the client before adding a lesson';
      end if;
    end if;
    if cid is not null then
      select name into participant from horsebook.clients c where c.id=cid
        and (not c.archived or exists(select 1 from horsebook.bookings where lesson_id=lid and client_id=c.id and not removed));
      if cid=any(client_ids) then raise exception 'Duplicate participant'; end if;
      client_ids:=array_append(client_ids,cid);
      -- Reuse an existing booking, including one previously removed.
      booking_id:=coalesce((select id from horsebook.bookings where lesson_id=lid and client_id=cid),booking_id);
    elsif lesson_kind<>'custom' then
      if lower(participant)=any(new_names) then raise exception 'Duplicate participant'; end if;
      new_names:=array_append(new_names,lower(participant));
    end if;
    if coalesce(length(btrim(participant)),0) not between 1 and 200 then raise exception 'Invalid participant name'; end if;
    if booking_id is null or booking_id=any(booking_ids) or exists(select 1 from horsebook.bookings b where b.id=booking_id
      and (b.lesson_id<>lid or (lesson_kind<>'custom' and b.client_id is distinct from cid))) then
      raise exception 'Invalid participant identity';
    end if;
    booking_ids:=array_append(booking_ids,booking_id);
    if hid is not null and not exists(select 1 from horsebook.horses where id=hid) then raise exception 'Unknown horse'; end if;
    if iid is not null and not exists(select 1 from horsebook.instructors where id=iid) then raise exception 'Unknown instructor'; end if;
    price:=case when lesson_kind='custom' then (item->>'cash_amount')::numeric end;
    if lesson_kind='custom' and (price is null or price<0 or price='NaN'::numeric) then
      raise exception 'Invalid participant price';
    end if;
    bookings:=bookings || jsonb_build_array(jsonb_build_object('id',booking_id,'client_id',cid,
      'client_name',participant,'horse_id',hid,'instructor_id',iid)
      || case when lesson_kind='custom' then jsonb_build_object('cash_amount',price) else '{}'::jsonb end);
  end loop;
  return jsonb_build_object('id',lid,'date',lesson_date,'start_minute',starts,'duration_minutes',duration,
    'kind',lesson_kind,'title',coalesce(draft->>'title',''),'instructor_id',instructor,'status',lesson_status,
    'notes',coalesce(draft->>'notes',''),'bookings',(select jsonb_agg(value order by value->>'id') from jsonb_array_elements(bookings)));
end $$;

create function public.hb_submit_lesson_proposal(p_operation_id uuid,p_expected_revision integer,p_change jsonb,
  p_expected_proposal_revision integer default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  member horsebook.instructor_members;
  pending horsebook.lesson_proposals;
  lid uuid:=(p_change->>'id')::uuid;
  live_revision integer;
  before_lesson jsonb;
  draft jsonb;
  result jsonb;
begin
  select * into member from horsebook.instructor_members where user_id=auth.uid();
  if not found then raise exception 'Instructor access required' using errcode='42501'; end if;
  result:=horsebook.begin_member_operation(p_operation_id,'submit_lesson_proposal',
    jsonb_build_object('change',p_change,'revision',p_expected_revision,'proposal_revision',p_expected_proposal_revision),
    member.user_id,member.display_name);
  if result is not null then return result; end if;
  if lid is null or octet_length(p_change::text)>100000 then raise exception 'Invalid proposed lesson'; end if;
  select l.revision into live_revision from horsebook.lessons l where l.id=lid;
  select * into pending from horsebook.lesson_proposals where lesson_id=lid;
  if p_expected_revision is distinct from live_revision
    or (pending.id is not null and pending.base_revision is distinct from live_revision)
    or (p_change ? 'bookings' and p_expected_proposal_revision is distinct from pending.revision) then
    raise exception 'Lesson or proposal has changed' using errcode='40001';
  end if;
  before_lesson:=coalesce(pending.before_lesson,horsebook.proposal_lesson(lid));
  if p_change ? 'bookings' then
    draft:=horsebook.normalize_lesson_proposal(lid,p_change);
  elsif before_lesson is not null and (p_change ? 'start_minute' or p_change ? 'status') then
    draft:=coalesce(pending.after_lesson,before_lesson);
    if p_change ? 'start_minute' then
      if coalesce((p_change->>'start_minute')::integer,-1)<0
        or (p_change->>'start_minute')::integer+(draft->>'duration_minutes')::integer>1440 then
        raise exception 'Invalid lesson start time';
      end if;
      draft:=jsonb_set(draft,'{start_minute}',p_change->'start_minute');
    end if;
    if p_change ? 'status' then
      if coalesce(p_change->>'status','') not in ('scheduled','cancelled') then raise exception 'Invalid lesson status'; end if;
      draft:=jsonb_set(draft,'{status}',p_change->'status');
    end if;
  else
    raise exception 'Invalid proposed lesson';
  end if;
  if draft is not distinct from coalesce(pending.after_lesson,before_lesson) or draft=before_lesson then
    raise exception 'No changes to propose' using errcode='HB001';
  end if;
  insert into horsebook.lesson_proposals(lesson_id,base_revision,before_lesson,after_lesson,submitters)
    values(lid,p_expected_revision,before_lesson,draft,jsonb_build_object(member.user_id,member.display_name))
    on conflict(lesson_id) do update set after_lesson=excluded.after_lesson,
      submitters=lesson_proposals.submitters || excluded.submitters,revision=lesson_proposals.revision+1,updated_at=now()
    returning jsonb_build_object('id',id,'revision',revision) into result;
  return horsebook.finish_operation(p_operation_id,result);
end $$;

create function public.hb_lesson_proposal_draft(p_lesson_id uuid,p_expected_revision integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare pending horsebook.lesson_proposals;
begin
  if not exists(select 1 from horsebook.instructor_members where user_id=auth.uid()) then
    raise exception 'Instructor access required' using errcode='42501';
  end if;
  select * into pending from horsebook.lesson_proposals where lesson_id=p_lesson_id;
  if not exists(select 1 from horsebook.lessons where id=p_lesson_id and revision=p_expected_revision) then
    raise exception 'Lesson changed' using errcode='40001';
  end if;
  if pending.id is not null and pending.base_revision is distinct from p_expected_revision then
    raise exception 'Lesson changed after proposal' using errcode='HB002';
  end if;
  return jsonb_build_object('lesson',coalesce(pending.after_lesson,horsebook.proposal_lesson(p_lesson_id)),
    'proposal_revision',pending.revision);
end $$;

create function public.hb_lesson_proposals() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists(select 1 from horsebook.instructor_members where user_id=auth.uid()) then perform horsebook.require_admin(); end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'revision',p.revision,'before',p.before_lesson,'after',p.after_lesson,
    'submitters',(select jsonb_agg(value order by value) from jsonb_each_text(p.submitters)),
    'stale',p.base_revision is distinct from l.revision,'updated_at',p.updated_at) order by p.updated_at desc,p.id),'[]')
    from horsebook.lesson_proposals p left join horsebook.lessons l on l.id=p.lesson_id);
end $$;

create function public.hb_decide_lesson_proposal(p_operation_id uuid,p_proposal_id uuid,p_expected_revision integer,p_accept boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare cached jsonb; pending horsebook.lesson_proposals; draft jsonb; bookings jsonb;
begin
  cached:=horsebook.begin_operation(p_operation_id,'decide_lesson_proposal',
    jsonb_build_object('id',p_proposal_id,'revision',p_expected_revision,'accept',p_accept));
  if cached is not null then return cached; end if;
  select * into pending from horsebook.lesson_proposals where id=p_proposal_id;
  if not found or p_expected_revision is distinct from pending.revision then
    raise exception 'Proposal changed' using errcode='40001';
  end if;
  if p_accept is null then raise exception 'Proposal decision is required'; end if;
  if p_accept then
    if pending.base_revision is distinct from (select revision from horsebook.lessons where id=pending.lesson_id) then
      raise exception 'Lesson changed after proposal' using errcode='HB002';
    end if;
    draft:=horsebook.normalize_lesson_proposal(pending.lesson_id,pending.after_lesson);
    -- If a free-text name now resolves to a different participant, review it again.
    if draft is distinct from pending.after_lesson then raise exception 'Participant changed after proposal' using errcode='HB002'; end if;
    select jsonb_agg(x.item || jsonb_build_object(
      'billing_mode',case when draft->>'kind'='custom' then 'cash'
        else coalesce(b.billing_mode,case when exists(select 1 from horsebook.credit_entries e
          where e.client_id=(x.item->>'client_id')::uuid and e.delta<0) then 'package' else 'cash' end) end,
      'units',coalesce(b.units,1),'attendance',coalesce(b.attendance,'unknown'),
      'cash_amount',coalesce((x.item->>'cash_amount')::numeric,b.cash_amount,140)) order by x.item->>'id')
      into bookings from jsonb_array_elements(draft->'bookings') as x(item)
      left join horsebook.bookings b on b.id=(x.item->>'id')::uuid;
    perform horsebook.save_lesson(pending.base_revision,draft || jsonb_build_object('bookings',bookings));
  end if;
  delete from horsebook.lesson_proposals where id=p_proposal_id;
  return horsebook.finish_operation(p_operation_id,jsonb_build_object('accepted',p_accept));
end $$;

revoke all on function horsebook.begin_member_operation(uuid,text,jsonb,uuid,text),
  horsebook.proposal_lesson(uuid),horsebook.normalize_lesson_proposal(uuid,jsonb) from public,anon,authenticated;
revoke all on function public.hb_resolve_login_email(text),public.hb_instructor_references(),
  public.hb_submit_lesson_proposal(uuid,integer,jsonb,integer),public.hb_lesson_proposal_draft(uuid,integer),
  public.hb_lesson_proposals(),public.hb_decide_lesson_proposal(uuid,uuid,integer,boolean) from public,anon,authenticated;
grant execute on function public.hb_resolve_login_email(text) to anon,authenticated;
grant execute on function public.hb_instructor_references(),public.hb_submit_lesson_proposal(uuid,integer,jsonb,integer),
  public.hb_lesson_proposal_draft(uuid,integer),public.hb_lesson_proposals(),
  public.hb_decide_lesson_proposal(uuid,uuid,integer,boolean) to authenticated;

create or replace function horsebook.snapshot() returns jsonb language sql stable set search_path = '' as $$
  select body || jsonb_build_object('schema_version',(select max(version) from horsebook.schema_version),
    'data',(body->'data') || jsonb_build_object(
      'events',(select coalesce(jsonb_agg(to_jsonb(e) order by id),'[]') from horsebook.events e),
      'lesson_proposals',(select coalesce(jsonb_agg(to_jsonb(p) order by id),'[]') from horsebook.lesson_proposals p)))
  from (select horsebook.snapshot_data() as body) base;
$$;
insert into horsebook.schema_version values(22);
