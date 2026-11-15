-- 보조금 지도: 기업마당 지원사업 공고(공공데이터포털 15157820, 공공누리 제3유형 출처표시·변경금지)
-- 원문(공고명·사업개요)은 바꾸지 않고 그대로 보관·표시한다. 금액·지역·종류는 원문에서 규칙으로 뽑은 '보조 열'이다.
-- 쓰기는 scripts/grants.mjs 가 upsert_grants(시크릿)로만 한다. 시크릿은 기회 깔때기와 같은 'opportunities' 작성자.

create table if not exists public.grants (
  id            text primary key,            -- pblancId
  title         text not null,               -- 공고명(원문)
  url           text,                        -- 기업마당 공고 URL
  ministry      text,                        -- 소관기관
  agency        text,                        -- 수행기관
  field         text,                        -- 지원 분야 대분류(금융·기술·인력·수출·내수·창업·경영·기타)
  target        text,                        -- 지원 대상(원문)
  hashtags      text[] not null default '{}',
  summary       text,                        -- 사업개요(원문 HTML)
  apply_method  text,
  apply_url     text,
  contact       text,
  file_url      text,                        -- 공고문 파일(본문 출력용)
  file_name     text,
  period        text,                        -- 신청기간 원문
  begin_on      date,
  end_on        date,                        -- 신청 마감(상시·예산 소진 시는 null)
  region        text not null default '전국',  -- 시·도(규칙으로 뽑음)
  kind          text,                        -- 금액 확인 / 융자·보증 / 비율 지원 / 금액 미표기 / 기업 대상 아님
  amount_won    bigint,                      -- 기업당 최대 지원금(원), kind='금액 확인'일 때만
  amount_monthly boolean not null default false,
  amount_unit   text,                        -- 기업당·1인당 등
  amount_text   text,                        -- 금액을 뽑은 원문 구절
  ratio_pct     int,                         -- '비용의 70% 지원'
  posted_at     timestamptz,
  updated_at    timestamptz,
  views         int,
  fetched_at    timestamptz not null default now()
);
create index if not exists grants_end_on on public.grants (end_on);
create index if not exists grants_amount on public.grants (amount_won desc nulls last);
create index if not exists grants_region on public.grants (region);

alter table public.grants enable row level security;
do $$ begin
  create policy "grants public read" on public.grants for select to anon, authenticated using (true);
exception when duplicate_object then null; end $$;

create or replace function public.upsert_grants(p_secret text, p_rows jsonb) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare n int;
begin
  perform private.check_writer('opportunities', p_secret);
  insert into public.grants (id, title, url, ministry, agency, field, target, hashtags, summary, apply_method, apply_url, contact,
    file_url, file_name, period, begin_on, end_on, region, kind, amount_won, amount_monthly, amount_unit, amount_text, ratio_pct,
    posted_at, updated_at, views, fetched_at)
  select r.id, r.title, r.url, r.ministry, r.agency, r.field, r.target, coalesce(r.hashtags, '{}'), r.summary, r.apply_method, r.apply_url, r.contact,
    r.file_url, r.file_name, r.period, r.begin_on, r.end_on, coalesce(r.region, '전국'), r.kind, r.amount_won, coalesce(r.amount_monthly, false), r.amount_unit, r.amount_text, r.ratio_pct,
    r.posted_at, r.updated_at, r.views, now()
  from jsonb_to_recordset(p_rows) as r(id text, title text, url text, ministry text, agency text, field text, target text, hashtags text[], summary text,
    apply_method text, apply_url text, contact text, file_url text, file_name text, period text, begin_on date, end_on date, region text, kind text,
    amount_won bigint, amount_monthly boolean, amount_unit text, amount_text text, ratio_pct int, posted_at timestamptz, updated_at timestamptz, views int)
  on conflict (id) do update set
    title = excluded.title, url = excluded.url, ministry = excluded.ministry, agency = excluded.agency, field = excluded.field, target = excluded.target,
    hashtags = excluded.hashtags, summary = excluded.summary, apply_method = excluded.apply_method, apply_url = excluded.apply_url, contact = excluded.contact,
    file_url = excluded.file_url, file_name = excluded.file_name, period = excluded.period, begin_on = excluded.begin_on, end_on = excluded.end_on,
    region = excluded.region, kind = excluded.kind, amount_won = excluded.amount_won, amount_monthly = excluded.amount_monthly, amount_unit = excluded.amount_unit,
    amount_text = excluded.amount_text, ratio_pct = excluded.ratio_pct, posted_at = excluded.posted_at, updated_at = excluded.updated_at, views = excluded.views,
    fetched_at = now();
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.upsert_grants(text, jsonb) from public;
grant execute on function public.upsert_grants(text, jsonb) to anon, authenticated;   -- 시크릿 대조로 막는다(기회 깔때기와 같은 방식)

-- 마감이 한참 지난 공고 정리(수집 스크립트가 호출)
create or replace function public.prune_grants(p_secret text) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare n int;
begin
  perform private.check_writer('opportunities', p_secret);
  delete from public.grants where end_on < current_date - 30;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.prune_grants(text) from public;
grant execute on function public.prune_grants(text) to anon, authenticated;
