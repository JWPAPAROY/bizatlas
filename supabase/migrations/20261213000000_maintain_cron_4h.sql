-- maintain 을 하루 2회(08:30·14:30 UTC) → 4시간마다(수집 :07 의 23분 뒤)로.
-- 1회 판단 최대 12건이라 하루 24건이 상한이었는데, 12/8 이후 유입이 하루 16~41건이라 적체가 쌓였다(2026-12-13 미처리 103건).
-- 6회 × 12건 = 하루 72건. AI 호출은 1회 최대 24번.
select cron.alter_job(
  (select jobid from cron.job where jobname = 'bizatlas-maintain'),
  schedule := '30 */4 * * *'
);
