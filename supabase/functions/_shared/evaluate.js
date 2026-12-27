// 사업 아이템 평가 — 한 줄 입력으로 같은 문제를 푸는 회사·국내 경쟁·규제를 모으고 기준별 등급을 낸다.
//
// 원칙 (2026-12-27 시험에서 정함):
//   · AI 는 등급을 매기지 않는다. 예/아니오/모름 질문에만 답하고, 서로 다른 모델 3개의 다수결을 코드가 등급으로 바꾼다.
//     모델마다 등급을 매기게 했을 때 모델 간 일치 7/20, 다수결로 바꾼 뒤 재실행 일치 20/20.
//   · 질문에 부정문을 쓰지 않는다("~하지 않다"는 예/아니오가 엇갈린다).
//   · 못 찾은 것을 유리하다고 읽지 않는다. 세 모델이 똑같이 위치기반서비스 신고를 놓친 적이 있다 → 문장 단서로 확인 항목을 띄운다.
//   · 비슷한 회사는 후보 순서를 뒤집어 두 번 골라 두 번 다 나온 곳만 쓴다. 등급 없이 사실만 보여준다.
//
// 엣지 함수(evaluate)와 화면(src/pages/Evaluate.jsx)이 이 파일을 함께 쓴다.

export const QUESTIONS = {
  '1-1': ['지금도 이 문제에 돈을 쓰거나 매번 시간을 들이는 사람이 많다', '예'],
  '1-2': ['무료이거나 이미 쓰는 방법으로 대부분 충분히 해결된다', '아니오'],
  '1-3': ['같은 사람이 이 문제를 적어도 한 달에 한 번 겪는다', '예'],
  '2-1': ['한국에서 같은 문제를 풀어 주고 돈을 받는 서비스나 전문가가 지금 있다', '예'],
  '2-2': ['돈을 낼 사람이 회사 예산이나 안정된 월급이 있는 사람이다', '예'],
  '2-3': ['같은 고객이 1년에 여러 번 돈을 낼 이유가 있다', '예'],
  '5-1': ['대기업이나 누구나 아는 서비스가 같은 문제를 이미 풀어 준다', '아니오'],
  '5-2': ['바로 이 고객을 겨냥한 국내 전문 서비스가 이미 있다', '아니오'],
  '6-1': ['사업자등록·통신판매업 신고 말고 다른 자격·허가·신고가 필요하다', '아니오'],
  '6-2': ['매장이나 재고나 전용 장비를 먼저 마련해야 한다', '아니오'],
  '8-1': ['이미 공개된 기술만으로 만들 수 있다', '예'],
  '8-2': ['고객이 두 배가 되면 사람이 직접 하는 일도 거의 두 배가 된다', '아니오'],
  '8-3': ['여러 사람이나 서로 다른 두 집단이 동시에 모여야만 쓸모가 있다', '아니오'],
}
export const CRITERIA = [
  ['1', '문제가 진짜인가'], ['2', '누가 얼마를 내나'], ['5', '국내 경쟁'], ['6', '시작 비용과 규제'], ['8', '1~2명이 가능한가'],
]
export const ANSWERS = ['예', '아니오', '모름']
export const keysOf = (n) => Object.keys(QUESTIONS).filter((k) => k.startsWith(`${n}-`))

// 아이템 문장의 단서 → 확인할 신고·자격. AI 답과 무관하게 띄운다.
const REGULATION_HINTS = [
  [/위치|장소|근처|주변|지도/, '위치기반서비스 신고'],
  [/취업|채용|구인|구직|일자리/, '직업소개사업 등록'],
  [/비자|이민|행정|서류 대행/, '행정사 자격'],
  [/데이팅|만남|매칭|소개팅/, '본인·성인 확인'],
  [/진료|의료|병원|환자|처방/, '의료법'],
  [/대출|투자|송금|결제|보험/, '금융업 등록·인허가'],
  [/식품|음식|반찬|배달/, '식품 영업신고'],
  [/대여점|비디오|DVD/i, '비디오물 영업 신고'],
]
export const regulationHints = (idea) => REGULATION_HINTS.filter(([re]) => re.test(idea)).map(([, label]) => label)

export function majority(votes) {
  const count = {}
  for (const v of votes) count[v] = (count[v] ?? 0) + 1
  const [top] = Object.entries(count).sort((a, b) => b[1] - a[1])
  return top && top[1] > votes.length / 2 ? top[0] : '모름'
}

// 사람이 고친 답(overrides)이 있으면 그 답, 없으면 다수결
export const answerOf = (result, overrides, key) => overrides?.[key] ?? majority((result.answers?.[key] ?? []).map((x) => x.a))
export const isSplit = (result, key) => new Set((result.answers?.[key] ?? []).map((x) => x.a)).size > 1

// → { label, tone: good|mid|bad|check|none }
export function gradeOf(n, idea, result, overrides) {
  const get = (k) => answerOf(result, overrides, k)
  if (n === '5') {
    const hit = ['5-1', '5-2'].filter((k) => get(k) === '예').length
    if (hit) return hit === 2 ? { label: '나쁨', tone: 'bad' } : { label: '보통', tone: 'mid' }
    const names = result.competitors?.length ?? 0
    return names ? { label: `후보 ${names}곳`, tone: 'check' } : { label: '못 찾음', tone: 'none' }
  }
  if (n === '6') {
    const said = overrides?.['6-1']
    const flag = said ? said === '예' : regulationHints(idea).length > 0 || (result.answers?.['6-1'] ?? []).some((x) => x.a === '예')
    if (get('6-2') === '예') return flag ? { label: '나쁨', tone: 'bad' } : { label: '보통', tone: 'mid' }
    if (flag) return { label: '확인 필요', tone: 'check' }
    return said === '아니오' && get('6-2') === '아니오' ? { label: '좋음', tone: 'good' } : { label: '못 찾음', tone: 'none' }
  }
  const keys = keysOf(n)
  const unknown = keys.filter((k) => get(k) === '모름').length
  const bad = keys.filter((k) => get(k) !== '모름' && get(k) !== QUESTIONS[k][1]).length
  if (unknown * 2 >= keys.length) return { label: '모름', tone: 'none' }
  if (!bad) return { label: '좋음', tone: 'good' }
  return bad * 2 > keys.length ? { label: '나쁨', tone: 'bad' } : { label: '보통', tone: 'mid' }
}

// 모델끼리 답이 갈린 질문 때문에 등급이 달라질 수 있는가. 사람이 답을 고르면 사라진다.
export function isShaky(n, idea, result, overrides) {
  const now = gradeOf(n, idea, result, overrides).label
  return keysOf(n).some((k) => !overrides?.[k] && isSplit(result, k) &&
    result.answers[k].some((v) => gradeOf(n, idea, result, { ...overrides, [k]: v.a }).label !== now))
}

// Gemini 무료 한도는 태평양 시각 자정에 다시 채워진다 (한국 16시 또는 17시)
export function quotaResetHour(now = new Date()) {
  const la = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23' }).format(now))
  return (now.getUTCHours() + 9 + 24 - la) % 24
}

// ── AI
const FLASH = 'gemini-3-flash-preview'
const LITE = 'gemini-3.1-flash-lite'
const LITE2 = 'gemini-flash-lite-latest'
const POOL = [FLASH, LITE, LITE2, 'gemini-3.5-flash', 'gemini-flash-latest'] // 모델마다 무료 한도가 따로다
const CALL_TIMEOUT_MS = 45_000

async function callModel(key, model, system, user) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    headers: { 'Content-Type': 'application/json', 'X-goog-api-key': key },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: { maxOutputTokens: 16384, temperature: 0, responseMimeType: 'application/json' },
    }),
  })
  if (!res.ok) { await res.text(); throw new Error(`${model} ${res.status}`) }
  const data = await res.json()
  return JSON.parse((data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join(''))
}

async function firstOf(key, models, system, user, ok) {
  let last
  for (const m of models) {
    try {
      const j = await callModel(key, m, system, user)
      if (ok(j)) return j
      last = new Error(`${m} 형식 오류`)
    } catch (e) { last = e }
  }
  throw last
}

const TERMS_SYSTEM = (categories) => `사업 아이템 한 줄을 읽고 전세계 회사 DB(한국어 설명)에서 비슷한 회사를 찾을 검색어를 만드세요.
terms: 회사 설명에 나올 법한 띄어쓰기 없는 한국어 낱말 15~25개. AI·플랫폼 같은 흔한 말 금지.
categories: 가까운 것부터 2~3개. ${categories.join(',')}
title: 아이템을 부르는 짧은 이름(띄어 쓴 낱말 2~3개, 12자 이내, 지어낸 상표 금지).
출력 JSON {"title":"","terms":[],"categories":[]}`

const PICK_SYSTEM = `사업 아이템과 후보 회사 목록이 있습니다. 이 아이템과 **같은 문제**를 푸는 회사만 가까운 순으로 최대 10개 고르세요.
나라·언어·파일 형식·푸는 방법은 달라도 됩니다. 요금 방식(구독 등)이나 기술(AI 등)이나 산업만 같은 회사는 틀린 답입니다.
고르기 전에 "이 회사 고객이 우리 아이템도 쓸 만한가"를 확인하세요. 없으면 빈 배열.
출력 JSON {"picks":[{"i":0,"same_problem":"같은 문제를 10단어로"}]}`

const JUDGE_SYSTEM = `당신은 한국 시장을 아는 냉정한 신사업 검토자입니다. 아이템에 대해 각 문장에 예|아니오|모름으로 답하세요.
${Object.entries(QUESTIONS).map(([k, [q]]) => `${k} ${q}`).join('\n')}
규칙: 확실하지 않으면 모름. why는 이 아이템에만 맞는 이유를 25자 안팎으로. 숫자를 지어내지 마세요. 6-1이 예면 why에 자격·허가·신고 이름을 쓰세요.
competitors: 한국 회사가 운영하는 실제 서비스만 최대 5개. 해외 회사 금지. 확신이 없으면 빈 배열. company는 법인명.
where: 첫 고객 10명을 만날 구체적인 장소 2개. assumption: 거짓이면 사업이 끝나는 가정 하나를 "~한다" 꼴로. test: 그 가정을 2주 안에 확인할 시험 하나.
출력 JSON {"answers":{"1-1":{"a":"예","why":""}},"competitors":[{"service":"","company":""}],"where":[],"assumption":"","test":""}`

const clean = (s) => String(s ?? '').replace(/주식회사|\(주\)|㈜/g, '').trim()
const nameKey = (s) => clean(s).toLowerCase().replace(/\(.*?\)|\s/g, '')
const isKorea = (b) => /korea/i.test(b.hq_country ?? '')

export function candidates(businesses, { terms, categories }) {
  const texts = businesses.map((b) => [b.name, b.one_liner, b.description, (b.tags ?? []).join(' ')].join(' '))
  const weights = terms.map((t) => {
    const n = texts.filter((x) => x.includes(t)).length
    return [t, n ? Math.log(businesses.length / n) : 0]
  })
  return businesses
    .map((b, i) => ({
      b,
      s: weights.reduce((s, [t, w]) => s + (texts[i].includes(t) ? w * ((b.one_liner ?? '').includes(t) ? 1.5 : 1) : 0), 0) +
        (categories.includes(b.category) ? 2 : 0),
    }))
    .sort((x, y) => y.s - x.s)
    .filter((x, i) => i < 150 || (i < 400 && categories.includes(x.b.category)))
    .map((x) => x.b)
}

// deps: { geminiKey, businesses, dartLookup(names) → 확인된 이름[] }
export async function evaluateIdea(idea, { geminiKey, businesses, dartLookup }) {
  const cats = [...new Set(businesses.map((b) => b.category).filter(Boolean))]

  const cases = async () => {
    const q = await firstOf(geminiKey, [LITE2, LITE, FLASH], TERMS_SYSTEM(cats), idea, (j) => Array.isArray(j.terms) && Array.isArray(j.categories))
    const cand = candidates(businesses, { terms: q.terms.map(String).filter((t) => t.length > 1), categories: q.categories })
    const pick = async (list, models) => {
      const j = await firstOf(geminiKey, models, PICK_SYSTEM, JSON.stringify({ 아이템: idea, 후보: list.map((b, i) => `${i}|${b.name}|${b.one_liner}`) }), (x) => Array.isArray(x.picks))
      return j.picks.map((p) => ({ b: list[p.i], why: String(p.same_problem ?? '') })).filter((x) => x.b)
    }
    const [a, z] = await Promise.all([pick(cand, [FLASH, LITE, LITE2]), pick([...cand].reverse(), [FLASH, LITE2, LITE])])
    const second = new Set(z.map((x) => x.b.id))
    const seen = new Set()
    const both = a.filter(({ b }) => second.has(b.id) && !seen.has(b.id) && seen.add(b.id))
    return {
      title: String(q.title ?? '').slice(0, 20),
      cases: both.map(({ b, why }) => ({ slug: b.slug, name: b.name, one_liner: b.one_liner, country: b.hq_country, category: b.category, funding_usd_m: b.funding_usd_m, same: why })),
    }
  }

  // 표마다 다른 모델을 쓴다. 한 모델이 막히면 아직 안 쓴 모델로 넘어간다.
  const pool = [...POOL]
  let limited = 0
  const vote = async () => {
    while (pool.length) {
      const model = pool.shift()
      try {
        const j = await callModel(geminiKey, model, JUDGE_SYSTEM, idea)
        if (Object.keys(QUESTIONS).every((k) => ANSWERS.includes(j.answers?.[k]?.a))) return { model, j }
      } catch (e) { if (/ 429$/.test(e.message)) limited++ }
    }
    return null
  }

  const [foundOrError, ...raw] = await Promise.all([cases().catch((e) => e), vote(), vote(), vote()])
  const votes = raw.filter(Boolean)
  if (votes.length < 2) throw new Error(limited ? `오늘 AI 무료 한도를 다 썼습니다. ${quotaResetHour()}시에 다시 채워집니다` : 'AI 응답이 모자라 다수결을 낼 수 없습니다')
  if (foundOrError instanceof Error) throw foundOrError
  const found = foundOrError

  const foreign = new Set(businesses.filter((b) => b.hq_country && !isKorea(b)).map((b) => nameKey(b.name)))
  const korean = new Map(businesses.filter(isKorea).map((b) => [nameKey(b.name), b.slug]))
  const named = new Map()
  for (const c of votes.flatMap(({ j }) => j.competitors ?? [])) {
    const service = clean(c?.service), company = clean(c?.company), k = nameKey(service)
    if (!k || foreign.has(k) || foreign.has(nameKey(company))) continue
    const prev = named.get(k)
    if (prev) prev.votes++
    else named.set(k, { service, company, votes: 1 })
  }
  for (const b of found.cases.filter((x) => /korea/i.test(x.country ?? ''))) named.set(nameKey(b.name), { service: b.name, company: '', votes: votes.length })
  const list = [...named.values()]
  const confirmed = new Set(await dartLookup([...new Set(list.map((c) => c.company).filter(Boolean))].slice(0, 20)))
  const competitors = list
    .map((c) => ({ ...c, slug: korean.get(nameKey(c.service)) ?? null, dart: confirmed.has(c.company) }))
    .sort((a, b) => b.votes - a.votes || Number(b.dart) - Number(a.dart))
    .slice(0, 10)

  const text = votes[0].j
  return {
    title: found.title,
    cases: found.cases,
    answers: Object.fromEntries(Object.keys(QUESTIONS).map((k) => [k, votes.map(({ j }) => ({ a: j.answers[k].a, why: String(j.answers[k].why ?? '') }))])),
    competitors,
    where: (text.where ?? []).map(String).slice(0, 3),
    assumption: String(text.assumption ?? ''),
    test: String(text.test ?? ''),
    models: votes.map((v) => v.model),
  }
}

// ── HTTP. 저장·권한·하루 횟수는 전부 DB 함수가 토큰으로 판단한다. 이 함수는 공개 키만 갖는다.
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS' }
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

export async function handle(req, { url, anonKey, geminiKey, evaluate = evaluateIdea }) {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })
  if (req.method !== 'POST') return reply(405, { error: 'POST 만 받습니다' })
  const H = { apikey: anonKey, Authorization: `Bearer ${anonKey}`, 'Content-Type': 'application/json' }
  const rpc = async (fn, args) => {
    const res = await fetch(`${url}/rest/v1/rpc/${fn}`, { method: 'POST', headers: H, body: JSON.stringify(args) })
    const body = await res.json().catch(() => null)
    if (!res.ok) throw Object.assign(new Error(body?.message ?? `${fn} ${res.status}`), { code: body?.code })
    return body
  }
  const { secret, idea: raw } = await req.json().catch(() => ({}))
  const idea = String(raw ?? '').replace(/\s+/g, ' ').trim()

  let id
  try {
    id = await rpc('evaluation_start', { p_secret: secret ?? null, p_idea: idea })
  } catch (e) {
    return reply(e.code === '42501' ? 401 : 400, { error: e.code === '42501' ? '잠금을 다시 풀어 주세요' : e.message })
  }
  try {
    const businesses = []
    for (let from = 0; ; from += 1000) {
      const res = await fetch(`${url}/rest/v1/businesses?select=id,slug,name,one_liner,description,hq_country,category,tags,funding_usd_m&status=eq.published&order=id`, { headers: { ...H, Range: `${from}-${from + 999}` } })
      if (!res.ok) throw new Error(`회사 목록 조회 실패 ${res.status}`)
      const page = await res.json()
      businesses.push(...page)
      if (page.length < 1000) break
    }
    const dartLookup = async (names) => (names.length ? await rpc('evaluation_dart_lookup', { p_secret: secret, p_names: names }) : [])
    const result = await evaluate(idea, { geminiKey, businesses, dartLookup })
    await rpc('evaluation_finish', { p_secret: secret, p_id: id, p_result: result, p_error: null })
    return reply(200, { id })
  } catch (e) {
    const message = String(e?.message ?? e).slice(0, 200)
    await rpc('evaluation_finish', { p_secret: secret, p_id: id, p_result: null, p_error: message }).catch(() => {})
    return reply(502, { error: message })
  }
}
