// 지원사업 공고에서 기업당 지원 금액·지역·종류를 규칙으로 뽑는다. 애매하면 빈칸을 낸다(AI 쓰지 않음).
// grant-data-pilot/money_extract.py·build_live.py 를 옮긴 것. 2026-11-07 기업마당 요약 표본 50건 중 48건 일치.
// 원문은 바꾸지 않는다(공공누리 제3유형 변경금지) — 여기서 만든 값은 정렬·필터용 보조 열이다.

const NUM = String.raw`\d[\d,]*(?:\.\d+)?`
const AMOUNT = new RegExp(
  String.raw`(?<eok>${NUM})\s*억\s*(?:(?<eokman>${NUM})\s*(?<eokunit>천만|백만|만)\s*)?(?:원)?` +
  String.raw`|(?<cheonman>${NUM})\s*천\s*만\s*원?` +
  String.raw`|(?<baekman>${NUM})\s*백\s*만\s*원?` +
  String.raw`|(?<man>${NUM})\s*만\s*원` +
  String.raw`|(?<cheon>${NUM})\s*천\s*원` +
  String.raw`|(?<won>\d{1,3}(?:,\d{3}){2,})\s*원`, 'g')
const UNIT_WORD = String.raw`(?:기업|업체|팀|과제|건|개사|사|인|명|개소|점포|社)\s*당`
const STRONG = new RegExp(String.raw`(${UNIT_WORD}|최대|최고|한도|상한|이내|내외|지원금|지원\s*금액|사업화\s*자금|사업비\s*지원|바우처|범위\s*내|장려금|상금)`)
const SUPPORT_AFTER = /^\s*(?:\S{0,6}\s*)?(지원|지급|보조|한도|이내)/
const BAD_SUMMARY = /(총\s*상금|매출|수출액|수출실적|투자\s*유치|투자금|자본금|자산|부채|예산|총\s*사업비|사업비\s*총|총\s*규모|총액|펀드|벌금|과태료|보증금|융자|대출|보증\s*한도|이자|금리|운전|시설자금|거래액|계약금|위약금|자부담|자기\s*부담|기업\s*부담|민간\s*부담|전년도|조원|지출|견적|시리즈|라운드|프리|시드|팁스|TIPS|립스|LIPS|매칭)/
const LIMIT_AFTER = /^\s*(을|를|이)?\s*(이상|미만|초과|이하의? 지출)/
const UNIT_LABEL = /(1?\s*인\s*당|명\s*당|기업\s*당|기업별|업체\s*당|업체별|개사\s*당|팀\s*당|과제\s*당|건\s*당|개소\s*당|점포\s*당|장비\s*당|회\s*당)/
const MIN_WON = 300_000, MAX_WON = 5_000_000_000

function toWon(g) {
  const f = (k) => parseFloat(g[k].replace(/,/g, ''))
  if (g.eok) {
    let v = f('eok') * 1e8
    if (g.eokman) v += f('eokman') * { 천만: 1e7, 백만: 1e6, 만: 1e4 }[g.eokunit]
    return v
  }
  for (const [k, m] of [['cheonman', 1e7], ['baekman', 1e6], ['man', 1e4], ['cheon', 1e3], ['won', 1]]) if (g[k]) return f(k) * m
  return null
}

export function htmlToText(html) {
  return String(html || '')
    .replace(/<br\s*\/?>|<\/p>|<\/li>|<\/div>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim()
}

// 요약(summary) 기준 후보 — 원본 money_extract.candidates(summary=True)와 같은 규칙
function candidates(text) {
  const out = []
  const flat = text.replace(/\s+/g, ' ')
  for (const m of flat.matchAll(AMOUNT)) {
    const v = toWon(m.groups)
    if (v == null || v < MIN_WON || v > MAX_WON) continue
    const s = m.index, e = s + m[0].length
    const before = flat.slice(Math.max(0, s - 28), s), near = flat.slice(Math.max(0, s - 14), s), after = flat.slice(e, e + 10)
    if (BAD_SUMMARY.test(near) || LIMIT_AFTER.test(after)) continue
    if (!(STRONG.test(before + after) || SUPPORT_AFTER.test(after))) continue
    const unit = (before + after).match(UNIT_LABEL)
    out.push({
      won: v, evidence: flat.slice(Math.max(0, s - 45), e + 28),
      strength: new RegExp(UNIT_WORD).test(before + after) ? 2 : 1,
      monthly: /월\s*(?:최대\s*)?$/.test(near), gov: near.includes('정부지원금'),
      unit: unit ? unit[1].replace(/\s+/g, '') : null,
    })
  }
  return out
}
export function extractMoney(text) {
  const cand = candidates(text)
  if (!cand.length) return null
  let pool = cand.filter((c) => c.gov)
  if (!pool.length) pool = cand.filter((c) => !c.monthly)
  if (!pool.length) pool = cand
  const strong = pool.filter((c) => c.strength === 2)
  if (strong.length) pool = strong
  return pool.reduce((a, b) => (b.won > a.won ? b : a))
}

const LOAN = /융자|대출|이차보전|이자\s*지원|이자\s*차액|보증\s*(지원|서비스|료)|특례보증|협약보증|정책자금|경영안정자금|운전자금|시설자금/
const NOT_APPLICANT = /수행기관|주관기관|운영기관|운영사|전담기관|통합공고|위탁|용역|평가위원|심사위원|위원\s*모집|예비위원|서포터즈|수요조사|기획ㆍ연구|기획·연구/
const LOAN_EVIDENCE = /보증서|신용보증|대출|융자/
const RATIO = /(\d{1,3})\s*%\s*(?:이내\s*)?(?:까지\s*)?(?:지원|보조|환급|감면)/
function isTotal(x) {   // '총 6천만원'처럼 단위 없는 총액은 기업당 금액으로 치지 않는다
  if (x.unit) return false
  const head = x.evidence.split(/\d[\d,.]*\s*(?:억|천|백|만)/)[0]
  return /총\s*$/.test(head.slice(-12)) || /지원금\s*총\s*$/.test(head)
}
export function kindOf(title, field, text, money) {
  if (NOT_APPLICANT.test(title)) return '기업 대상 아님'
  if (field === '금융' || LOAN.test(title) || (money && LOAN_EVIDENCE.test(money.evidence))) return '융자·보증'
  if (money && !isTotal(money)) return '금액 확인'
  if (RATIO.test(text)) return '비율 지원'
  return '금액 미표기'
}
export const ratioOf = (text) => { const m = text.match(RATIO); return m ? Number(m[1]) : null }

// 시·도: [지역] 머리말 → 소관기관 → 해시태그 순. 못 찾으면 전국.
const PROV = [['서울', '서울'], ['부산', '부산'], ['대구', '대구'], ['인천', '인천'], ['대전', '대전'], ['울산', '울산'], ['세종', '세종'], ['경기', '경기'], ['강원', '강원'],
  ['충청북', '충북'], ['충북', '충북'], ['충청남', '충남'], ['충남', '충남'], ['전북', '전북'], ['전라북', '전북'], ['전남', '전남광주'], ['전라남', '전남광주'], ['광주', '전남광주'],
  ['경상북', '경북'], ['경북', '경북'], ['경상남', '경남'], ['경남', '경남'], ['제주', '제주']]
const provOf = (s) => { for (const [k, v] of PROV) if (s && s.includes(k)) return v; return null }
export function regionOf(title, ministry) {
  const br = title.match(/^\s*\[([^\]]+)\]/)
  return (br && provOf(br[1])) || provOf(ministry) || '전국'
}

// '2026-11-09 ~ 2026-11-18' → 날짜. '예산 소진 시까지'·'상시 접수' 등은 null.
export function periodOf(s) {
  const m = String(s || '').match(/(\d{4}-\d{2}-\d{2})\s*~\s*(\d{4}-\d{2}-\d{2})/)
  return m ? { begin: m[1], end: m[2] } : { begin: null, end: null }
}
