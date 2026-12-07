// BizAtlas 수집 파이프라인 — 외부 스케줄러(GitHub Actions)가 x-ingest-secret 헤더로 호출.
//
//   소스 fetch → 정규화 → 중복 컷 → Gemini 구조화 → 통제 어휘 검증 → insert
//
// 설계 원칙:
//   1) 비용 유계. 실행당 AI 호출 상한(MAX_AI_CALLS)을 두고, 한 번 판정한 항목은 seen_items 로 기억해 재호출하지 않는다.
//   2) 부분 실패 허용. 소스 하나가 죽어도 나머지는 진행하고, 결과를 ingest_runs 에 남긴다.
//   3) 쓰레기 차단. "회사·비즈니스 모델"이 아닌 항목(단순 뉴스·툴 소개)은 AI 가 is_business=false 로 반려한다.
//
// Deploy: supabase functions deploy ingest --no-verify-jwt
// Secrets: supabase secrets set GEMINI_API_KEY=... INGEST_SECRET=...

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { parseFunding } from '../_shared/funding.js'
import { normalizeTags } from '../_shared/tags.js'

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models'

// 무료 티어 한도는 **모델별 일일 요청 수**다 (quotaId: GenerateRequestsPerDayPerProjectPerModel-FreeTier,
// gemini-3.6-flash 기준 하루 20회). 429 응답의 "retry in 39s" 문구 때문에 분당 한도로 착각하기 쉬운데,
// 하루가 지나야 회복된다. 모델을 바꾸면 쿼터 버킷도 달라지므로, 주력 모델이 소진되면 다음 모델로 넘어간다.
// 앞쪽일수록 품질이 좋다.
// 별칭은 실제 모델과 쿼터를 공유하므로(gemini-flash-latest = gemini-3.6-flash) 버킷이 겹치지 않게 고른다.
// 품질 좋은 순. 실제 요청 형태(system_instruction + JSON 모드)로 검증한 것만 넣었다:
//   - gemini-3.5-flash  : 깨진 JSON 을 뱉어 제외
//   - gemma-4-*         : system_instruction/JSON 모드를 무시해 제외
const GEMINI_MODELS = [
  'gemini-flash-latest',      // 버킷 gemini-3.6-flash
  'gemini-3-flash-preview',   // 버킷 gemini-3-flash-preview
  'gemini-flash-lite-latest', // 버킷 gemini-3.5-flash-lite
  'gemini-3.1-flash-lite',    // 버킷 gemini-3.1-flash-lite
  'gemini-3.5-flash',         // 버킷 gemini-3.5-flash (2026-08 재검증: JSON 정상)
]

// 엣지 함수 실행 시간 한도가 있으므로 한 번에 다 처리하지 않는다. 매일 돌면 충분히 쌓인다.
// Gemini 호출이 건당 10~13초라 순차 처리하면 예산 안에 10건도 못 넘긴다 → 병렬 처리한다.
// Supabase 엣지 함수는 응답이 없으면 150초에 끊는다(IDLE_TIMEOUT). 마지막 호출이 끝나고
// DB 정리까지 마칠 시간이 필요하므로 신규 호출 시작은 95초에서 멈춘다.
// 일일 한도(모델당 20회) × 모델 수가 실질 상한이다. 하루 1회 cron 이므로 그 한 번에 다 쓴다.
const MAX_AI_CALLS = 40
const CONCURRENCY = 4
const TIME_BUDGET_MS = 95_000

// 요청 수는 일일 한도라 분당 페이싱이 의미 없지만, 입력 토큰에는 분당 한도가 따로 있다
// (GenerateContentInputTokensPerModelPerMinute-FreeTier). 그것만 피할 정도로 느슨하게 띄운다.
const RPM_LIMIT = 30
const CALL_SPACING_MS = Math.ceil(60_000 / RPM_LIMIT)

// 한 항목에 허용하는 최대 시도 횟수. 이 상한이 없으면 구조적으로 처리 불가능한 항목
// (본문이 길어 응답이 잘리는 기사 등)이 매 실행마다 영원히 AI 호출을 태운다.
// 실측으로 하루 12~18회(전체 예산의 10~15%)가 여기서 증발하고 있었다.
const MAX_ATTEMPTS = 2

// 국가명은 통제 어휘 테이블이 없는 자유 텍스트라 프롬프트만으로는 표기가 샌다
// (실측: "United States" 45건 옆에 "USA" 9건이 따로 쌓여 있었다).
// 집계·표시가 갈리지 않게 코드에서 한 번 더 정규화한다.
const COUNTRY_ALIASES: Record<string, string> = {
  'usa': 'United States',
  'us': 'United States',
  'u.s.': 'United States',
  'u.s.a.': 'United States',
  'united states of america': 'United States',
  'america': 'United States',
  'korea': 'South Korea',
  'republic of korea': 'South Korea',
  'uk': 'United Kingdom',
  'u.k.': 'United Kingdom',
  'great britain': 'United Kingdom',
  'england': 'United Kingdom',
  'uae': 'United Arab Emirates',
  'prc': 'China',
  "people's republic of china": 'China',
  'deutschland': 'Germany',
}

function normalizeCountry(v: string | null): string | null {
  if (!v) return null
  const hit = COUNTRY_ALIASES[v.trim().toLowerCase()]
  return hit ?? v.trim()
}

// 이 소스들의 항목 링크는 기사 URL 이지 회사 웹사이트가 아니다 (rss=뉴스, atom=Product Hunt 페이지).
const ARTICLE_LINK_KINDS = new Set(['rss', 'atom'])

// 원문이 이보다 짧으면 AI 를 태워도 "정보 부족"으로 반려된다. 호출 전에 잘라 비용을 아낀다.
// (Product Hunt Atom 피드가 대표적 — content 가 태그라인 한 줄뿐인 경우가 많다.)
const MIN_TEXT_CHARS = 200

type Candidate = {
  sourceItemId: string
  title: string
  url: string
  text: string
  roundup?: boolean   // 여러 회사 투자 소식 모음 기사 → 회사별로 나눠 판정한다
  part?: boolean      // 모음 기사에서 나온 한 회사 분량 (원문이 짧아도 판정한다)
}

// ── 모음 기사 (2026-12-07)
// Crunchbase News 의 "이번 주 큰 투자 라운드" 류 기사는 회사 5~10곳이 들어 있는데, 통째로 넣으면
// "여러 회사를 모은 기사"로 반려되거나 출력이 길어져 JSON 파싱이 실패했다(30일간 채택 4/41).
// 제목·URL 로 알아보고, AI 로 회사별 문단을 나눈 뒤 각각을 따로 판정한다.
const ROUNDUP_RE = /biggest[- ](startup[- ])?(funding[- ])?rounds|week'?s \d+ biggest|interesting[- ]startup[- ]deals|funding[- ]round-?up/i
const MAX_ROUNDUP_PARTS = 12
const SPLIT_PROMPT = `아래 기사는 여러 스타트업의 투자 소식을 모은 기사입니다.
투자를 받은 **개별 회사마다** 그 회사에 대한 기사 문장을 원문(영어) 그대로 모아 주세요.
금액·라운드·투자사·사업 설명이 들어 있는 문장을 빠짐없이 넣으세요.
투자사(VC) 자체, 펀드 결성, 시장 통계·총액 문단은 빼세요. 최대 ${MAX_ROUNDUP_PARTS}곳.
반드시 아래 JSON만 출력하세요:
{"companies": [{"name": "회사명", "text": "그 회사 관련 원문 문장들"}]}`

// ────────────────────────────────────────────────────────────
// 유틸
// ────────────────────────────────────────────────────────────
function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function decodeEntities(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
}

function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()
}

function pick(xml: string, tag: string): string {
  const m = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i'))
  return m ? decodeEntities(m[1]).trim() : ''
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9가-힣\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 60)
  return base || 'item'
}

// source_item_id 로 짧은 접미사를 만들어 슬러그 충돌을 막는다 (동명 회사 존재).
function shortHash(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0
  return h.toString(36).slice(0, 6)
}

function extractJson(text: string): Record<string, unknown> | null {
  if (!text) return null
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/)
  if (fenced) {
    try { return JSON.parse(fenced[1]) } catch { /* fall through */ }
  }
  const a = text.indexOf('{'), b = text.lastIndexOf('}')
  if (a !== -1 && b > a) {
    try { return JSON.parse(text.slice(a, b + 1)) } catch { /* fall through */ }
  }
  return null
}

// ────────────────────────────────────────────────────────────
// 소스 파서 — 각 소스를 공통 Candidate 형태로 정규화
// ────────────────────────────────────────────────────────────
async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'BizAtlas/0.1 (+https://github.com/JWPAPAROY/bizatlas)' },
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return await res.text()
}

// Y Combinator 공개 API — 구조화 필드가 가장 풍부해 품질이 좋다.
// 응답은 최신순으로 25곳씩 나뉜 페이지다(?page=N, totalPages 제공). 1페이지만 읽으면 그 25곳이 다
// 처리된 뒤로는 새 항목이 영원히 0건이다(2026-11-25~12-02 실제로 그랬다). 그래서 두 갈래로 읽는다:
//   머리: 1페이지부터 "전부 본 페이지"를 만날 때까지 — 새 배치가 한꺼번에 들어와도 놓치지 않는다.
//   꼬리: sources.cursor 페이지부터 과거 배치로 — 다 본 페이지는 건너뛰고 cursor 를 올린다.
// 실제 AI 처리량은 중복 제거 뒤 MAX_AI_CALLS·라운드로빈으로 제한되므로 후보가 늘어도 비용은 같다.
const YC_MAX_PAGES = 12   // 실행당 페이지 fetch 상한(머리+꼬리)
const YC_TAIL_DAILY = 10  // 과거 배치 메우기: 최근 24시간 YC 채택이 이만큼이면 꼬리는 쉰다(유지보수 처리량 ~20건/일에 맞춤)

function ycCandidate(c: Record<string, any>): Candidate {
  return {
    sourceItemId: `yc:${c.id}`,
    title: String(c.name ?? '').trim(),
    url: String(c.website || c.smallLogoUrl || '').trim(),
    text: [
      c.oneLiner && `한 줄 소개: ${c.oneLiner}`,
      c.longDescription && `상세: ${c.longDescription}`,
      c.industry && `산업: ${c.industry}`,
      c.subindustry && `세부산업: ${c.subindustry}`,
      c.batch && `YC 배치: ${c.batch}`,
      c.status && `현재 상태: ${c.status}`,
      c.teamSize && `팀 규모: ${c.teamSize}`,
      c.allLocations && `위치: ${c.allLocations}`,
      c.website && `웹사이트: ${c.website}`,
    ].filter(Boolean).join('\n'),
  }
}

// deno-lint-ignore no-explicit-any
async function parseYc(src: Record<string, unknown>, limit: number, supabase: any): Promise<Candidate[]> {
  const base = String(src.url)
  let fetchedPages = 0
  const getPage = async (p: number) => {
    fetchedPages++
    const u = new URL(base)
    u.searchParams.set('page', String(p))
    const data = JSON.parse(await fetchText(u.toString()))
    return {
      companies: (Array.isArray(data?.companies) ? data.companies : []) as Record<string, any>[],
      totalPages: Number(data?.totalPages) || 1,
    }
  }
  // 판정이 끝난 항목(accepted/rejected). retry 는 다시 처리해야 하므로 "안 본 것"으로 친다.
  const unseenOf = async (companies: Record<string, any>[]) => {
    const ids = companies.map((c) => `yc:${c.id}`)
    if (!ids.length) return []
    const { data } = await supabase.from('seen_items')
      .select('source_item_id').in('source_item_id', ids).neq('verdict', 'retry')
    const done = new Set((data ?? []).map((r: { source_item_id: string }) => r.source_item_id))
    return companies.filter((c) => !done.has(`yc:${c.id}`))
  }

  const out: Record<string, any>[] = []
  // 머리
  const first = await getPage(1)
  const totalPages = first.totalPages
  let page = first
  for (let p = 1; ; ) {
    const fresh = await unseenOf(page.companies)
    out.push(...fresh)
    if (fresh.length === 0 || p >= totalPages || fetchedPages >= YC_MAX_PAGES / 2) break
    page = await getPage(++p)
  }
  // 꼬리(과거 배치 메우기)는 하루 채택 상한 안에서만 — 2026-12-02 페이지 순회를 고친 뒤 YC 가 하루 57~184건씩
  // 들어와 유지보수(하루 ~20건 처리)가 밀렸다(12/6 적체 504건). 머리(새 배치)는 상한 없이 받는다.
  const since = new Date(Date.now() - 24 * 3600_000).toISOString()
  const { count: todayAccepted } = await supabase.from('seen_items')
    .select('source_item_id', { count: 'exact', head: true })
    .eq('source_id', src.id).eq('verdict', 'accepted').gte('seen_at', since)
  // 후보 상한 = 머리 + 오늘 남은 꼬리 몫 (후보가 전부 채택된다는 가정 — 반려가 섞이면 실제 채택은 더 적다)
  const tailCap = out.length + Math.max(0, YC_TAIL_DAILY - (todayAccepted ?? 0) - out.length)
  let cursor = Math.max(2, Number(src.cursor) || 2)
  while (out.length < tailCap && cursor <= totalPages && fetchedPages < YC_MAX_PAGES && out.length < limit * 2) {
    const fresh = await unseenOf((await getPage(cursor)).companies)
    if (fresh.length === 0) { cursor++; continue }   // 다 본 페이지만 넘긴다 — 남은 게 있으면 다음 실행에 다시 읽는다
    out.push(...fresh.slice(0, tailCap - out.length))
    if (out.length >= limit * 2 || out.length >= tailCap) break
    cursor++
  }
  if (cursor !== Number(src.cursor)) {
    await supabase.from('sources').update({ cursor }).eq('id', src.id)
  }

  const uniq = new Map(out.map((c) => [c.id, c]))
  return [...uniq.values()].map(ycCandidate).filter((c) => c.title)
}

// Atom (Product Hunt)
function parseAtom(xml: string, limit: number): Candidate[] {
  const entries = xml.match(/<entry[\s\S]*?<\/entry>/g) ?? []
  return entries.slice(0, limit).map((e) => {
    const id = pick(e, 'id')
    const linkMatch = e.match(/<link[^>]*href="([^"]+)"/i)
    const content = stripTags(pick(e, 'content') || pick(e, 'summary'))
    return {
      sourceItemId: `ph:${id || linkMatch?.[1] || Math.random()}`,
      title: stripTags(pick(e, 'title')),
      url: linkMatch?.[1] ?? '',
      text: content,
    }
  }).filter((c) => c.title)
}

// 기사 페이지에서 본문만 뽑는다 (script/style 제거 후 <p> 텍스트).
function extractArticle(html: string): string {
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
  const paras = cleaned.match(/<p[^>]*>[\s\S]*?<\/p>/gi) ?? []
  return paras
    .map((p) => stripTags(p))
    .filter((t) => t.length > 40)
    .join('\n')
}

// RSS 2.0 (TechCrunch 등 뉴스)
async function parseRss(xml: string, limit: number): Promise<Candidate[]> {
  const items = xml.match(/<item[\s\S]*?<\/item>/g) ?? []
  const base = items.slice(0, limit).map((e) => {
    const link = pick(e, 'link')
    const guid = pick(e, 'guid') || link
    const body = stripTags(pick(e, 'content:encoded') || pick(e, 'description'))
    return {
      sourceItemId: `rss:${guid}`,
      title: stripTags(pick(e, 'title')),
      url: link,
      text: body,
    }
  }).filter((c) => c.title)

  // 뉴스 RSS 의 description 은 1~2문장 요약뿐이라 그대로 쓰면 "정보 부족"으로 반려된다.
  // 기사 본문을 받아오면 투자유치 금액·라운드 같은 핵심 수치가 실제로 들어온다.
  // AI 호출이 아니라 단순 HTTP 라 비용은 거의 없다.
  await Promise.all(base.map(async (c) => {
    if (!c.url || c.text.length > 1200) return
    try {
      const article = extractArticle(await fetchText(c.url))
      if (article.length > c.text.length) c.text = article
    } catch { /* 본문 실패 시 요약으로 진행 */ }
  }))

  // 기사 전문이 아주 길면 토큰 낭비 → 앞부분만. 금액·라운드는 보통 첫 문단들에 나온다.
  // 모음 기사는 회사가 뒤쪽까지 이어지므로 길게 둔다(나누기 호출 1회에만 쓰인다).
  for (const c of base) {
    c.roundup = ROUNDUP_RE.test(`${c.title} ${c.url}`)
    c.text = c.text.slice(0, c.roundup ? 16000 : 4000)
  }
  return base
}

// Show HN 글은 대부분 제목+링크뿐이다(본문 0자). 그대로면 MIN_TEXT_CHARS 에 걸려 AI 가 보지도 않고
// 버려졌다(30일간 144건 중 66건). 링크된 제품 홈페이지의 제목·설명·첫 문단을 붙인다.
// GitHub·GitLab 저장소는 대부분 취미 프로젝트라 건너뛴다(AI 비용 절약). 판정 직전에만 부르므로
// 이미 본 항목엔 요청하지 않는다.
async function enrichFromHomepage(cand: Candidate): Promise<void> {
  let host = ''
  try { host = new URL(cand.url).hostname } catch { return }
  if (/(^|\.)(github\.com|gitlab\.com|ycombinator\.com)$/i.test(host)) return
  try {
    const res = await fetch(cand.url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; BizAtlas/0.1; +https://github.com/JWPAPAROY/bizatlas)' },
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok || !/html/i.test(res.headers.get('content-type') ?? '')) { await res.body?.cancel(); return }
    const html = (await res.text()).slice(0, 400_000)
    const metas: Record<string, string> = {}
    for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
      const key = tag.match(/\b(?:name|property)\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase()
      const val = tag.match(/\bcontent\s*=\s*["']([^"']*)["']/i)?.[1]
      if (key && val && !metas[key]) metas[key] = decodeEntities(val).trim()
    }
    const title = stripTags(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '')
    const desc = metas['description'] || metas['og:description'] || ''
    const body = extractArticle(html).slice(0, 1500)
    const extra = [
      title && `홈페이지 제목: ${title}`,
      desc && `홈페이지 설명: ${desc}`,
      body && `홈페이지 본문: ${body}`,
    ].filter(Boolean).join('\n')
    if (extra) cand.text = `${cand.text}\n${extra}`
  } catch { /* 홈페이지 실패 시 원래 글로 진행 */ }
}

// 모음 기사 → 회사별 후보. 실패(파싱 불가)면 null.
async function splitRoundup(apiKey: string, cand: Candidate): Promise<Candidate[] | null> {
  const parsed = await structureOne(apiKey, SPLIT_PROMPT, cand)
  const list = Array.isArray(parsed?.companies) ? parsed!.companies as Record<string, unknown>[] : null
  if (!list) return null
  const seen = new Set<string>()
  const out: Candidate[] = []
  for (const c of list.slice(0, MAX_ROUNDUP_PARTS)) {
    const name = String(c?.name ?? '').trim()
    const text = String(c?.text ?? '').trim()
    const key = slugify(name)
    if (!name || !key || !text || seen.has(key)) continue
    seen.add(key)
    out.push({
      sourceItemId: `${cand.sourceItemId}#${key}`,
      title: name,
      url: cand.url,
      text: `(투자 소식 모음 기사 "${cand.title}" 중 ${name} 부분)\n${text}`,
      part: true,
    })
  }
  return out
}

// Hacker News (Algolia) — Show HN
async function parseHn(url: string, limit: number): Promise<Candidate[]> {
  const data = JSON.parse(await fetchText(url))
  const hits = Array.isArray(data?.hits) ? data.hits : []
  return hits
    // 반응 없는 글은 검증되지 않은 노이즈에 가깝다. 여기 임계값은 안전망이고,
    // 실제 하한은 소스 URL 의 numericFilters 로 준다.
    //
    // ⚠️ 소스 URL 에 /search 를 쓰지 말 것 (2026-08-12 수정).
    // /search 는 점수순 랭킹이라 시간 개념이 없어서 **역대 인기 Show HN 30건**이 매번 고정으로
    // 돌아온다. 2026-08-04 에 그 30건을 전부 판정한 뒤로 8일간 신규가 0건이었는데,
    // fetch 는 매번 성공하니 last_status 는 계속 ok 였다 — 조용히 죽은 소스가 된다.
    // "최신순은 점수가 0" 과 "점수순은 시간이 없다" 를 둘 다 피하려면
    // search_by_date + numericFilters=points>30 처럼 **최신순에 점수 하한**을 거는 조합을 쓴다.
    .filter((h: Record<string, unknown>) => (Number(h.points) || 0) >= 3)
    .slice(0, limit)
    .map((h: Record<string, unknown>) => ({
      sourceItemId: `hn:${h.objectID}`,
      title: String(h.title ?? '').replace(/^Show HN:\s*/i, '').trim(),
      url: String(h.url ?? `https://news.ycombinator.com/item?id=${h.objectID}`),
      text: [
        h.title && `제목: ${h.title}`,
        h.story_text && `본문: ${stripTags(String(h.story_text)).slice(0, 2000)}`,
        `HN 점수: ${h.points}`,
      ].filter(Boolean).join('\n'),
    }))
    .filter((c: Candidate) => c.title)
}

// deno-lint-ignore no-explicit-any
async function loadCandidates(src: Record<string, unknown>, supabase: any): Promise<Candidate[]> {
  const url = String(src.url)
  const limit = Number(src.max_items) || 10
  switch (src.kind) {
    case 'yc_api':     return await parseYc(src, limit, supabase)
    case 'hn_algolia': return await parseHn(url, limit)
    case 'atom':       return parseAtom(await fetchText(url), limit)
    case 'rss':        return await parseRss(await fetchText(url), limit)
    default:           throw new Error(`unknown source kind: ${src.kind}`)
  }
}

// ────────────────────────────────────────────────────────────
// AI 구조화
// ────────────────────────────────────────────────────────────
type Vocab = Record<string, { value: string; label_ko: string }[]>

function buildPrompt(vocab: Vocab): string {
  const list = (kind: string) =>
    (vocab[kind] ?? []).map((t) => `${t.value}(${t.label_ko})`).join(', ')

  return `당신은 비즈니스 모델 애널리스트입니다. 주어진 원문(회사/제품 소개 또는 기사)을 읽고 구조화된 데이터로 변환하세요.

## 판별 기준 (가장 중요)
원문이 "실재하는 회사 또는 제품의 비즈니스 모델"을 파악할 수 있는 내용이 아니면 is_business=false 로 반려하세요.
반려 대상 예시: 일반 뉴스·논평·인사 이동·시장 전망 기사, 오픈소스 취미 프로젝트, 수익 구조를 전혀 알 수 없는 단순 툴 소개.
**벤처캐피털의 펀드 결성 기사도 반려하세요** ("Index Ventures raises $2B across three funds" 류).
VC 는 우리가 수집하는 비즈니스 모델이 아닙니다. 단, VC 가 특정 스타트업에 투자한 기사라면
그 **투자받은 스타트업**을 대상으로 작성하세요.
**펀드·ETF·투자상품 자체도 반려하세요** ("Robinhood Venture Fund II" 류). 상장돼 있어도 회사가 아닙니다.

**이미 알려진 회사의 신제품·신기능 출시 기사는 반려하세요.**
우리가 모으는 단위는 **회사(비즈니스 모델)**이지 제품이 아닙니다. 애플의 새 아이패드,
스포티파이의 새 AI 기능, 아마존의 새 킨들 같은 기사는 그 회사의 수익 구조를 바꾸지 않으므로
반려 대상입니다. reject_reason 에 "기존 회사의 제품 출시 기사"라고 쓰세요.
예외: **그 제품이 곧 그 회사의 사업 전부인 신생 회사**라면 회사 단위로 작성하세요.

확실하지 않으면 반려하세요. 데이터 품질이 수집량보다 중요합니다.

## 작성 규칙
- name, hq_country 를 제외한 모든 서술형 필드는 **한국어**로 작성합니다.
- **name 은 항상 운영 주체인 회사명입니다.** 제품명·서비스명·기능명을 쓰지 마세요.
  같은 회사가 제품별로 여러 번 등록되면 비교 축이 무의미해집니다.
- 원문에 없는 사실을 지어내지 마세요. 모르는 필드는 null 또는 빈 배열로 두세요.
- traction(매출·사용자수·투자유치·기업가치)은 **원문에 명시된 수치만** 넣습니다. 추정 금지.
  단 명시돼 있으면 반드시 빠뜨리지 말고 채우세요. 기사에 자주 나오는 형태:
  "raised $20 million Series A" → funding: "$20M 시리즈 A",
  "valued at $1.5 billion" → valuation: "$1.5B",
  "300,000 customers" → users: "고객 30만".
  라운드 단계(시드/시리즈 A 등)와 투자사 이름이 있으면 funding 문자열에 함께 적으세요.
  **funding 에는 반드시 금액이 들어가야 합니다.** 금액 없이 "YC S26 배치", "액셀러레이터 참여"
  같은 값은 넣지 말고 null 로 두세요. 액셀러레이터 소속은 funding 이 아닙니다.
- 아래 열거된 값 외의 값을 쓰지 마세요. 목록에 없으면 가장 가까운 값을 고르고, 없으면 생략합니다.

## 허용 값
category: ${list('category')}
customer_type: ${list('customer_type')}
revenue_model: ${list('revenue_model')}
moat: ${list('moat')}
region: ${list('region')}

**region 은 본사가 있는 지역입니다.** 서비스가 인터넷으로 어디서나 접속된다는 이유로 global 을
쓰지 마세요 — 그러면 거의 모든 항목이 global 이 되어 이 축이 쓸모없어집니다.
global 은 **여러 대륙에 실제 법인·거점을 두고 운영하는 다국적 기업**에만 씁니다.
본사 국가를 알면 그 지역 값을 쓰고, 모르면 null 로 두세요.

**hq_country 는 영문 정식 국가명 전체를 씁니다** — "United States"(O), "USA"·"US"(X),
"South Korea"(O), "Korea"(X), "United Kingdom"(O), "UK"(X). 약어를 쓰면 같은 나라가
두 값으로 갈려 집계가 깨집니다.

## 해자 판정 규칙 (엄격히)
해자는 "이미 확보한 방어막"만 인정합니다. 앞으로 생길 것 같다는 추정은 해자가 아닙니다.
- moats 는 **최대 2개**. 근거가 약하면 1개, 없으면 빈 배열 또는 ["none"] 으로 두세요.
- ip: 특허 보유·독점 라이선스가 **원문에 명시된 경우에만**. "AI 기술을 쓴다", "자체 모델을
  개발했다" 정도는 ip 가 아닙니다. 대부분의 초기 스타트업은 ip 해자가 없습니다.
- data: 서비스 운영으로 데이터가 쌓여 제품이 나아지는 구조가 **설명된 경우에만**.
- switching_costs: 고객 워크플로·데이터가 잠기는 구조가 구체적으로 드러난 경우에만.
- network_effects: 사용자가 늘수록 다른 사용자의 효용이 커지는 구조일 때만.
초기 단계 회사라 방어막이 실행력뿐이면 주저 말고 ["none"] 을 쓰세요. 그게 정확한 답입니다.

## 척도 (1~5 정수) — 반드시 분포를 만드세요
모든 항목에 비슷한 점수를 주면 이 데이터는 쓸모가 없어집니다. 아래 기준을 문자 그대로 적용하고,
애매하면 중간(3)이 아니라 근거가 가리키는 쪽으로 확실히 기울이세요.

- capital_intensity: 이 모델을 **처음 시작하는 데** 드는 자본. 그 회사의 현재 자산 규모가 아니라,
  같은 사업을 지금 새로 시작한다면 얼마가 필요한가로 판단하세요.
  **설비·재고 같은 물건값만 세지 마세요.** 인허가에 걸린 **최소 자본금 요건·보증금·지급준비금**,
  콘텐츠·라이선스 선투자도 똑같이 초기 자본입니다.
  규제 산업(은행·증권·보험·대부·의료·통신)은 결과물이 앱 하나여도 인가 자본금 때문에 4~5 입니다 —
  화면만 보고 1~2 를 주지 마세요.
  1=노트북 한 대 (SaaS·앱)
  2=소규모 클라우드 비용
  3=상당한 GPU·초기 재고·콘텐츠 선투자
  4=하드웨어 양산·물류 거점, 또는 인허가 자본금이 필요한 사업 (결제·대부·보험 대리)
  5=공장·중장비, 또는 대규모 인가 자본금 (은행·증권·보험 본체, 반도체, 통신)
- replicability: 자금과 인력을 갖춘 팀이 **동등한 기능의 제품·서비스를 만드는 데** 걸리는 시간.
  **브랜드·기존 사용자 기반·규모의 경제는 여기서 세지 마세요.** 그건 해자(moats) 축이 따로 다룹니다.
  "이 회사를 이기기 어렵다"가 아니라 "이 물건을 만들기 어렵다"만 보세요.
  회사가 내세우는 기술 난이도도 그대로 믿지 마세요. 물어야 할 것은 "지금 이 시장에 비슷한 제품이
  몇 개나 있는가, 오픈소스나 기성 API 로 얼마나 대체되는가" 입니다.
  1=규제 인허가·독점 데이터·수년치 R&D 를 **이미 확보해야만** 가능 (은행 라이선스, 반도체 파운드리, 신약)
  2=수년 필요 — 양산 라인·물류 거점·대규모 실사용 데이터를 실제로 쌓아야 함 (완성차, 배터리 소재)
  3=자금이 있으면 1년 내 — 기술은 이미 알려져 있고 실행·계약·콘텐츠 확보가 관건
    (스트리밍 서비스, 이커머스 플랫폼, 가구 소매)
  4=수개월 — 기성 모델·API 조합에 도메인 지식을 얹은 수준 (대부분의 B2B SaaS)
  5=주말이면 복제 가능 — LLM API 래퍼, 표준 CRUD, 오픈소스 조립
  소개 문구만 있고 실사용 규모가 확인되지 않은 신생 서비스가 실제로 어려운 기술을 가진 경우는
  드뭅니다 — 대부분 4~5 입니다. **반대로 업력이 길거나 회사가 크다는 이유로 1~2 를 주지 마세요.**
  오래된 대기업도 제품 자체는 1년 안에 복제되는 경우가 많습니다.
- korea_fit: 한국 시장에 **그대로 이식**했을 때의 적합성.
  1=한국 규제상 불가능하거나 시장이 없음, 2=대기업·기존 사업자가 이미 장악해 진입 무의미,
  3=가능하지만 현지화 부담이 큼, 4=약간의 현지화로 통함,
  5=**한국에서 같은 수요가 이미 실증됐고(비슷한 서비스가 실제로 돈을 벌고 있음) 아직 지배적
    사업자가 없는 경우에만.** "잘 통할 것 같다"는 기대는 5가 아니라 4 입니다.
  판단 시 반드시 고려: 한국의 규제(의료·금융·개인정보), 시장 규모, 이미 있는 국내 대체재,
  영어권 전용 워크플로 의존 여부. **미국 기업 문화·SaaS 구매 관행에 강하게 묶인 B2B 도구는
  한국 적용성이 낮습니다(2~3).** 무조건 4를 주지 마세요.
- ai_confidence: 원문 정보가 빈약하면 0.3~0.5, 충분하면 0.7~0.9 (0.0~1.0)

## 출력
반드시 아래 JSON만 출력하세요. 다른 텍스트·설명·마크다운 금지.
{
  "is_business": true,
  "reject_reason": null,
  "name": "제품명이 아니라 **그 제품을 만드는 회사명** (원문 표기 그대로. 예: 'ChatGPT 스피커' 가 아니라 'OpenAI')",
  "one_liner": "한 줄 요약 (한국어, 40자 내외)",
  "description": "무엇을 누구에게 어떻게 파는지 3~5문장 (한국어)",
  "website": "https://... 또는 null",
  "hq_country": "본사 국가 영문명 또는 null",
  "region": "허용값 중 하나 또는 null",
  "founded_year": 2021,
  "category": "허용값 중 하나",
  "customer_type": "허용값 중 하나",
  "revenue_models": ["허용값 배열 (1~3개)"],
  "moats": ["허용값 배열 (0~3개)"],
  "pricing_note": "실제 과금 방식 한 줄 (한국어) 또는 null",
  "capital_intensity": 2,
  "replicability": 3,
  "korea_fit": 4,
  "korea_note": "한국 적용성 점수의 근거 한 줄 (한국어)",
  "why_it_works": "이 모델이 작동하는 핵심 이유 2~3문장 (한국어). 표면 설명이 아니라 구조적 이유를 쓸 것.",
  "risks": ["구조적 리스크 1~3개 (한국어)"],
  "tags": ["검색용 키워드 3~6개 (한국어 또는 영문)"],
  "traction": { "revenue": null, "users": null, "funding": null, "valuation": null },
  "ai_confidence": 0.7
}`
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// 워커들이 공유하는 호출 슬롯. 각 워커는 자기 차례가 될 때까지 기다렸다 요청한다.
let nextSlotAt = 0
// 현재 사용 중인 모델. 429(일일 소진) 시 뒤 모델로 넘어가며, 모든 워커가 공유한다.
let modelIndex = 0
async function acquireSlot() {
  const now = Date.now()
  const slot = Math.max(now, nextSlotAt)
  nextSlotAt = slot + CALL_SPACING_MS
  if (slot > now) await sleep(slot - now)
}

// 429 의 retryDelay("38.8s" 같은 문자열)를 밀리초로. 없으면 기본값.
function retryDelayMs(body: string): number {
  const m = body.match(/"retryDelay"\s*:\s*"([\d.]+)s"/)
  return m ? Math.ceil(Number(m[1]) * 1000) : CALL_SPACING_MS * 2
}

// 출력 한도는 넉넉히. 폴백 체인의 사고형 모델(gemini-3-flash-preview·3.5-flash)은 **사고 토큰도
// maxOutputTokens 에서 깎는다** — 짧은 채점 질문에도 400~800 토큰을 생각에 쓰고, 한도가 1024 면
// 본문이 비어(finishReason=MAX_TOKENS) JSON 파싱 실패가 난다. 실측 2026-10-07: 1순위 모델이 503 을
// 내면서 2순위 사고형 모델로 넘어갔고, maintain 이 9/18 부터 한 건도 못 채웠다.
// thinkingConfig 는 모델마다 지원이 달라(flash-lite-latest 는 thinkingBudget 에 400) 쓰지 않는다.
const MAX_OUTPUT_TOKENS = 8192
// 호출 하나가 함수 전체(150초)를 잡아먹지 않게. 넘기면 그 모델을 건너뛴다.
const CALL_TIMEOUT_MS = 40_000

async function structureOne(
  apiKey: string,
  systemPrompt: string,
  cand: Candidate,
): Promise<Record<string, unknown> | null> {
  const userContent = [
    `제목: ${cand.title}`,
    cand.url && `URL: ${cand.url}`,
    '',
    cand.text,
  ].filter(Boolean).join('\n')

  const body = JSON.stringify({
    system_instruction: { parts: [{ text: systemPrompt }] },
    contents: [{ role: 'user', parts: [{ text: userContent }] }],
    generationConfig: { maxOutputTokens: MAX_OUTPUT_TOKENS, temperature: 0.3, responseMimeType: 'application/json' },
  })

  // 429 = 그 모델의 하루치가 끝났다는 뜻이다(대기해도 안 풀린다). 다음 모델로 넘어간다.
  while (modelIndex < GEMINI_MODELS.length) {
    const model = GEMINI_MODELS[modelIndex]
    await acquireSlot()
    let res: Response
    try {
      res = await fetch(`${GEMINI_URL}/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-goog-api-key': apiKey },
        body,
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      })
    } catch {
      // 타임아웃·네트워크 오류 — 5xx 와 같이 다음 모델로
      if (GEMINI_MODELS.indexOf(model) === modelIndex) modelIndex++
      if (modelIndex >= GEMINI_MODELS.length) {
        throw new Error(`Gemini 쿼터 소진 (모델 ${GEMINI_MODELS.length}개 전부) — 다음 실행으로 이월`)
      }
      continue
    }

    // 429 = 그 모델의 하루치 소진, 5xx = 일시적 과부하(HTTP 503 "high demand").
    // 어느 쪽이든 그 모델을 붙잡고 기다릴 이유가 없으니 다음 모델로 넘어간다.
    // 404 = 그 모델이 퇴역함(2026-08 gemini-2.0-* 가 이렇게 사라졌다). 429·5xx 와 마찬가지로
    // 기다려도 회복되지 않으므로 다음 모델로 넘긴다. 여기서 안 걸러주면 체인이 죽은 모델에
    // 갇혀 남은 항목을 전부 즉시 실패시킨다.
    if (res.status === 429 || res.status === 404 || res.status >= 500) {
      await res.text()
      // 다른 워커가 이미 모델을 넘겼을 수 있으므로 현재 값과 비교해서만 올린다.
      const exhausted = GEMINI_MODELS.indexOf(model)
      if (exhausted === modelIndex) modelIndex++
      if (modelIndex >= GEMINI_MODELS.length) {
        throw new Error(`Gemini 쿼터 소진 (모델 ${GEMINI_MODELS.length}개 전부) — 다음 실행으로 이월`)
      }
      continue
    }
    if (!res.ok) throw new Error(`Gemini HTTP ${res.status} (${model})`)

    const data = await res.json()
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? ''
    const parsed = extractJson(text)
    if (parsed) parsed.__model = model
    return parsed
  }
  throw new Error('Gemini 일일 쿼터 소진')
}

// AI 가 어휘를 벗어난 값을 뱉으면 필터에서 걸러야 필터 UI 가 깨지지 않는다.
function sanitize(
  parsed: Record<string, unknown>,
  vocab: Vocab,
  cand: Candidate,
  src: Record<string, unknown>,
  tagAliases: Map<string, string>,
) {
  const allowed = (kind: string) => new Set((vocab[kind] ?? []).map((t) => t.value))
  const one = (kind: string, v: unknown) => {
    const s = typeof v === 'string' ? v.trim().toLowerCase() : ''
    return allowed(kind).has(s) ? s : null
  }
  const many = (kind: string, v: unknown, cap: number) => {
    if (!Array.isArray(v)) return []
    const set = allowed(kind)
    return [...new Set(v.map((x) => String(x).trim().toLowerCase()).filter((x) => set.has(x)))].slice(0, cap)
  }
  const scale = (v: unknown) => {
    const n = Math.round(Number(v))
    return Number.isFinite(n) && n >= 1 && n <= 5 ? n : null
  }
  const str = (v: unknown, cap = 2000) => {
    const s = typeof v === 'string' ? v.trim() : ''
    return s ? s.slice(0, cap) : null
  }
  const strArr = (v: unknown, cap: number) =>
    Array.isArray(v)
      ? v.map((x) => String(x).trim()).filter(Boolean).slice(0, cap)
      : []

  const name = str(parsed.name, 120) ?? cand.title
  const oneLiner = str(parsed.one_liner, 200)
  if (!name || !oneLiner) return null // NOT NULL 제약 — 없으면 저장 불가

  const year = Number(parsed.founded_year)
  const traction = typeof parsed.traction === 'object' && parsed.traction
    ? parsed.traction as Record<string, unknown> : {}
  const funding = parseFunding(traction.funding)

  return {
    slug: `${slugify(name)}-${shortHash(cand.sourceItemId)}`,
    name,
    one_liner: oneLiner,
    description: str(parsed.description),
    // 뉴스 피드에서는 cand.url 이 회사 홈페이지가 아니라 **기사 URL** 이다.
    // 이걸 fallback 으로 쓰면 회사 웹사이트 칸에 techcrunch.com 이 들어가서,
    // 화면에도 틀린 링크가 뜨고 위키데이터 대조 같은 후속 검증도 전부 헛돈다.
    // YC·HN 은 cand.url 이 실제 제품 링크라 fallback 이 유효하다.
    website: str(parsed.website, 500) ?? (ARTICLE_LINK_KINDS.has(String(src.kind)) ? null : (cand.url || null)),
    hq_country: normalizeCountry(str(parsed.hq_country, 80)),
    region: one('region', parsed.region),
    founded_year: Number.isFinite(year) && year >= 1800 && year <= 2100 ? year : null,
    category: one('category', parsed.category) ?? 'other',
    customer_type: one('customer_type', parsed.customer_type),
    revenue_models: many('revenue_model', parsed.revenue_models, 3),
    // 해자는 2개로 제한. 남발하면 필터 축으로서 변별력이 사라진다.
    moats: many('moat', parsed.moats, 2),
    pricing_note: str(parsed.pricing_note, 300),
    capital_intensity: scale(parsed.capital_intensity),
    replicability: scale(parsed.replicability),
    korea_fit: scale(parsed.korea_fit),
    korea_note: str(parsed.korea_note, 300),
    why_it_works: str(parsed.why_it_works),
    risks: strArr(parsed.risks, 3),
    // 표기 변종("AI 에이전트"/"AI에이전트")을 대표 표기로 합친 뒤 자른다. 규칙은 _shared/tags.js.
    tags: normalizeTags(strArr(parsed.tags, 8), tagAliases).slice(0, 6),
    traction,
    // 자유 텍스트 투자 문구 → 금액(USD 환산)·단계. 트렌드 집계용. 규칙은 _shared/funding.js.
    funding_usd_m: funding.usd_m,
    funding_stage: funding.stage,
    source_id: src.id,
    source_name: src.name,
    source_url: cand.url || null,
    source_item_id: cand.sourceItemId,
    ai_model: typeof parsed.__model === 'string' ? parsed.__model : GEMINI_MODELS[0],
    ai_confidence: (() => {
      const n = Number(parsed.ai_confidence)
      return Number.isFinite(n) && n >= 0 && n <= 1 ? Number(n.toFixed(2)) : null
    })(),
    status: 'published',
  }
}

// ────────────────────────────────────────────────────────────
// 핸들러
// ────────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' })

  const secret = Deno.env.get('INGEST_SECRET')
  if (!secret || req.headers.get('x-ingest-secret') !== secret) {
    return json(401, { error: 'Unauthorized' })
  }

  const geminiKey = Deno.env.get('GEMINI_API_KEY')
  if (!geminiKey) return json(500, { error: 'GEMINI_API_KEY not configured' })

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  const startedAt = Date.now()
  const { data: run } = await supabase.from('ingest_runs').insert({}).select('id').single()
  const runId = run?.id

  const { data: vocabRows } = await supabase.from('taxonomy').select('kind, value, label_ko')
  const vocab: Vocab = {}
  for (const r of vocabRows ?? []) (vocab[r.kind] ??= []).push({ value: r.value, label_ko: r.label_ko })
  const systemPrompt = buildPrompt(vocab)

  // 태그 별칭 (key → 대표 표기). PostgREST 1회 상한이 1000 이라 페이지로 받는다.
  // 못 받아도 수집은 계속한다 — normalizeTags 가 내장 동의어만으로 동작한다.
  const tagAliases = new Map<string, string>()
  for (let from = 0; from < 20000; from += 1000) {
    const { data: page } = await supabase.from('tag_aliases').select('key, canonical').range(from, from + 999)
    for (const a of page ?? []) tagAliases.set(a.key, a.canonical)
    if (!page || page.length < 1000) break
  }

  const { data: sources } = await supabase
    .from('sources').select('*').eq('enabled', true).order('name')

  let fetched = 0, created = 0, skipped = 0, failed = 0, aiCalls = 0
  const errorSamples: string[] = []   // 실패 원인 진단용 샘플
  const detail: Record<string, { fetched: number; created: number; skipped: number; failed: number; error: string | null; rounds?: number }> = {}
  const logOf = (name: string) =>
    (detail[name] ??= { fetched: 0, created: 0, skipped: 0, failed: 0, error: null })

  // ── 1) 모든 소스에서 후보를 모은다 (fetch 는 서로 독립이라 병렬)
  type Job = { src: Record<string, unknown>; cand: Candidate }
  const perSource: Job[][] = []

  await Promise.all((sources ?? []).map(async (src) => {
    const name = String(src.name)
    const log = logOf(name)
    try {
      const candidates = await loadCandidates(src, supabase)
      log.fetched = candidates.length
      fetched += candidates.length
      perSource.push(candidates.map((cand) => ({ src, cand })))
      await supabase.from('sources')
        .update({ last_run_at: new Date().toISOString(), last_status: 'ok' })
        .eq('id', src.id)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      log.error = msg
      failed++
      await supabase.from('sources')
        .update({ last_run_at: new Date().toISOString(), last_status: `error: ${msg}`.slice(0, 200) })
        .eq('id', src.id)
    }
  }))

  // ── 2) 이미 판정한 항목 제외 (한 번의 쿼리로)
  const allJobs = perSource.flat()
  const { data: seen } = await supabase
    .from('seen_items').select('source_item_id, verdict, attempts')
    .in('source_item_id', allJobs.map((j) => j.cand.sourceItemId))
  // verdict='retry' 는 "아직 판정이 안 끝난 실패" 라 큐에 남겨야 한다.
  // 나머지(accepted/rejected)는 판정이 끝난 것이므로 건너뛴다.
  const seenSet = new Set(
    (seen ?? []).filter((s) => s.verdict !== 'retry').map((s) => s.source_item_id),
  )
  const attemptsOf = new Map((seen ?? []).map((s) => [s.source_item_id, s.attempts ?? 0]))

  // ── 3) 소스별로 라운드로빈 배치.
  //    순차로 돌리면 알파벳 순으로 앞선 소스가 예산을 다 써버려 뒤 소스는 한 건도 처리되지 않는다.
  const queues = perSource.map((jobs) => jobs.filter((j) => {
    if (seenSet.has(j.cand.sourceItemId)) {
      logOf(String(j.src.name)).skipped++; skipped++
      return false
    }
    return true
  }))
  const queue: Job[] = []
  for (let i = 0; queues.some((q) => i < q.length); i++) {
    for (const q of queues) if (i < q.length) queue.push(q[i])
  }

  // ── 4) 워커 풀로 병렬 처리
  let cursor = 0
  // 쿼터가 말라붙은 뒤 남은 큐를 계속 태우면 전부 실패로 기록될 뿐이다 → 즉시 중단.
  let quotaHalted = false
  const budgetLeft = () =>
    !quotaHalted && aiCalls < MAX_AI_CALLS && Date.now() - startedAt < TIME_BUDGET_MS

  async function worker() {
    while (budgetLeft()) {
      const job = queue[cursor++]
      if (!job) return
      const { src, cand } = job
      const log = logOf(String(src.name))

      if (src.kind === 'hn_algolia' && cand.text.length < MIN_TEXT_CHARS) await enrichFromHomepage(cand)

      // 원문이 얇으면 AI 를 태우지 않고 바로 반려 — 태워도 결과가 같고 비용만 든다.
      // 모음 기사에서 나눈 회사 분량은 원래 짧다(2~4문장) — 금액·사업 설명이 들어 있으니 판정한다.
      if (!cand.part && cand.text.length < MIN_TEXT_CHARS) {
        await supabase.from('seen_items').upsert({
          source_item_id: cand.sourceItemId, source_id: src.id, url: cand.url,
          verdict: 'rejected', reason: `원문이 너무 짧음 (${cand.text.length}자) — AI 판정 생략`,
        })
        log.skipped++; skipped++
        continue
      }

      try {
        aiCalls++

        // 모음 기사: 회사별로 나눠 큐의 바로 다음에 끼운다. 이미 판정한 회사 분량은 뺀다.
        // 예산이 모자라 다 못 돌 것 같으면 원 기사를 '본 것'으로 남기지 않는다 → 다음 실행에서 다시 나눠
        // 남은 회사만 이어서 판정한다(판정 끝난 회사는 seen_items 로 걸러진다).
        if (cand.roundup) {
          const parts = await splitRoundup(geminiKey, cand)
          if (!parts) throw new Error('모음 기사 나누기 실패(JSON 파싱)')
          const { data: seenParts } = await supabase.from('seen_items').select('source_item_id')
            .in('source_item_id', parts.length ? parts.map((x) => x.sourceItemId) : ['-']).neq('verdict', 'retry')
          const done = new Set((seenParts ?? []).map((x: { source_item_id: string }) => x.source_item_id))
          const fresh = parts.filter((x) => !done.has(x.sourceItemId))
          queue.splice(cursor, 0, ...fresh.map((x) => ({ src, cand: x })))
          if (aiCalls + fresh.length <= MAX_AI_CALLS) {
            await supabase.from('seen_items').upsert({
              source_item_id: cand.sourceItemId, source_id: src.id, url: cand.url, verdict: 'rejected',
              reason: `모음 기사 — 회사 ${parts.length}곳으로 나눠 따로 판정 (새로 ${fresh.length}곳)`,
            })
          }
          log.skipped++; skipped++
          continue
        }

        const parsed = await structureOne(geminiKey, systemPrompt, cand)

        // 파싱 실패는 모델이 잘못 뱉은 것이지 항목의 문제가 아니라, 다음 실행에 넘긴다.
        // 단 MAX_ATTEMPTS 까지만 — 아래 catch 가 재시도 예산을 관리한다.
        if (!parsed) throw new Error('JSON 파싱 실패')

        if (parsed.is_business !== true) {
          await supabase.from('seen_items').upsert({
            source_item_id: cand.sourceItemId, source_id: src.id, url: cand.url,
            verdict: 'rejected',
            reason: String(parsed.reject_reason ?? 'is_business=false').slice(0, 300),
          })
          log.skipped++; skipped++
          continue
        }

        const row = sanitize(parsed, vocab, cand, src, tagAliases)
        if (!row) {
          await supabase.from('seen_items').upsert({
            source_item_id: cand.sourceItemId, source_id: src.id, url: cand.url,
            verdict: 'rejected', reason: '필수 필드(name/one_liner) 누락',
          })
          log.skipped++; skipped++
          continue
        }

        // 투자 라운드는 회사와 따로 funding_rounds 에 쌓는다 (회사 1 : 라운드 N).
        // 중복 판정·회사 카드 갱신은 DB 함수 record_funding_round 가 한다(마이그레이션 20261007020000).
        const fundingRaw = typeof row.traction?.funding === 'string' ? row.traction.funding : ''
        const recordRound = async (target: { p_business_id?: string; p_name?: string }) => {
          if (!fundingRaw.trim()) return 'no_funding'
          const { data, error } = await supabase.rpc('record_funding_round', {
            p_raw: fundingRaw, p_stage: row.funding_stage, p_usd_m: row.funding_usd_m,
            p_source_name: row.source_name, p_source_url: row.source_url,
            p_source_item_id: row.source_item_id, p_reported_at: new Date().toISOString(),
            ...target,
          })
          // 라운드 기록 실패가 회사 수집을 실패시키면 안 된다 — 로그만 남긴다
          if (error && errorSamples.length < 5) errorSamples.push(`[${src.name}] 라운드 기록 실패: ${error.message}`)
          return error ? 'error' : String(data)
        }

        const { data: inserted, error: insErr } = await supabase.from('businesses').insert(row).select('id').single()
        if (insErr) {
          // 23505 = canonical_key 중복. 같은 회사가 다른 기사로 또 들어온 정상 상황이다
          // (제품 출시 기사를 회사명으로 정규화하면 특히 자주 일어난다).
          // 에러로 올리면 재시도 예산만 축내므로 여기서 반려로 확정한다.
          // 단 **투자 기사면 라운드는 살린다** — 예전엔 두 번째 라운드가 여기서 통째로 버려졌다.
          if (insErr.code === '23505') {
            const r = await recordRound({ p_name: row.name })
            if (r === 'inserted') log.rounds = (log.rounds ?? 0) + 1
            await supabase.from('seen_items').upsert({
              source_item_id: cand.sourceItemId, source_id: src.id, url: cand.url,
              verdict: 'rejected',
              reason: r === 'inserted' ? `이미 등록된 회사 — 투자 라운드만 추가 (${row.name})` : `이미 등록된 회사 (${row.name})`,
            })
            log.skipped++; skipped++
            continue
          }
          throw new Error(insErr.message)
        }
        await recordRound({ p_business_id: inserted.id })

        await supabase.from('seen_items').upsert({
          source_item_id: cand.sourceItemId, source_id: src.id, url: cand.url, verdict: 'accepted',
        })
        log.created++; created++
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)

        // 쿼터 소진은 항목의 잘못이 아니다 — 재시도 횟수로 세면 안 된다.
        // 이걸 세면 쿼터가 마른 날 큐 뒤쪽 항목들이 애먼 이유로 영구 반려된다.
        if (msg.includes('쿼터 소진')) {
          quotaHalted = true
          log.failed++; failed++
          if (errorSamples.length < 5) errorSamples.push(`[${src.name}] ${msg}`)
          continue
        }

        // 재시도 예산 관리: 상한에 닿으면 반려로 확정해 큐에서 영구히 뺀다.
        // 안 그러면 구조적으로 처리 불가능한 항목이 매 실행 AI 호출을 태운다.
        const tried = (attemptsOf.get(cand.sourceItemId) ?? 0) + 1
        const exhausted = tried >= MAX_ATTEMPTS
        await supabase.from('seen_items').upsert({
          source_item_id: cand.sourceItemId, source_id: src.id, url: cand.url,
          verdict: exhausted ? 'rejected' : 'retry',
          attempts: tried,
          reason: exhausted
            ? `${MAX_ATTEMPTS}회 시도 실패로 반려: ${msg}`.slice(0, 300)
            : `${tried}/${MAX_ATTEMPTS}회 실패 — 다음 실행에서 재시도: ${msg}`.slice(0, 300),
        }, { onConflict: 'source_item_id' })

        log.failed++; failed++
        if (errorSamples.length < 5) {
          errorSamples.push(`[${src.name}] ${msg} (${tried}/${MAX_ATTEMPTS}${exhausted ? ' → 반려 확정' : ''})`)
        }
        console.error(`[${src.name}] ${cand.sourceItemId}:`, msg, `${tried}/${MAX_ATTEMPTS}`)
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, worker))

  const summary = { fetched, created, skipped, failed, ai_calls: aiCalls, elapsed_ms: Date.now() - startedAt }
  const fullDetail = { ...detail, _errors: errorSamples }
  if (runId) {
    await supabase.from('ingest_runs')
      .update({ finished_at: new Date().toISOString(), fetched, created, skipped, failed, detail: fullDetail })
      .eq('id', runId)
  }

  return json(200, { ok: true, ...summary, detail: fullDetail })
})
