-- 소스별 페이지 커서. YC API 는 25곳씩 257페이지로 나눠 주는데 수집이 1페이지만 읽어서,
-- 1페이지가 다 처리된 뒤로는 매 실행이 같은 25곳만 보고 새 항목 0건이었다(2026-11-25~12-02 헬스체크 경고).
-- ingest 가 cursor 페이지부터 과거 배치를 이어 읽고, 다 본 페이지를 넘기면 cursor 를 올린다.
alter table public.sources add column if not exists cursor int;
