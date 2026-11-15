-- 정부 지원사업 업종 흐름 월별 기록. grants 는 마감 30일 뒤 지워지므로, 그 달에 한 번이라도 접수 중이던 공고를 달별로 남긴다.
-- 업종(sectors)은 BizAtlas taxonomy category 슬러그, 업종 무관 공고는 func(자금·수출·인력 등). 분류 규칙은 scripts/lib/grant-sector.mjs.
-- 용도: '정부 공고 비중 vs 해외 투자 비중' 비교(업종 단위). 공고 하나하나를 카드에 붙이지 않는다(2026-11-15 측정에서 불합격).

create table if not exists public.grant_month (
  month       text not null check (month ~ '^\d{4}-\d{2}$'),   -- KST 기준 YYYY-MM
  grant_id    text not null,
  title       text not null,
  region      text,
  kind        text,
  sectors     text[] not null default '{}',
  func        text,
  amount_won  bigint,
  first_seen  date not null default (now() at time zone 'Asia/Seoul')::date,
  last_seen   date not null default (now() at time zone 'Asia/Seoul')::date,
  primary key (month, grant_id)
);
alter table public.grant_month enable row level security;
do $$ begin
  create policy "grant_month public read" on public.grant_month for select to anon, authenticated using (true);
exception when duplicate_object then null; end $$;

create or replace function public.upsert_grant_month(p_secret text, p_month text, p_rows jsonb) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare n int;
begin
  perform private.check_writer('opportunities', p_secret);
  insert into public.grant_month (month, grant_id, title, region, kind, sectors, func, amount_won)
  select p_month, r.grant_id, r.title, r.region, r.kind, coalesce(r.sectors, '{}'), r.func, r.amount_won
  from jsonb_to_recordset(p_rows) as r(grant_id text, title text, region text, kind text, sectors text[], func text, amount_won bigint)
  on conflict (month, grant_id) do update set
    title = excluded.title, region = excluded.region, kind = excluded.kind, sectors = excluded.sectors,
    func = excluded.func, amount_won = excluded.amount_won, last_seen = (now() at time zone 'Asia/Seoul')::date;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.upsert_grant_month(text, text, jsonb) from public;
grant execute on function public.upsert_grant_month(text, text, jsonb) to anon, authenticated;

-- 달별·업종별 집계(여러 업종에 걸친 공고는 1/n 로 나눠 센다)
create or replace view public.grant_sector_monthly with (security_invoker = on) as
select month, sector, round(sum(w)::numeric, 2) as grants, count(*) as touching
from (
  select month, unnest(sectors) as sector, 1.0 / cardinality(sectors) as w from public.grant_month where cardinality(sectors) > 0
  union all
  select month, 'func:' || coalesce(func, '기타'), 1.0 from public.grant_month where cardinality(sectors) = 0
) s
group by month, sector;
grant select on public.grant_sector_monthly to anon, authenticated;

-- 분류 오류 수정: OpenAI 가 security 로 들어가 해외 투자 비중을 왜곡하고 있었다(라운드 합 $146B)
update public.businesses set category = 'ai_infra', updated_at = now() where name = 'OpenAI' and category = 'security';
