# BizAtlas

전세계 비즈니스 모델을 **같은 축으로 분해해 비교**하는 아카이브.

링크 모음이 아니라는 게 요점이다. 수집은 누구나 한다 — 차별점은 수집한 것을 자유 텍스트가 아니라
**통제 어휘(taxonomy)로 태깅**해서, "구독 모델이면서 자본이 거의 안 들고 한국에서도 통할 만한 것"
같은 질문을 필터 한 번으로 던질 수 있게 만드는 데 있다.

> ### ⚠️ 한국 검증은 로컬 스크립트로만 돌아간다
>
> `opendart.fss.or.kr` 은 **TLS 1.2 + AES128-GCM-SHA256**(RSA 키 교환, 순방향 비밀성 없음)을 쓴다.
> Supabase 엣지 함수의 Deno 런타임은 rustls 기반이라 이 암호군을 의도적으로 지원하지 않아
> 핸드셰이크 단계에서 실패한다(`received fatal alert: HandshakeFailure`).
> Node 는 OpenSSL 이라 문제없으므로 **한국 시드는 `scripts/seed-korea.mjs` 로 로컬 실행**한다.
> 엣지 함수 `seed-proven` 의 `region: "korea"` 경로는 같은 이유로 쓸 수 없다(글로벌 경로는 정상).
>
> ```bash
> # 법인 고유번호 적재 (최초 1회, 이후 분기 1회면 충분 — 현재 118,583건 적재됨)
> DART_API_KEY=xx SUPABASE_URL=xx SUPABASE_SERVICE_ROLE_KEY=xx node scripts/sync-dart-corps.mjs
>
> # 한국 검증 코퍼스 시드 (카테고리 생략 시 proven 이 가장 빈약한 곳을 자동 선택)
> DART_API_KEY=xx GEMINI_API_KEY=xx SUPABASE_URL=xx SUPABASE_SERVICE_ROLE_KEY=xx \
>   node scripts/seed-korea.mjs fintech 8
> ```

## 구조화 축

| 축 | 값 |
|---|---|
| 수익 모델 | 구독 / 사용량 과금 / 거래 수수료 / 마켓플레이스 / 광고 / 프리미엄 … (13종) |
| 해자 | 네트워크 효과 / 데이터 우위 / 전환 비용 / 브랜드 / 규제 … (10종) |
| 고객 유형 | B2B / B2C / B2B2C / D2C / B2G / P2P |
| 산업 | 20종 |
| 자본 집약도 | 1(노트북 한 대) ~ 5(공장·인허가) |
| 복제 용이성 | 1(따라하기 어려움) ~ 5(주말이면 복제) |
| 한국 적용성 | 1(규제·문화상 부적합) ~ 5(거의 그대로 통함) |

어휘는 코드가 아니라 `taxonomy` 테이블에 있다(60개 전부 `description` 보유). 축을 늘려도 재배포가 필요 없다.

**1~5 척도는 세 곳(`Scale.jsx`의 `AXES`, 세 파이프라인 프롬프트, `rescore.mjs`)에서 문구가 일치해야 한다.**
한때 `ingest` 는 1~5 를 다 정의했는데 `seed-proven`·`seed-korea` 는 1·3·5 만 있어, 같은 축인데 등급별로
다른 잣대가 적용되고 있었다. 앵커를 고치면 반드시 `rescore.mjs` 로 기존 데이터를 다시 매길 것.

**한국 적용성은 여러 렌즈 중 하나다.** 카드에 이 축만 표시했더니 사실상 대표 지표로 읽혔다 —
세 축을 나란히 보여준다.

### 판단 층

축만으로는 비교까지만 되고 "그래서 뭘 해야 하나"가 안 나온다. 그래서 세 필드를 더 둔다.

| 필드 | 내용 |
|---|---|
| `startup_scale` | 한국에서 최소 규모로 시작할 때 드는 금액과 그 돈의 용처 |
| `korea_analogs` / `korea_analog_note` | 국내에 같은 모델을 하는 사업자. 없으면 "왜 없는가"가 핵심 |
| `regulatory_notes` | 한국에서 걸리는 인허가·규제 |

**`korea_analogs` 는 실재 회사명이라 환각 위험이 가장 크다.** 프롬프트에서 "확실한 것만, 애매하면
빈 배열"을 강하게 요구하고 화면에도 AI 생성물임을 명시한다. 그래도 검증 없이 신뢰해선 안 된다.

### 트렌드 층 (`/trends`, 2026-10-07)

900건이 넘으면서 "판단 도구" 외에 **투자 흐름 관측**이라는 용도가 생겼다. 다만 이 데이터가 재는 것은
시장이 아니라 **테크 매체가 보도한 것**이다. 화면과 집계(`src/lib/trends.js`)는 이 전제 위에서 세 가지 왜곡을 막는다.

- **소스 구성 변화 ≠ 트렌드.** 8/12 유럽 소스를 추가하자 유럽 비중이 40%→51%로 뛰었다. 월별 비중은
  소스별 비중을 전 기간 소스 비중으로 고정 가중 평균해 보정한다. **지역 축은 보정하지 않는다**(소스 자체가 지역별이라 신호가 지워진다).
- **작은 표본.** 150건 미만인 달은 변화 계산에서 빼고, 중앙값 칸은 5건 미만이면 숨긴다.
- **라운드가 아닌 돈.** `funding_usd_m`·`funding_stage` 는 `traction.funding` 자유 텍스트를 정규식으로 파싱한 값이다
  (`supabase/functions/_shared/funding.js`, ingest 와 백필이 같은 파일을 import). IPO·대출·인수·보조금·기업가치·누적액은
  VC 라운드 집계에서 뺀다. 금액은 고정 환율 USD 근사치다.

태그는 `_shared/tags.js` 의 `tagKey()`(공백·대소문자 제거)와 `tag_aliases` 테이블(대표 표기·영↔한 동의어)로 정규화한다.
2,809종 → 2,559종. ingest 가 저장 직전에 적용한다.

**승격 누락·오탐 (2026-10-07 수정).** 승격 모드가 오래된 60건만 매일 재검사해 Alibaba·Tesla·ByteDance 가 두 달간
emerging 에 남아 있었다 → `promote_checked_at` 순환. 고친 뒤 100건을 한꺼번에 병렬 조회하자 위키데이터 응답이 비어
전부 "엔티티 없음"으로 떨어졌다 → 동시 5개 제한 + 429 재시도 + 응답에 `wikidata_http` 집계(0건이 막힌 건지 진짜 없는 건지 구분).
전량 재검사로 약 70건이 승격됐는데, 표제어만 일치한 경로에서 Creem(1969년 동명 엔티티)·Relay(1852년)·Integral·Bolt(에스토니아
차량호출)가 섞여 되돌렸다 → 이름만 일치하면 **AI 추정 설립연도와 5년 이내 + 국가 일치**를 추가로 요구한다.

**투자 라운드 테이블 (`funding_rounds`, 2026-10-07).** 예전엔 회사당 1행이라 같은 회사의 두 번째 라운드 기사가
중복(23505)으로 반려되며 투자 정보도 함께 버려졌다. 이제 회사 1 : 라운드 N.
- 기록은 DB 함수 `record_funding_round()` 하나로만 한다 — canonical 이름으로 회사 찾기, 같은 라운드 중복 판정
  (같은 단계 + 금액 15% 이내 + 120일 이내 = 여러 매체의 같은 보도), 회사 카드(`businesses.funding_*`)를 최신 라운드로 갱신.
  쓰기 함수라 anon 실행 권한을 회수했다(ingest 는 service_role).
- ingest: 새 회사면 라운드 기록, **중복 회사면 회사는 반려하되 라운드는 추가**(AI 호출은 이미 끝났으니 추가 비용 0).
- `/trends`·주간·월간 보고의 금액 집계는 이 테이블 기준(`roundsToRows`). 시간축은 보도 시각 `reported_at`.
- 기존 587건은 회사당 1라운드(처음 보도된 기사)로 이관했다. 그 이전의 후속 라운드는 복구할 수 없다.

## 스택

- **프론트엔드** — Vite + React 19 + Tailwind v4, GitHub Pages 배포 (HashRouter)
- **DB** — Supabase Postgres (프로젝트 `skalhldjvspoaacdxgjg`, 서울 리전)
- **수집** — Supabase Edge Function `ingest`(최신 동향) / `seed-proven`(검증 코퍼스) + Gemini
- **검증** — Wikidata(글로벌) / DART 전자공시(한국)
- **스케줄** — Supabase 내부 `pg_cron` + `pg_net` 이 **4시간마다**(KST 01/05/09/13/17/21시 7분, 정각 혼잡 회피) 수집 함수를 호출한다.
  외부 스케줄러(GitHub Actions)를 쓰지 않아 의존성이 하나 적고, 시크릿 사본도 GitHub 에 둘 필요가 없다.

라이브: https://jwpaparoy.github.io/bizatlas/

## 두 가지 등급 (tier)

자동 수집만 두면 미국 초기 스타트업만 쌓인다(초기 데이터 기준 YC 96%, ai_infra 40%).
아직 작동하는지 아무도 모르는 회사에 대해 AI 가 "작동하는 구조적 이유"를 쓰는 건 분석이 아니라 추측이다.
그래서 등급을 나누고 **검증된 쪽을 화면 기본값**으로 삼는다.

| tier | 채우는 방법 | 화면 |
|---|---|---|
| `proven` | `seed-proven`: 후보 생성(AI) → 실체·사실 조회 → 3관문 → 축 태깅(AI) | 기본 |
| `emerging` | `ingest`: 소스 자동 수집 | "최신 동향" 토글 |

**등급은 출처가 아니라 실체 확인 여부로 정한다.** tier 를 파이프라인으로만 정하면 OpenAI·Airbnb·Ford
처럼 명백히 검증된 회사가 "TechCrunch 로 들어왔다"는 이유만으로 미검증 칸에 갇힌다.
`seed-proven` 의 **승격 모드**가 기존 `emerging` 을 Wikidata 로 재검증해 올린다 — 축 태깅은 이미
되어 있으므로 **AI 를 한 번도 쓰지 않는다**(쿼터 0). 2026-08-11 첫 실행에서 12건이 올라왔다.

```bash
curl -X POST .../functions/v1/seed-proven -H "x-ingest-secret: ..." -d '{"mode":"promote","limit":80}'
```

승격은 재현율보다 **정밀도**를 택한다(검증된 모델 칸이 이 서비스의 신뢰 기준선이라서).
3관문에 더해 **동일 회사 확증**을 요구한다: 도메인이 양쪽에 다 있으면 도메인 일치, 없으면 표제어 완전 일치.
이때 `website` 가 기사 URL 인 행(위 fallback 버그)은 도메인 근거로 쓰지 않는다 — 그대로 두면
`techcrunch.com ≠ openai.com` 이라며 멀쩡한 회사를 전부 떨군다.

**3관문** — 업력 5년 이상 / 기업 실체 확인 / 규모·저명성 확인. 통과 근거는 `evidence` 컬럼에 남기고 화면에 그대로 노출한다.

핵심 원칙은 **역할 분리**다. 설립일·매출·직원수 같은 **숫자는 검증 소스가**, 수익모델·해자·한국 적용성 같은
**구조 해석만 AI 가** 담당한다. 섞으면 AI 가 그럴듯한 수치를 지어낸다.

### 검증 소스

| 지역 | 소스 | 관문 매핑 |
|---|---|---|
| 글로벌 | Wikidata | 업력 = `P571` 설립일 / 실체 = `P31` 기업 타입 / 규모 = 매출·직원수·위키백과 언어판 수 |
| 한국 | DART 전자공시 | 업력 = `company.json` 의 `est_dt` / 실체 = `corp_code` 존재 / 규모 = 상장사 매출 또는 외부감사 대상 사실 |

DART 조회에서 실제로 밟은 함정 세 가지:

1. **서비스명 ≠ 법인명** — 배달의민족→우아한형제들, 오늘의집→버킷플레이스, 지그재그→카카오스타일,
   아이디어스→백패커, 올웨이즈→레브잇. 후보 생성 시 `corp_name_kr` 을 함께 받는다.
2. **동명 법인 오탐** — "에이블리"로 조회하면 2002년 설립의 무관한 법인이 잡히고 진짜
   (에이블리코퍼레이션)를 놓친다. AI 에게 **예상 설립연도**를 함께 받아 DART 값과 5년 넘게
   어긋나면 반려한다. 실제로 "브랜디 → 브랜디드인더스트리(2020 vs 예상 2014)"를 이 검사로 걸러냈다.
   자회사를 집는 것도 막아야 한다(와디즈 → 와디즈파이낸스) → 이름이 정확히 일치하는 법인을 우선한다.
3. **법인격 접두사** — AI 는 "주식회사 버킷플레이스"처럼 앞에 붙이는데 DART 등록명에는 없다.
   앞뒤 모두 제거해야 조회된다. 자산유동화 SPC(제일차·유동화전문 등)도 이름만 같으므로 제외한다.

**한국에 DART 를 쓰는 이유**: Wikidata 는 한국 기업 커버리지가 사실상 없다. 배달의민족·무신사는 기업
엔티티 자체가 없고 카카오페이·아프리카TV·리디도 데이터 공백으로 탈락한다. DART 는 고유번호 기반이라
EDGAR 같은 이름 전문검색 오탐도 없다.

호출:

```bash
# 글로벌 — 엣지 함수 (category 생략 시 proven 이 가장 빈약한 카테고리를 자동 선택)
curl -X POST .../functions/v1/seed-proven -H "x-ingest-secret: ..." \
  -d '{"category":"fintech","count":10}'

# 한국 — 로컬 스크립트 (위 TLS 제약 참고)
node scripts/seed-korea.mjs fintech 8
```

## 스크립트

전부 로컬 실행이며 `GEMINI_API_KEY` · `SUPABASE_URL` · `SUPABASE_SERVICE_ROLE_KEY` 를 환경변수로 받는다.

| 스크립트 | 하는 일 | 언제 |
|---|---|---|
| `sync-dart-corps.mjs` | DART 법인 고유번호 적재 (현재 118,583건) | 분기 1회 (`DART_API_KEY` 필요) |
| `seed-korea.mjs [분야] [개수]` | 한국 검증 코퍼스 시드 | 코퍼스를 늘릴 때 (`DART_API_KEY` 필요) |
| `rescore.mjs [건수]` | 1~5 척도 재평가 | **척도 앵커를 바꾼 뒤 반드시** |
| `enrich-decision.mjs [건수]` | 판단 층 3필드 생성 | 신규 데이터가 쌓인 뒤 |
| `maintain.ps1` | 위 둘 + 승격 검사를 몰아서 실행 | **앵커 수정 후 전량 재평가할 때만** |
| `healthcheck.mjs` | 파이프라인 이상 감지 (anon 키만 필요) | GitHub Actions 가 매일 자동 실행 |
| `monthly-report.mjs [--month=YYYY-MM]` | 월간 변화 동향 → 텔레그램. 소스 보정 + 유의성 필터(2%p·z≥2) 통과분만 짚고 Gemini 가 그 숫자로만 해설 | 매월 1일 자동 |
| `weekly-report.mjs` | 지난주 요약 → 텔레그램 (anon 키, 토큰 없으면 콘솔 미리보기) | GitHub Actions 가 매주 월요일 자동 실행 |
| `backfill-trends.mjs [--dry]` | 투자 라운드 구조화 + 태그 표기 정규화 (**AI 0회**, 멱등) | `_shared/funding.js`·`tags.js` 규칙을 고친 뒤 |

`rescore` 와 `enrich-decision` 은 `scored_at` · `decided_at` 으로 진행 상태를 남겨 **이어서 실행된다.**
Gemini 무료 쿼터가 하루 한정이라 한 번에 못 끝나므로 이게 없으면 매번 처음부터 다시 태우게 된다.
전체를 다시 돌리려면 해당 컬럼을 `null` 로 비우면 된다.

```bash
node scripts/rescore.mjs           # 아직 재평가 안 된 것만
node scripts/enrich-decision.mjs   # 아직 판단 층이 없는 것만
```

### 자동 운영 — 노트북과 무관하게 돈다

| 무엇 | 어디서 | 언제 |
|---|---|---|
| 수집 (`ingest`) | Supabase pg_cron `bizatlas-ingest` | 4시간마다 (KST 01/05/09/13/17/21시 7분) |
| 재평가 · 판단 층 · 승격 (`maintain`) | Supabase pg_cron `bizatlas-maintain` | 4시간마다 (KST 01:30 · 05:30 · … · 21:30) |
| 이상 감지 (`healthcheck.mjs`) → 실패 시 텔레그램 | GitHub Actions `health.yml` | 매일 09:20 KST |
| 주간 보고 (`weekly-report.mjs`) → 텔레그램 | GitHub Actions `weekly.yml` | 매주 월 09:30 KST |
| 월간 보고 (`monthly-report.mjs`) → 텔레그램 | GitHub Actions `monthly.yml` | 매월 1일 09:40 KST |
| 예약 워크플로 비활성 방지 (60일 규칙) | GitHub Actions `keepalive.yml` | 매월 1·15일 12:00 KST |
| 배포 | GitHub Actions `deploy.yml` | `main` 푸시 시 |

> ### ⚠️ 2026-09-18 ~ 10-07: maintain 이 19일간 한 건도 못 채웠다
>
> 증상: 헬스체크가 12일 연속 실패("3일 넘게 미처리 234건"), pg_cron 은 계속 `succeeded`.
> 원인 사슬: 1순위 모델 503 → 2순위 **사고형 모델**(gemini-3-flash-preview)로 폴백 → 이 모델은 **사고 토큰도
> `maxOutputTokens` 에서 깎아** 한도 1024 에서 본문이 비고(`finishReason=MAX_TOKENS`) JSON 파싱 실패 →
> 호출에 타임아웃이 없어 150초를 넘기고 `WORKER_RESOURCE_LIMIT`(546) 로 함수째 사망 →
> 실패 표시가 없어 다음 날 **같은 맨 앞 행**을 또 뽑음.
> 수정: 전 파이프라인 `maxOutputTokens` 8192 · 호출당 40초 타임아웃(넘기면 다음 모델) ·
> `maint_attempts` 로 실패 행을 뒤로 · cron 하루 2회(하루 신규 ~15건 × 2호출 = 30 > 1회 상한 24).
> **교훈:** `thinkingConfig` 는 모델마다 지원이 달라(flash-lite-latest 는 `thinkingBudget` 에 400) 쓰지 말고 한도를 넉넉히.
> 546 은 "연산 부족"이라고 쓰여 있지만 실제로는 **응답 대기 중 벽시계 초과**였다.

`maintain` 은 원래 로컬 예약 작업이었으나 **2026-08-11 에 엣지 함수로 옮겼다**
(`scripts/rescore.mjs`·`enrich-decision.mjs` 는 fetch 만 쓰므로 Deno 에서 그대로 돈다).
1회 95초 예산이라 **10~12건이 상한**이다 — 평상시 신규가 하루 1~8건이라 충분하지만,
앵커를 고쳐 100건 넘게 다시 매겨야 할 때는 로컬 `maintain.ps1` 을 반복 실행하는 쪽이 훨씬 빠르다
(프로세스를 새로 띄우면 모델 폴백 체인이 앞에서부터 다시 시도된다).

**`pg_cron` 의 `succeeded` 를 믿지 말 것.** `pg_net` 이 HTTP 요청을 던진 시점에 성공으로
기록되므로 함수가 500 으로 죽어도 계속 `succeeded` 로 남는다. 실제 상태는 `ingest_runs` 나
헬스체크로 봐야 한다. (`timeout_milliseconds` 를 안 주면 pg_net 기본값 5초에 걸려
결과를 아예 못 받으므로 두 잡 모두 170초를 명시해뒀다.)

> PowerShell 5.1 은 BOM 없는 .ps1 을 ANSI 로 읽어 한글 문자열이 깨지고 파서 에러가 난다.
> 이 repo 의 .ps1 을 편집할 때는 **UTF-8 with BOM 유지**할 것.

## 수집 파이프라인

```
소스 fetch → 정규화 → 중복 컷 → 얇은 원문 사전 컷 → Gemini 구조화 → 어휘 검증 → insert
```

소스는 `sources` 테이블에서 켜고 끈다 (코드 수정 불필요).

| 소스 | 형식 | 비고 |
|---|---|---|
| Y Combinator | 공개 JSON API | 구조화 필드가 풍부해 품질이 가장 좋다 (누적 채택률 61%) |
| EU-Startups | RSS | 유럽. 투자유치 기사 중심 — **첫 실행 10건 중 6건 채택으로 현재 최고 수율** |
| e27 | RSS | 동남아. 피드에 본문이 통째로 들어온다 |
| TechNode | RSS | 중국. 제품·정책 뉴스 비중이 높아 반려율은 높다 |
| ~~Product Hunt~~ | Atom | **2026-08-11 중단.** 155건 판정에 채택 0건 — 피드 본문이 태그라인 한 줄이라 구조적으로 수율이 0이다 (147건은 `MIN_TEXT_CHARS` 가 AI 전에 잘라냈고, 태운 8건도 전부 반려) |
| Hacker News (Show HN) | Algolia API | `/search`(points 랭킹) 사용 — `search_by_date` 는 신규 글이라 점수가 0이라 전부 걸러진다 |
| TechCrunch | RSS | 회사 소개가 아닌 기사가 섞여 AI 판별 의존도가 높다 |
| TechCrunch Venture | RSS | **투자유치 금액의 주력 소스** — 18건 중 13건에 금액이 명시된다 |

투자유치·매출 지표는 **소스에 금액이 적혀 있어야** 들어온다. YC API 에는 투자 필드가 아예 없고
(`teamSize`, `batch`, `status`, `tags` 뿐), 뉴스 RSS 는 `description` 이 요약 1~2문장뿐이라
**기사 본문을 별도로 fetch** 한다(AI 비용 없음).

검토했으나 채택하지 않은 것 — **SEC EDGAR Form D**: `efts.sec.gov` 는 기업명 검색이 아니라 공시
전문검색이라 `Caution`·`Conifer` 같은 일반 단어 이름에서 오탐이 심하다(YC 10곳 테스트: 본체 매칭 0건,
오탐 3건). 신생 스타트업은 아직 공시 전이고 미국 한정이라는 문제도 있다.

설계상 지켜야 하는 제약:

- **Gemini 무료 티어 한도는 "모델별 하루 20회"다** (quotaId `GenerateRequestsPerDayPerProjectPerModel-FreeTier`).
  429 의 `Please retry in 39s` 문구 때문에 분당 한도로 착각하기 쉬운데 하루가 지나야 회복된다.
  모델마다 쿼터 버킷이 다르므로 `GEMINI_MODELS` 폴백 체인으로 용량을 늘린다 (5개 × 20 ≈ 하루 100건).
  **별칭은 실제 모델과 버킷을 공유한다** — `gemini-flash-latest` = `gemini-3.6-flash`. 둘 다 넣어도 소용없다.
  `gemini-3.1-flash-lite-preview` 도 `gemini-3.1-flash-lite` 와 같은 버킷이다.
  체인에서 뺀 것: `gemma-4-*`(system_instruction·JSON 모드 무시), `gemini-2.5-*`·`gemini-2.0-*`(퇴역).
  `gemini-3.5-flash` 는 과거 깨진 JSON 때문에 뺐다가 **2026-08-11 재검증 후 다시 넣었다**(3회 연속 정상).
  버킷 확인법: 200 응답의 `modelVersion`. `ListModels` 응답에 있어도 실제로는 404 인 모델이 있으니
  (2026-08 기준 `gemini-2.5-flash`) 목록만 믿지 말고 실제 요청 형태로 찔러볼 것.
- **모델 퇴역(404)은 429 와 똑같이 다음 모델로 넘겨야 한다.** 2026-08-11 에 `gemini-2.0-*` 두 개가
  404 로 사라졌는데, 404 가 폴백 분기에 안 걸려 있어서 체인이 죽은 모델에 갇힌 채 남은 항목을
  전부 즉시 실패시켰다(재평가 118건 중 79건). 다섯 파이프라인 모두 404 를 폴백 조건에 넣어뒀다.
- **Supabase 엣지 함수는 150초 idle timeout.** 새 호출 시작은 `TIME_BUDGET_MS`(95초)에서 멈춘다.
- **한 번 판정한 항목은 `seen_items` 에 남겨 다시 AI 에 태우지 않는다.** 반려된 것도 남긴다.
  **JSON 파싱 실패는 반려가 아니라 재시도로 처리하되, `MAX_ATTEMPTS`(2회) 상한을 둔다.**
  모델이 잘못 뱉은 것이지 항목의 문제가 아니라 바로 반려하면 멀쩡한 항목이 버려지는데,
  반대로 상한이 없으면 구조적으로 처리 불가능한 항목(본문이 길어 응답이 잘리는 기사 등)이
  매 실행마다 영원히 AI 를 태운다 — 실측으로 하루 12~18회, 전체 예산의 10~15% 가 여기서 샜다.
  `verdict='retry'` 는 큐에 남고, 상한에 닿으면 `'rejected'` 로 확정된다.
  **쿼터 소진 실패는 attempts 로 세지 않는다** (항목 잘못이 아니라서, 세면 쿼터가 마른 날
  큐 뒤쪽이 애먼 이유로 영구 반려된다).
- **수집 단위는 회사지 제품이 아니다.** 프롬프트가 name 을 "회사/제품명"으로 받고 있어서
  "OpenAI AI Smart Speaker"·"Spotify (AI Remix & Covers)"·"Kindle Scribe Colorsoft" 같은
  제품 발표 기사가 회사 행으로 쌓였다. 같은 실체가 이름만 달리해 중복되면 `canonical_key`
  유니크 인덱스도 못 막는다. → name 은 **운영 주체 회사명**으로 강제하고, 알려진 회사의
  신제품·신기능 기사와 펀드·ETF 는 반려한다. 중복(23505)은 에러가 아니라 반려로 확정한다.
- **`hq_country` 는 통제 어휘가 없는 자유 텍스트라 프롬프트만으로는 샌다** — "United States" 45건
  옆에 "USA" 9건이 따로 쌓여 있었다. `COUNTRY_ALIASES` 로 코드에서 한 번 더 정규화한다.
- **`region` 에 global 을 남발하면 축이 죽는다.** "인터넷으로 어디서나 쓴다"는 이유로 global 이
  붙어 42/118 이 global 이었다. global 은 여러 대륙에 실제 거점이 있는 다국적 기업에만 쓴다(→ 9건).
- **위키데이터는 유명 서비스를 "회사"로 모델링하지 않는다.** Spotify(P31=브랜드·스트리밍서비스,
  sitelinks 104)가 P31 화이트리스트에서 탈락하고, 같은 이름의 **빈 껍데기 엔티티**가 대신 잡혀
  "규모 확인 불가"로 떨어졌다. → 업종·법인격·본사·대표·매출·직원수(P452/P1454/P159/P169/P2139/P1128)
  중 하나만 있어도 기업으로 인정하고, 검색 결과 중 **근거가 가장 두꺼운 엔티티**를 고른다.
  (지명 오탐 방어는 유지된다 — Kupang 같은 지명에는 이 클레임이 하나도 없다.)
- **뉴스 소스에서 `cand.url` 은 회사 홈페이지가 아니라 기사 URL 이다.** AI 가 website 를 못 뽑았을 때
  이걸 fallback 으로 쓰면 회사 웹사이트 칸에 `techcrunch.com` 이 들어간다(실제로 42건 발생, 정리 완료).
  `ARTICLE_LINK_KINDS`(rss·atom)는 fallback 하지 않는다. YC·HN 은 항목 링크가 실제 제품 URL 이라 유효하다.

## 로컬 실행

```bash
npm install
cp .env.example .env   # VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY 채우기
npm run dev
```

## 배포

**`main` 에 푸시하면 자동 배포된다** (`.github/workflows/deploy.yml` → GitHub Pages).
필요한 repo secret 은 `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (등록 완료).

수동 배포가 필요하면 `.\deploy.ps1` 로 `gh-pages` 브랜치에 직접 올릴 수도 있다.
단 Pages 소스는 Actions 이므로 평소에는 쓸 일이 없다.

### 자격증명

이 PC 에는 GitHub 계정이 둘이라 (`gh` = JWPAPAROY, 시스템 credential manager = knwwhr)
**이 repo 에서만** 토큰을 갈아끼워 쓴다. 전역 설정을 바꾸면 knwwhr 프로젝트 푸시가 깨진다.

```bash
git config --local credential.helper ""      # 시스템 manager 무력화 (빈 값이 목록을 리셋)
git config --local --add credential.helper \
  '!f() { echo username=JWPAPAROY; echo "password=$(cat /c/Users/knoww/.secrets/bizatlas-gh-token.txt)"; }; f'
```

토큰에는 `repo` + **`workflow`** 스코프가 필요하다. `workflow` 가 없으면
`.github/workflows/*.yml` 푸시만 거부된다. gh CLI 의 OAuth 토큰에는 이 스코프가 없어
별도 PAT 을 `.secrets/bizatlas-gh-token.txt` 에 두고 쓴다.

## 시크릿 현황

Supabase 엣지 함수 secret:

| 이름 | 용도 | 상태 |
|---|---|---|
| `GEMINI_API_KEY` | 구조화 (bizatlas 전용 키 — investar 와 쿼터를 나누지 않는다) | 설정됨 |
| `INGEST_SECRET` | 수집·시드 함수 호출 인증 | 설정됨 |
| `DART_API_KEY` | 등록은 돼 있으나 **엣지 함수에서는 쓸 수 없다**(위 TLS 제약). 실제 사용은 로컬 스크립트. | 설정됨 |

로컬 `.secrets/` (repo 에 커밋 금지):

| 파일 | 용도 |
|---|---|
| `supabase-pat.txt` | Supabase PAT · `INGEST_SECRET` · Gemini 키 · DART 키 |
| `bizatlas-gh-token.txt` | GitHub PAT (`repo` + `workflow`) |

GitHub repo secret: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (빌드용), `INGEST_SECRET`
— `INGEST_SECRET` 은 수집을 pg_cron 으로 옮긴 뒤로 쓰이지 않지만, GitHub Actions 로 되돌릴 때를 위해 남겨둔다.

## 보안

- 클라이언트는 **읽기 전용**이다. RLS 로 `businesses`(published 만) · `taxonomy` · `sources` ·
  `ingest_runs` 만 열려 있고, 쓰기는 service_role 을 쓰는 엣지 함수만 가능하다.
- `seen_items` · `dart_corps` 는 정책을 주지 않아 anon 에게 완전히 차단된다 (파이프라인 내부 정보).

## 데이터 신뢰도

**숫자와 해석의 출처가 다르다.** 신뢰도 순으로:

| | 내용 | 출처 |
|---|---|---|
| 검증됨 | 설립일 · 매출 · 직원수 · 법인 실체 | Wikidata / DART. `evidence` 에 출처 링크와 함께 남는다 |
| AI 해석 | 수익모델 · 해자 · 1~5 점수 세 축 | 회사 설명을 읽고 매긴 값. 재무 계산이 아니다 |
| AI 생성 (위험) | 국내 유사 사업자 · 시작 규모 · 규제 | **실재 회사명·법령을 다루므로 환각 위험이 가장 크다** |

`emerging` 등급은 공개된 소개 문구만 읽고 만든 것이라 전반적으로 신뢰도가 더 낮다.
탐색·발상용이며, 판단 전에는 원문과 1차 자료를 확인해야 한다.
