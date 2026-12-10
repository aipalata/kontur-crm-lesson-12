create schema if not exists crm_private;
create extension if not exists pgcrypto with schema extensions;
revoke all on schema crm_private from public, anon, authenticated;

create table crm_private.settings(id boolean primary key default true check(id), token_hash text not null);
create table crm_private.workspaces(
  id uuid primary key, payload jsonb, version bigint not null default 0,
  lease_id uuid, lease_until timestamptz not null default '-infinity', pending_at timestamptz,
  created_at timestamptz not null default now(), expires_at timestamptz not null default now()+interval '7 days'
);
create index crm_due_jobs on crm_private.workspaces(pending_at) where pending_at is not null;
create table crm_private.deals(
  workspace_id uuid not null references crm_private.workspaces(id) on delete cascade,
  id integer not null check(id between 1 and 5), name text not null,
  status text not null check(status in ('Открыта','Закрыта')), days integer not null check(days>=0),
  next_step text not null check(length(next_step)<=1000), priority text not null check(priority in ('Обычный','Высокий')),
  primary key(workspace_id,id)
);
create table crm_private.model_usage(day date primary key, calls integer not null);
alter table crm_private.settings enable row level security;
alter table crm_private.workspaces enable row level security;
alter table crm_private.deals enable row level security;
alter table crm_private.model_usage enable row level security;

create function crm_private.read_workspace(p_id uuid) returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('version',w.version,'snapshot',case when w.payload is null then null else
    w.payload || jsonb_build_object('deals',(select jsonb_agg(to_jsonb(d)-'workspace_id' order by d.id) from crm_private.deals d where d.workspace_id=w.id)) end)
  from crm_private.workspaces w where w.id=p_id and w.expires_at>now();
$$;

create function public.crm_backend(p_action text,p_token text,p_workspace uuid default null,p_lease uuid default null,p_state jsonb default null,p_pending_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; n integer;
begin
  if p_token is null or not exists(select 1 from crm_private.settings where token_hash=encode(extensions.digest(p_token,'sha256'),'hex')) then
    raise exception 'Backend authorization required' using errcode='42501';
  end if;
  if p_action='read' then return crm_private.read_workspace(p_workspace); end if;
  if p_action='due' then
    select coalesce(jsonb_agg(id),'[]'::jsonb) into result from (select id from crm_private.workspaces where pending_at<=now() and lease_until<=now() and expires_at>now() order by pending_at limit 5) d;
    return result;
  end if;
  if p_action='reserve_model_call' then
    insert into crm_private.model_usage(day,calls) values((now() at time zone 'UTC')::date,1)
      on conflict(day) do update set calls=crm_private.model_usage.calls+1 where crm_private.model_usage.calls<200 returning calls into n;
    if n is null then raise exception 'Daily demo limit reached'; end if;
    return jsonb_build_object('calls',n);
  end if;
  if p_action='lock' then
    if p_lease is null then raise exception 'Lease required'; end if;
    insert into crm_private.workspaces(id) values(p_workspace) on conflict do nothing;
    update crm_private.workspaces set lease_id=p_lease,lease_until=now()+interval '180 seconds' where id=p_workspace and lease_until<=now() and expires_at>now();
    if not found then return jsonb_build_object('busy',true); end if;
    return crm_private.read_workspace(p_workspace);
  end if;
  if p_action='release' then
    update crm_private.workspaces set lease_id=null,lease_until='-infinity' where id=p_workspace and lease_id=p_lease;
    return jsonb_build_object('released',true);
  end if;
  if p_action in ('commit','checkpoint') then
    if not exists(select 1 from crm_private.workspaces where id=p_workspace and lease_id=p_lease and lease_until>now()) then raise exception 'Workspace lease lost'; end if;
    if jsonb_typeof(p_state->'deals')<>'array' or jsonb_array_length(p_state->'deals')<>5 or octet_length(p_state::text)>3000000 then raise exception 'Invalid workspace state'; end if;
    delete from crm_private.deals where workspace_id=p_workspace;
    insert into crm_private.deals(workspace_id,id,name,status,days,next_step,priority)
      select p_workspace,d.id,d.name,d.status,d.days,d.next_step,d.priority from jsonb_to_recordset(p_state->'deals') as d(id integer,name text,status text,days integer,next_step text,priority text);
    update crm_private.workspaces set payload=p_state-'deals',version=version+1,pending_at=p_pending_at,
      lease_id=case when p_action='commit' then null else p_lease end,
      lease_until=case when p_action='commit' then '-infinity'::timestamptz else now()+interval '180 seconds' end where id=p_workspace;
    return jsonb_build_object('saved',true);
  end if;
  raise exception 'Unknown backend operation';
end;
$$;
revoke all on function public.crm_backend(text,text,uuid,uuid,jsonb,timestamptz) from public, authenticated;
grant execute on function public.crm_backend(text,text,uuid,uuid,jsonb,timestamptz) to anon;
