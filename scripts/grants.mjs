// 보조금 지도 수집 — 기업마당 지원사업 공고(공공데이터포털 15157820) → grants 테이블. GitHub Actions 가 매일 돌린다.
//
// API 는 "지금 게시 중인 공고" 전체(약 1,300건)를 준다. 매번 전부 받아 upsert 하고, 마감 30일 지난 행은 지운다.
// 원문(공고명·사업개요)은 그대로 저장한다(공공누리 제3유형: 출처표시·변경금지). 금액·지역·종류는 규칙으로 뽑은 보조 열.
//
// 사용법:
//   DATA_GO_KR_KEY=xx SUPABASE_URL=xx SUPABASE_ANON_KEY=xx [OPPORTUNITY_SECRET=xx] node scripts/grants.mjs
//   OPPORTUNITY_SECRET 이 없으면 DB 에 쓰지 않고 집계만 출력한다.

import { htmlToText, extractMoney, kindOf, ratioOf, regionOf, periodOf } from './lib/grant-money.mjs'
import { sectorOf } from './lib/grant-sector.mjs'

const KEY = process.env.DATA_GO_KR_KEY
const URL_ = process.env.SUPABASE_URL
const ANON = process.env.SUPABASE_ANON_KEY
const SECRET = process.env.OPPORTUNITY_SECRET
if (!KEY || !URL_ || !ANON) {
  console.error('DATA_GO_KR_KEY / SUPABASE_URL / SUPABASE_ANON_KEY 가 필요합니다.')
  process.exit(2)
}
const API = 'https://apis.data.go.kr/1421000/bizinfo/pblancBsnsService'
const PAGE = 500
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// type=json 만 주면 XML 이 올 때가 있다(2026-11-15 실측) → dataType=json 도 같이 주고, JSON 이 아니면 다시 받는다.
async function page(n) {
  let last
  for (let i = 0; i < 5; i++) {
    try {
      const res = await fetch(`${API}?serviceKey=${KEY}&pageNo=${n}&numOfRows=${PAGE}&type=json&dataType=json`, { signal: AbortSignal.timeout(90_000) })
      const text = await res.text()
      const d = JSON.parse(text)
      const h = d.response?.header
      if (h?.resultCode !== '00') throw new Error(`API ${h?.resultCode} ${h?.resultMsg}`)
      const b = d.response.body
      const it = b.items?.item ?? []
      return { total: Number(b.totalCount), items: Array.isArray(it) ? it : [it] }
    } catch (e) {
      last = e
      await sleep(3000 * (i + 1))
    }
  }
  throw new Error(`page ${n}: ${last?.message}`)
}

const ts = (s) => (s ? s.replace(' ', 'T') + '+09:00' : null)
function row(x) {
  const text = htmlToText(x.bsnsSumryCn)
  const money = extractMoney(text)
  const kind = kindOf(x.pblancNm, x.pldirSportRealmLclasCodeNm, text, money)
  const p = periodOf(x.reqstBeginEndDe)
  return {
    id: x.pblancId, title: x.pblancNm, url: x.pblancUrl, ministry: x.jrsdInsttNm, agency: x.excInsttNm,
    field: x.pldirSportRealmLclasCodeNm, target: x.trgetNm,
    hashtags: (x.hashtags || '').split(',').map((s) => s.trim()).filter(Boolean),
    summary: x.bsnsSumryCn, apply_method: x.reqstMthPapersCn, apply_url: x.rceptEngnHmpgUrl, contact: x.refrncNm,
    file_url: x.printFlpthNm || x.flpthNm, file_name: x.printFileNm || x.fileNm,
    period: x.reqstBeginEndDe, begin_on: p.begin, end_on: p.end,
    region: regionOf(x.pblancNm, x.jrsdInsttNm), kind,
    amount_won: kind === '금액 확인' ? Math.round(money.won) : null,
    amount_monthly: !!(money && money.monthly), amount_unit: money?.unit ?? null, amount_text: money?.evidence ?? null,
    ratio_pct: !money ? ratioOf(text) : null,
    posted_at: ts(x.creatPnttm), updated_at: ts(x.updtPnttm), views: x.inqireCo ?? null,
  }
}

async function rpc(fn, body) {
  const res = await fetch(`${URL_}/rest/v1/rpc/${fn}`, {
    method: 'POST', headers: { apikey: ANON, Authorization: `Bearer ${ANON}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`${fn} ${res.status}: ${(await res.text()).slice(0, 300)}`)
  return res.json()
}

const first = await page(1)
const all = [...first.items]
for (let n = 2; (n - 1) * PAGE < first.total; n++) all.push(...(await page(n)).items)
const rows = [...new Map(all.map((x) => [x.pblancId, row(x)])).values()]
if (rows.length < first.total * 0.95) throw new Error(`받은 공고 ${rows.length}건 < 전체 ${first.total}건의 95%`)

const by = (k) => Object.entries(rows.reduce((a, r) => ((a[r[k]] = (a[r[k]] || 0) + 1), a), {})).sort((a, b) => b[1] - a[1])
const wons = rows.filter((r) => r.amount_won).map((r) => r.amount_won).sort((a, b) => a - b)
console.log(`공고 ${rows.length}건 (API 전체 ${first.total})`)
console.log('종류', by('kind').map(([k, v]) => `${k} ${v}`).join(' · '))
console.log('지역 상위', by('region').slice(0, 8).map(([k, v]) => `${k} ${v}`).join(' · '))
if (wons.length) console.log(`금액 확인 ${wons.length}건, 중앙값 ${Math.round(wons[wons.length >> 1] / 1e4)}만원, 1억 이상 ${wons.filter((w) => w >= 1e8).length}건`)

if (!SECRET) {
  console.log('OPPORTUNITY_SECRET 없음 → DB 에 쓰지 않음(미리보기)')
  process.exit(0)
}
let n = 0
for (let i = 0; i < rows.length; i += 200) n += await rpc('upsert_grants', { p_secret: SECRET, p_rows: rows.slice(i, i + 200) })
// 달별 업종 기록 — 그 달에 접수 중이던 공고를 남긴다(grants 는 마감 30일 뒤 지워짐). 기업 대상 아닌 공고는 뺀다.
const month = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 7)
const mrows = rows.filter((r) => r.kind !== '기업 대상 아님').map((r) => ({ grant_id: r.id, title: r.title, region: r.region, kind: r.kind, amount_won: r.amount_won, ...sectorOf(r.title) }))
let m = 0
for (let i = 0; i < mrows.length; i += 500) m += await rpc('upsert_grant_month', { p_secret: SECRET, p_month: month, p_rows: mrows.slice(i, i + 500) })
console.log(`${month} 업종 기록 ${m}건 (업종 지정 ${mrows.filter((r) => r.sectors.length).length}, 업종 무관 ${mrows.filter((r) => !r.sectors.length).length})`)
const pruned = await rpc('prune_grants', { p_secret: SECRET })
console.log(`DB 반영 ${n}건, 마감 30일 지난 공고 정리 ${pruned}건`)
