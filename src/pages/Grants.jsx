import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Loader2, AlertTriangle, ExternalLink, ChevronDown, Search, FileText } from 'lucide-react'
import { supabase, isConfigured } from '../lib/supabase'

// 보조금 지도 — "어디에 얼마가 있나". 기업마당 지원사업 공고(공공데이터포털)를 매일 받는다(scripts/grants.mjs).
// 원문은 공공누리 제3유형(출처표시·변경금지)이라 공고명·사업개요는 고치지 않고 그대로 보여 준다.
// 금액은 사업개요 문장에서 규칙으로 뽑은 '기업당 최대' 후보이고, 틀릴 수 있어 근거 구절을 함께 보여 준다.

const REGIONS = ['서울', '경기', '인천', '강원', '충북', '충남', '대전', '세종', '전북', '전남광주', '경북', '대구', '경남', '부산', '울산', '제주']
const FIELDS = ['창업', '기술', '경영', '수출', '내수', '인력', '금융', '기타']
const KINDS = [
  ['money', '금액 나온 것', (g) => g.kind === '금액 확인'],
  ['ratio', '비용 비율 지원', (g) => g.kind === '비율 지원'],
  ['loan', '융자·보증', (g) => g.kind === '융자·보증'],
  ['none', '금액 미표기', (g) => g.kind === '금액 미표기'],
]
const SORTS = [['amount', '금액 큰 순'], ['deadline', '마감 임박'], ['new', '새로 올라온 순']]
const COLS = 'id,title,url,ministry,agency,field,target,hashtags,period,begin_on,end_on,region,kind,amount_won,amount_monthly,amount_unit,amount_text,ratio_pct,posted_at,file_url,file_name'

const todayKst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)
function won(n) {
  if (n >= 1e8) return `${(n / 1e8).toFixed(n % 1e8 === 0 ? 0 : 1).replace(/\.0$/, '')}억 원`
  return `${Math.round(n / 1e4).toLocaleString()}만 원`
}
function dday(end) {
  if (!end) return null
  const d = Math.round((new Date(end) - new Date(todayKst())) / 864e5)
  return d < 0 ? '마감' : d === 0 ? '오늘 마감' : `D-${d}`
}
function htmlToText(html) {
  return String(html || '')
    .replace(/<br\s*\/?>|<\/p>|<\/li>|<\/div>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim()
}

function Chip({ on, onClick, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className={`rounded-full border px-2.5 py-1 text-xs font-medium transition ${
        on ? 'border-brand-600 bg-brand-600 text-white' : 'border-ink-200 bg-white text-ink-600 hover:border-ink-300'
      }`}
    >
      {children}
    </button>
  )
}

function Detail({ id }) {
  const [d, setD] = useState(null)
  useEffect(() => {
    supabase.from('grants').select('summary,apply_method,apply_url,contact,target').eq('id', id).single().then(({ data }) => setD(data || {}))
  }, [id])
  if (!d) return <p className="mt-2 text-xs text-ink-400">불러오는 중…</p>
  return (
    <div className="mt-3 space-y-3 border-t border-ink-100 pt-3 text-sm text-ink-700">
      <div>
        <p className="text-xs font-semibold text-ink-500">사업개요 (원문)</p>
        <p className="mt-1 whitespace-pre-line leading-relaxed">{htmlToText(d.summary) || '—'}</p>
      </div>
      {d.apply_method && (
        <div>
          <p className="text-xs font-semibold text-ink-500">신청 방법 (원문)</p>
          <p className="mt-1 whitespace-pre-line leading-relaxed">{d.apply_method}</p>
        </div>
      )}
      {d.contact && <p className="text-xs text-ink-500">문의: {d.contact}</p>}
      {d.apply_url && /^https?:\/\//.test(d.apply_url) && (
        <a href={d.apply_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline">
          접수 사이트 <ExternalLink size={12} />
        </a>
      )}
    </div>
  )
}

function Row({ g, open, onToggle }) {
  const dd = dday(g.end_on)
  const soon = g.end_on && (new Date(g.end_on) - new Date(todayKst())) / 864e5 <= 7
  return (
    <li className="rounded-xl border border-ink-200 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0 flex-1">
          <p className="text-xs text-ink-500">
            {g.region} · {g.field || '분야 없음'} · {g.ministry}
            {g.agency && g.agency !== '직접수행' && g.agency !== '기초자치단체' ? ` · ${g.agency}` : ''}
          </p>
          <a href={g.url} target="_blank" rel="noreferrer" className="mt-0.5 block font-semibold leading-snug text-ink-900 hover:text-brand-700 hover:underline">
            {g.title}
          </a>
        </div>
        <div className="text-right">
          {g.kind === '금액 확인' ? (
            <p className="text-lg font-bold tabular-nums text-brand-700">
              {g.amount_monthly ? '월 ' : ''}최대 {won(g.amount_won)}
            </p>
          ) : g.kind === '비율 지원' && g.ratio_pct ? (
            <p className="text-sm font-semibold text-ink-700">비용의 {g.ratio_pct}% 지원</p>
          ) : (
            <p className="text-sm text-ink-400">{g.kind === '융자·보증' ? '융자·보증' : '금액 미표기'}</p>
          )}
          <p className={`text-xs tabular-nums ${soon ? 'font-semibold text-rose-600' : 'text-ink-500'}`}>{dd || g.period}</p>
        </div>
      </div>
      {g.kind === '금액 확인' && g.amount_text && (
        <p className="mt-2 rounded-lg bg-ink-50 px-3 py-1.5 text-xs text-ink-600">
          <span className="font-medium text-ink-500">근거 · </span>…{g.amount_text}…
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <button type="button" onClick={onToggle} className="inline-flex items-center gap-1 text-xs font-medium text-ink-600 hover:text-ink-900" aria-expanded={open}>
          <ChevronDown size={14} className={`transition ${open ? 'rotate-180' : ''}`} /> {open ? '접기' : '사업개요 보기'}
        </button>
        {g.file_url && (
          <a href={g.file_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-ink-500 hover:text-brand-700">
            <FileText size={13} /> 공고문
          </a>
        )}
        <a href={g.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-ink-500 hover:text-brand-700">
          기업마당 원문 <ExternalLink size={12} />
        </a>
      </div>
      {open && <Detail id={g.id} />}
    </li>
  )
}

export default function Grants() {
  const [rows, setRows] = useState(null)
  const [err, setErr] = useState(null)
  const [open, setOpen] = useState(null)
  const [limit, setLimit] = useState(60)
  const [params, setParams] = useSearchParams()
  const region = params.get('region') || ''
  const withNational = params.get('national') !== '0'
  const field = params.get('field') || ''
  const kind = params.get('kind') || 'money'
  const sort = params.get('sort') || 'amount'
  const [q, setQ] = useState(params.get('q') || '')
  const set = (k, v) => { const p = new URLSearchParams(params); if (v === '' || v == null) p.delete(k); else p.set(k, v); setParams(p, { replace: true }); setLimit(60) }

  useEffect(() => {
    if (!isConfigured) return
    ;(async () => {
      const out = []
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase.from('grants').select(COLS).neq('kind', '기업 대상 아님').or(`end_on.is.null,end_on.gte.${todayKst()}`).order('id').range(from, from + 999)
        if (error) { setErr(error.message); return }
        out.push(...data)
        if (data.length < 1000) break
      }
      setRows(out)
    })()
  }, [])

  const list = useMemo(() => {
    if (!rows) return []
    const kf = KINDS.find((k) => k[0] === kind)?.[2]
    const words = q.trim().split(/\s+/).filter(Boolean)
    let r = rows.filter((g) =>
      (!region || g.region === region || (withNational && g.region === '전국')) &&
      (!field || g.field === field) && (!kf || kf(g)) &&
      words.every((w) => (g.title + ' ' + (g.hashtags || []).join(' ') + ' ' + g.ministry + ' ' + (g.agency || '')).includes(w)))
    const far = '9999-12-31'
    if (sort === 'amount') r.sort((a, b) => (b.amount_won || 0) - (a.amount_won || 0) || (b.ratio_pct || 0) - (a.ratio_pct || 0))
    else if (sort === 'deadline') r.sort((a, b) => (a.end_on || far).localeCompare(b.end_on || far))
    else r.sort((a, b) => (b.posted_at || '').localeCompare(a.posted_at || ''))
    return r
  }, [rows, region, withNational, field, kind, sort, q])

  const stats = useMemo(() => {
    const m = list.filter((g) => g.kind === '금액 확인').map((g) => g.amount_won).sort((a, b) => a - b)
    return { n: list.length, money: m.length, med: m.length ? m[m.length >> 1] : null, big: m.filter((v) => v >= 1e8).length }
  }, [list])

  if (!isConfigured) return <p className="p-8 text-center text-ink-500">Supabase 설정이 없습니다.</p>

  return (
    <div className="mx-auto max-w-4xl px-4 py-6">
      <h1 className="text-2xl font-bold tracking-tight">지원금 — 어디에 얼마가 있나</h1>
      <p className="mt-1 text-sm text-ink-600">
        지금 접수 중인 정부·지자체 기업 지원사업을 기업당 최대 금액 순으로 봅니다. 매일 아침 갱신.
      </p>

      <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[['조건에 맞는 공고', stats.n], ['금액 나온 공고', stats.money], ['금액 중앙값', stats.med ? won(stats.med) : '—'], ['1억 원 이상', stats.big]].map(([l, v]) => (
          <div key={l} className="rounded-xl border border-ink-200 bg-white p-3">
            <p className="text-xs text-ink-500">{l}</p>
            <p className="mt-0.5 text-xl font-bold tabular-nums">{typeof v === 'number' ? v.toLocaleString() : v}</p>
          </div>
        ))}
      </div>

      <div className="mt-4 space-y-2 rounded-xl border border-ink-200 bg-white p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="w-10 text-xs font-semibold text-ink-500">지역</span>
          <Chip on={!region} onClick={() => set('region', '')}>전체</Chip>
          {REGIONS.map((r) => <Chip key={r} on={region === r} onClick={() => set('region', r)}>{r}</Chip>)}
          {region && (
            <label className="ml-1 inline-flex items-center gap-1 text-xs text-ink-600">
              <input type="checkbox" checked={withNational} onChange={(e) => set('national', e.target.checked ? '' : '0')} /> 전국 사업 포함
            </label>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="w-10 text-xs font-semibold text-ink-500">분야</span>
          <Chip on={!field} onClick={() => set('field', '')}>전체</Chip>
          {FIELDS.map((f) => <Chip key={f} on={field === f} onClick={() => set('field', f)}>{f}</Chip>)}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="w-10 text-xs font-semibold text-ink-500">종류</span>
          {KINDS.map(([k, l]) => <Chip key={k} on={kind === k} onClick={() => set('kind', k)}>{l}</Chip>)}
          <Chip on={kind === 'all'} onClick={() => set('kind', 'all')}>전부</Chip>
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <label className="relative min-w-0 flex-1">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-400" />
            <input
              value={q}
              onChange={(e) => { setQ(e.target.value); set('q', e.target.value) }}
              placeholder="검색 (예: 음식점, 수출바우처, 청년)"
              className="w-full rounded-lg border border-ink-200 py-1.5 pl-8 pr-3 text-base sm:text-sm"
            />
          </label>
          <select value={sort} onChange={(e) => set('sort', e.target.value)} className="rounded-lg border border-ink-200 px-2 py-1.5 text-sm">
            {SORTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
      </div>

      {err && <p className="mt-4 flex items-center gap-2 text-sm text-rose-600"><AlertTriangle size={16} /> {err}</p>}
      {!rows && !err && <p className="mt-8 flex items-center justify-center gap-2 text-ink-500"><Loader2 size={16} className="animate-spin" /> 불러오는 중…</p>}
      {rows && (
        <>
          <ul className="mt-4 space-y-2">
            {list.slice(0, limit).map((g) => <Row key={g.id} g={g} open={open === g.id} onToggle={() => setOpen(open === g.id ? null : g.id)} />)}
          </ul>
          {!list.length && <p className="mt-8 text-center text-sm text-ink-500">조건에 맞는 공고가 없습니다.</p>}
          {list.length > limit && (
            <button type="button" onClick={() => setLimit(limit + 60)} className="mt-3 w-full rounded-xl border border-ink-200 bg-white py-2 text-sm font-medium text-ink-600 hover:bg-ink-50">
              더 보기 ({(list.length - limit).toLocaleString()}건 남음)
            </button>
          )}
        </>
      )}

      <div className="mt-6 space-y-1 text-xs leading-relaxed text-ink-500">
        <p>
          <b>금액</b>은 사업개요 문장에서 '기업당·최대·이내' 같은 말이 붙은 지원 금액을 자동으로 뽑은 값입니다. 공고 중 약 4분의 1만 개요에 금액이 적혀 있고,
          뽑은 값이 틀릴 수 있으니 근거 구절과 원문을 꼭 확인하세요. 총사업비·매출 조건·융자 한도는 지원금으로 치지 않았습니다.
        </p>
        <p>
          <b>출처</b> 중소벤처기업부 기업마당 지원사업 공고(공공데이터포털 「중소기업 지원사업 공고 조회 서비스」), 공공누리 제3유형(출처표시·변경금지).
          공고명과 사업개요는 원문 그대로 보여 줍니다.
        </p>
      </div>
    </div>
  )
}
