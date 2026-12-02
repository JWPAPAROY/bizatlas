// YC 기준선 — 분야·고객 유형별로 YC 회사가 "같은 해 들어온 YC 회사 평균"보다 몇 배 문을 닫았나.
//
// 왜: 2026-12-02 시험에서 분야별 폐업 배율이 0.5~1.7배로 크게 갈리고 해마다 순서가 유지됐다
// (개별 회사 예측력은 약함: 2012-17 → 2018-21 AUC 0.55~0.57). 그래서 점수가 아니라 기준선으로만 보여준다.
//
// 자료: api.ycombinator.com/v0.1/companies 전 페이지(status = Active / Inactive / Acquired / Public).
// 결과가 나올 시간이 지난 배치만 쓴다(배치 연도 ≤ 올해-3). 배율 = 실제 폐업 수 ÷ (각 회사 배치 연도 폐업률의 합).
// 출력: public/yc-baserate.json — deploy.yml 이 빌드 전에 다시 만든다(실패하면 커밋된 파일을 그대로 쓴다).
import fs from 'node:fs'

// YC 산업(industries 경로) → BizAtlas category. 애매한 것(B2B·Consumer 단독, Analytics, Government 등)은 넣지 않는다.
const CATEGORY = {
  'B2B > Infrastructure': 'ai_infra',
  'B2B > Engineering, Product and Design': 'devtools',
  'B2B > Finance and Accounting': 'fintech',
  'B2B > Human Resources': 'hr', 'B2B > Recruiting and Talent': 'hr', 'Consumer > Job and Career Services': 'hr',
  'B2B > Legal': 'legal',
  'B2B > Marketing': 'marketing', 'B2B > Sales': 'marketing',
  'B2B > Operations': 'productivity', 'B2B > Productivity': 'productivity', 'B2B > Office Management': 'productivity',
  'B2B > Retail': 'commerce', 'Consumer > Apparel and Cosmetics': 'commerce', 'Consumer > Consumer Electronics': 'commerce', 'Consumer > Home and Personal': 'commerce',
  'B2B > Security': 'security',
  'B2B > Supply Chain and Logistics': 'logistics', 'Consumer > Transportation Services': 'logistics', 'Industrials > Automotive': 'logistics',
  'Consumer > Content': 'media', 'Consumer > Virtual and Augmented Reality': 'media',
  'Consumer > Gaming': 'gaming',
  'Consumer > Social': 'social',
  'Consumer > Food and Beverage': 'agriculture', 'Industrials > Agriculture': 'agriculture',
  'Education': 'education',
  'Fintech': 'fintech',
  'Healthcare': 'health',
  'Industrials > Climate': 'climate', 'Industrials > Energy': 'climate',
  'Industrials > Manufacturing and Robotics': 'manufacturing', 'Industrials > Aviation and Space': 'manufacturing',
  'Industrials > Defense': 'manufacturing', 'Industrials > Drones': 'manufacturing',
  'Real Estate and Construction': 'proptech',
}
const categoryOf = (inds) => {
  const path = (inds ?? []).join(' > ')
  return CATEGORY[path] ?? CATEGORY[(inds ?? [])[0]] ?? null
}
// 고객 유형: YC 최상위 산업이 B2B 면 b2b, Consumer 면 b2c. 나머지는 섞여 있어 넣지 않는다.
const customerOf = (inds) => ({ B2B: 'b2b', Consumer: 'b2c' })[(inds ?? [])[0]] ?? null

const all = []
for (let page = 1, total = 1; page <= total; page++) {
  const r = await fetch(`https://api.ycombinator.com/v0.1/companies?page=${page}`, {
    headers: { 'User-Agent': 'BizAtlas/0.1 (+https://github.com/JWPAPAROY/bizatlas)' },
  })
  if (!r.ok) throw new Error(`YC page ${page}: HTTP ${r.status}`)
  const j = await r.json()
  total = j.totalPages
  all.push(...j.companies)
  await new Promise((res) => setTimeout(res, 120))
}

const lastYear = new Date().getUTCFullYear() - 3
const yearOf = (b) => { const m = String(b ?? '').match(/(\d{2})$/); return m ? 2000 + Number(m[1]) : null }
const rows = all.map((c) => ({ y: yearOf(c.batch), dead: c.status === 'Inactive', acq: c.status === 'Acquired', inds: c.industries }))
  .filter((c) => c.y && c.y >= 2010 && c.y <= lastYear)
if (rows.length < 2000) throw new Error(`표본이 너무 적다: ${rows.length}`)

const byYear = new Map()
for (const c of rows) { const g = byYear.get(c.y) ?? { n: 0, d: 0 }; g.n++; g.d += c.dead; byYear.set(c.y, g) }
const yRate = (y) => byYear.get(y).d / byYear.get(y).n

function table(keyOf) {
  const m = new Map()
  for (const c of rows) {
    const k = keyOf(c.inds); if (!k) continue
    const g = m.get(k) ?? { n: 0, dead: 0, acq: 0, exp: 0 }
    g.n++; g.dead += c.dead; g.acq += c.acq; g.exp += yRate(c.y)
    m.set(k, g)
  }
  const out = {}
  for (const [k, g] of m) {
    if (g.n < 40) continue
    const se = Math.sqrt(Math.max(g.dead, 1))
    out[k] = {
      n: g.n,
      dead: +(g.dead / g.n).toFixed(3),
      acquired: +(g.acq / g.n).toFixed(3),
      ratio: +(g.dead / g.exp).toFixed(2),
      lo: +(Math.max(0, g.dead - 1.96 * se) / g.exp).toFixed(2),
      hi: +((g.dead + 1.96 * se) / g.exp).toFixed(2),
    }
  }
  return out
}

const result = {
  built_at: new Date().toISOString().slice(0, 10),
  batches: `${Math.min(...byYear.keys())}~${lastYear}`,
  companies: rows.length,
  dead_rate: +(rows.filter((c) => c.dead).length / rows.length).toFixed(3),
  category: table(categoryOf),
  customer_type: table(customerOf),
}
fs.mkdirSync('public', { recursive: true })
fs.writeFileSync('public/yc-baserate.json', JSON.stringify(result, null, 1) + '\n')
console.log(`YC 기준선: ${rows.length}곳 (${result.batches}), 분야 ${Object.keys(result.category).length}개, 고객 유형 ${Object.keys(result.customer_type).length}개`)
for (const [k, v] of Object.entries(result.category).sort((a, b) => a[1].ratio - b[1].ratio)) console.log(' ', k.padEnd(14), v.n, v.ratio, `${v.lo}~${v.hi}`)
