-- PAUSED for testing (29 December 2026): do not apply yet. Staff sign in with email and password only.
-- To switch on, move this file to neon/migrations with the next free number and apply it. Needed before real patient data.
--
-- Staff sessions need a code from an authenticator app (TOTP, RFC 6238) before they get any staff access.
-- From here on `dispatch` is only the gate and the clinic logic is `dispatch_verified`: later migrations must
-- replace `dispatch_verified`. Do not run earlier migrations again after this, as they would overwrite the gate.
-- Lost phone: check who is asking, then delete that person's staff_second_step and staff_verified_sessions rows.
begin;

create extension if not exists pgcrypto with schema public;

create table clinic_private.staff_second_step (
  user_id uuid primary key references neon_auth."user"(id) on delete cascade,
  secret bytea not null,
  -- The session that saw the secret; only it can finish the setup.
  setup_session uuid not null,
  confirmed_at timestamptz,
  last_step bigint not null default 0,
  failures integer not null default 0,
  locked_until timestamptz
);
create table clinic_private.staff_verified_sessions (
  session_id uuid primary key references neon_auth."session"(id) on delete cascade,
  user_id uuid not null references neon_auth."user"(id) on delete cascade,
  verified_at timestamptz not null default now()
);
alter table clinic_private.staff_second_step enable row level security;
alter table clinic_private.staff_verified_sessions enable row level security;
revoke all on clinic_private.staff_second_step, clinic_private.staff_verified_sessions from public;

create function clinic_private.totp(p_secret bytea, p_step bigint)
returns text language plpgsql immutable strict security invoker
set search_path=pg_catalog,pg_temp
as $$
declare
  mac bytea := public.hmac(int8send(p_step),p_secret,'sha1');
  pos integer := get_byte(mac,19) & 15;
begin
  return lpad(((((get_byte(mac,pos) & 127)<<24) | (get_byte(mac,pos+1)<<16) | (get_byte(mac,pos+2)<<8) | get_byte(mac,pos+3)) % 1000000)::text,6,'0');
end;
$$;
revoke all on function clinic_private.totp(bytea,bigint) from public;

-- RFC 6238 test vectors; also proves pgcrypto is where totp expects it.
do $$ begin
  if clinic_private.totp('12345678901234567890',1)<>'287082' or clinic_private.totp('12345678901234567890',37037036)<>'081804' then
    raise exception 'TOTP self-check failed';
  end if;
end $$;

alter function clinic_private.dispatch(uuid,uuid,text,jsonb) rename to dispatch_verified;
revoke all on function clinic_private.dispatch_verified(uuid,uuid,text,jsonb) from public;

create function clinic_private.dispatch(p_actor uuid, p_session uuid, p_action text, p_data jsonb default '{}')
returns jsonb language plpgsql security definer
set search_path = pg_catalog, clinic_private, pg_temp
as $$
declare
  step clinic_private.staff_second_step%rowtype;
  now_step bigint := floor(extract(epoch from now())/30);
  matched bigint;
begin
  if p_actor is null or p_session is null
      or exists(select 1 from clinic_private.staff_verified_sessions v where v.session_id=p_session and v.user_id=p_actor)
      -- dispatch_verified treats an inactive session or banned account as signed out.
      or not exists(select 1 from neon_auth."session" s join neon_auth."user" u on u.id=s."userId"
        where s.id=p_session and s."userId"=p_actor and s."expiresAt">now() and not coalesce(u.banned,false))
      or clinic_private.resolve_staff_role(p_actor)='patient' then
    return clinic_private.dispatch_verified(p_actor,p_session,p_action,p_data);
  end if;

  -- Staff without the second step see what a signed-out visitor sees.
  if p_action in ('public_site','photo','snapshot','slot_list','availability') then
    return clinic_private.dispatch_verified(null,null,p_action,p_data);
  end if;

  case p_action
    when 'me' then
      return jsonb_build_object('user_id',p_actor,'role','patient','second_step',
        case when exists(select 1 from clinic_private.staff_second_step where user_id=p_actor and confirmed_at is not null)
          then 'code' else 'setup' end);
    when 'second_step_setup' then
      insert into clinic_private.staff_second_step as s (user_id,secret,setup_session)
        values(p_actor,public.gen_random_bytes(20),p_session)
        on conflict(user_id) do update set secret=excluded.secret,setup_session=excluded.setup_session,failures=0,locked_until=null
          where s.confirmed_at is null and s.setup_session<>excluded.setup_session;
      select * into step from clinic_private.staff_second_step
        where user_id=p_actor and setup_session=p_session and confirmed_at is null;
      if not found then raise exception 'Second step already set up' using errcode='23505'; end if;
      return jsonb_build_object('email',(select email from neon_auth."user" where id=p_actor),
        'secret',(select string_agg(substr('ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',
          substring(('x'||encode(step.secret,'hex'))::bit(160) from i*5+1 for 5)::bit(5)::integer+1,1),'' order by i)
          from generate_series(0,31) i));
    when 'second_step_verify' then
      select * into step from clinic_private.staff_second_step where user_id=p_actor for update;
      if not found or (step.confirmed_at is null and step.setup_session<>p_session) then
        return jsonb_build_object('refused','setup');
      end if;
      if step.locked_until>now() then return jsonb_build_object('refused','locked'); end if;
      -- One step either side allows for clock drift; a used code never works twice.
      select s into matched from generate_series(now_step-1,now_step+1) s
        where s>step.last_step and clinic_private.totp(step.secret,s)=p_data->>'code' order by s limit 1;
      if matched is null then
        -- Returned, not raised: an exception would roll back the failure count.
        update clinic_private.staff_second_step set failures=failures+1,
          locked_until=case when (failures+1)%5=0 then now()+interval '15 minutes' end where user_id=p_actor;
        if (step.failures+1)%5=0 then
          insert into clinic_private.audit_log(actor_id,action,entity_id) values(p_actor,'staff-second-step-locked',p_actor);
          return jsonb_build_object('refused','locked');
        end if;
        return jsonb_build_object('refused','code');
      end if;
      update clinic_private.staff_second_step set last_step=matched,confirmed_at=coalesce(confirmed_at,now()),
        failures=0,locked_until=null where user_id=p_actor;
      insert into clinic_private.staff_verified_sessions(session_id,user_id) values(p_session,p_actor);
      if step.confirmed_at is null then
        insert into clinic_private.audit_log(actor_id,action,entity_id) values(p_actor,'staff-second-step-enrolled',p_actor);
      end if;
      return clinic_private.dispatch_verified(p_actor,p_session,'me','{}');
    else
      raise exception 'Second sign-in step required' using errcode='28000';
  end case;
end;
$$;
revoke all on function clinic_private.dispatch(uuid,uuid,text,jsonb) from public;

-- On a new project neon/runtime-role.sql creates the role and grants this afterwards.
do $$ begin
  if exists(select 1 from pg_roles where rolname='clinic_app') then
    revoke all on function clinic_private.dispatch_verified(uuid,uuid,text,jsonb) from clinic_app;
    grant execute on function clinic_private.dispatch(uuid,uuid,text,jsonb) to clinic_app;
  end if;
end $$;
commit;
