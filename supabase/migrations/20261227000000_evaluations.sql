-- 사업 아이템 평가 (/evaluate). 공개 사이트이므로 아이템·결과는 비공개.
-- 짧은 비밀번호는 site_unlock 에서만 받고, 맞으면 긴 토큰을 준다. 나머지 함수와 현장 검증(field_*)은 전부 토큰('field' 시크릿)으로만 열린다.
-- 비밀번호와 토큰은 공개 저장소에 적지 않는다. 등록: private.unlock_access 에 (비밀번호, 'field' 시크릿 원본) 한 줄.
create table if not exists evaluations (
  id uuid primary key default gen_random_uuid(),
  idea text not null,
  status text not null default 'running' check (status in ('running', 'done', 'failed')),
  result jsonb,
  overrides jsonb not null default '{}'::jsonb,   -- 사람이 고친 답 {"1-2":"예"}
  error text,
  created_at timestamptz not null default now(),
  deleted_at timestamptz                          -- 지우면 내용은 비우고 행만 남긴다(하루 횟수 계산용)
);
alter table evaluations enable row level security;
revoke all on evaluations from anon, authenticated;

create table if not exists private.unlock_access (
  id boolean primary key default true check (id),
  pin text not null,
  token text not null
);
create table if not exists private.unlock_fails (at timestamptz not null default now());

-- 틀리면 null. 예외를 던지면 실패 기록까지 되돌려지므로 던지지 않는다.
-- 틀린 입력은 24시간에 20번까지 — 이미 토큰을 받은 기기는 잠겨도 계속 쓸 수 있다.
create or replace function site_unlock(p_pin text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_token text;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('site_unlock'));
  delete from private.unlock_fails where at < now() - interval '24 hours';
  if (select count(*) from private.unlock_fails) >= 20 then
    return jsonb_build_object('locked', true);
  end if;
  select token into v_token from private.unlock_access where pin = p_pin;
  if v_token is null then insert into private.unlock_fails default values; end if;
  return jsonb_build_object('token', v_token);
end;
$$;

-- 하루 5번: 평가 1번에 AI 를 6번쯤 부르고, 무료 한도(하루 약 100번)를 자동 수집과 나눠 쓴다. 날짜는 KST.
create or replace function evaluation_start(p_secret text, p_idea text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_idea text := btrim(p_idea);
begin
  perform private.check_writer('field', p_secret);
  if v_idea is null or char_length(v_idea) not between 8 and 200 then
    raise exception '아이템은 8~200자로 적어 주세요' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('evaluation_start'));
  if (select count(*) from evaluations
      where created_at >= date_trunc('day', now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul') >= 5 then
    raise exception '오늘 평가 5번을 다 썼습니다' using errcode = '22023';
  end if;
  insert into evaluations (idea) values (v_idea) returning id into v_id;
  return v_id;
end;
$$;

create or replace function evaluation_finish(p_secret text, p_id uuid, p_result jsonb, p_error text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform private.check_writer('field', p_secret);
  update evaluations set result = p_result, error = p_error, status = case when p_error is null then 'done' else 'failed' end
    where id = p_id and status = 'running' and deleted_at is null;
end;
$$;

create or replace function evaluation_read(p_secret text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform private.check_writer('field', p_secret);
  return coalesce((select jsonb_agg(to_jsonb(e) - 'deleted_at' order by e.created_at) from evaluations e where e.deleted_at is null), '[]'::jsonb);
end;
$$;

-- p_answer 가 null 이면 고친 답을 되돌린다
create or replace function evaluation_answer(p_secret text, p_id uuid, p_key text, p_answer text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform private.check_writer('field', p_secret);
  if p_key !~ '^[1-8]-[1-3]$' or (p_answer is not null and p_answer not in ('예', '아니오', '모름')) then
    raise exception '없는 답' using errcode = '22023';
  end if;
  update evaluations set overrides = case when p_answer is null then overrides - p_key else overrides || jsonb_build_object(p_key, p_answer) end
    where id = p_id and deleted_at is null;
  if not found then raise exception '없는 평가' using errcode = 'P0002'; end if;
end;
$$;

create or replace function evaluation_delete(p_secret text, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform private.check_writer('field', p_secret);
  update evaluations set idea = '', result = null, overrides = '{}', error = null, deleted_at = now() where id = p_id;
end;
$$;

-- 법인 명부와 정확히 일치하는 이름만 돌려준다
create or replace function evaluation_dart_lookup(p_secret text, p_names text[]) returns text[]
language plpgsql security definer set search_path = public as $$
begin
  perform private.check_writer('field', p_secret);
  return coalesce((select array_agg(distinct n.name) from unnest(p_names[1:20]) as n(name)
    join dart_corps d on d.canonical = canonical_name(n.name)), '{}');
end;
$$;

do $$
declare f text;
begin
  foreach f in array array['site_unlock(text)', 'evaluation_start(text, text)', 'evaluation_finish(text, uuid, jsonb, text)', 'evaluation_read(text)',
    'evaluation_answer(text, uuid, text, text)', 'evaluation_delete(text, uuid)', 'evaluation_dart_lookup(text, text[])'] loop
    execute format('revoke execute on function %s from public, authenticated', f);
    execute format('grant execute on function %s to anon', f);
  end loop;
end $$;
