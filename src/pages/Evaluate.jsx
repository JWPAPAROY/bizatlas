import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Loader2, Lock, Trash2, ExternalLink } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { countryKo } from '../lib/countries.js'
import { useFieldSecret } from '../components/FieldValidation.jsx'
import { FieldLock, BaseRateLine } from './Opportunities.jsx'
import { useStore } from '../lib/store.jsx'
import { ANSWERS, CRITERIA, QUESTIONS, answerOf, gradeOf, isShaky, isSplit, keysOf, majority, regulationHints } from '../../supabase/functions/_shared/evaluate.js'

// 내 사업 아이템 평가 (비공개). 한 줄을 넣으면 엣지 함수 evaluate 가 채운다.
// 등급은 저장하지 않고 답에서 매번 계산한다 — 답을 고치면 바로 바뀐다.

const TONE = {
  good: 'bg-emerald-50 text-emerald-700',
  mid: 'bg-ink-100 text-ink-700',
  bad: 'bg-red-50 text-red-700',
  check: 'bg-amber-50 text-amber-700',
  none: 'text-ink-400 ring-1 ring-ink-200 ring-inset',
}
const STUCK_MS = 5 * 60_000 // 서버 함수는 150초 안에 끝난다
const isRunning = (e) => e.status === 'running' && Date.now() - Date.parse(e.created_at) < STUCK_MS
const nameOf = (e) => e.result?.title || e.idea
const naver = (q) => `https://search.naver.com/search.naver?query=${encodeURIComponent(q)}`

const Grade = ({ g, shaky }) => (
  <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
    <span className={`rounded-md px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${TONE[g.tone]}`}>{g.label}</span>
    {shaky && <span className="text-[11px] font-medium text-amber-700" title="AI 답이 갈려 등급이 바뀔 수 있음">갈림</span>}
  </span>
)
const CriterionGrade = ({ n, e }) => <Grade g={gradeOf(n, e.idea, e.result, e.overrides)} shaky={isShaky(n, e.idea, e.result, e.overrides)} />

// 비슷한 회사들의 최다 분야로 YC 폐업 배율을 붙인다
function riskOf(e, base) {
  const count = {}
  for (const c of e.result.cases) if (c.category) count[c.category] = (count[c.category] ?? 0) + 1
  const cat = Object.entries(count).sort((a, b) => b[1] - a[1])[0]?.[0]
  const r = cat && base?.category?.[cat]
  if (!r) return { g: { label: '자료 없음', tone: 'none' } }
  return { cat, r, g: r.lo > 1 ? { label: '나쁨', tone: 'bad' } : r.hi < 1 ? { label: '좋음', tone: 'good' } : { label: '보통', tone: 'mid' } }
}

function Section({ title, right, children }) {
  return (
    <section className="border-t border-ink-100 pt-4">
      <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-ink-800">{title}{right}</h3>
      {children}
    </section>
  )
}

function Question({ e, k, onAnswer }) {
  const votes = e.result.answers[k] ?? []
  const fixed = e.overrides?.[k]
  const now = answerOf(e.result, e.overrides, k)
  const why = votes.find((v) => v.a === now)?.why
  return (
    <li className="py-2">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
        <p className="min-w-0 flex-1 basis-56 text-sm text-ink-800">
          {QUESTIONS[k][0]}
          <span className="block text-xs text-ink-500">
            {fixed ? `직접 고침 (AI 답: ${majority(votes.map((v) => v.a))})` : why}
            {!fixed && isSplit(e.result, k) && <span className="font-medium text-amber-700">{why && ' · '}AI 답 갈림 {votes.map((v) => v.a).join('/')}</span>}
          </span>
        </p>
        <div className="flex shrink-0 overflow-hidden rounded-lg border border-ink-200" role="group" aria-label={QUESTIONS[k][0]}>
          {ANSWERS.map((a) => (
            <button key={a} type="button" aria-pressed={now === a} onClick={() => onAnswer(k, fixed === a ? null : a)}
              className={`px-2.5 py-1 text-xs font-medium ${now === a ? (fixed ? 'bg-brand-600 text-white' : 'bg-ink-800 text-white') : 'bg-white text-ink-500 hover:bg-ink-100'}`}>
              {a}
            </button>
          ))}
        </div>
      </div>
    </li>
  )
}

function Report({ e, base, onAnswer, onDelete }) {
  const { labelOf } = useStore()
  const { result: r } = e
  const risk = riskOf(e, base)
  const hints = regulationHints(e.idea)
  const countries = new Set(r.cases.map((c) => c.country).filter(Boolean)).size
  return (
    <article className="mt-5 space-y-4 rounded-xl border border-ink-200 bg-white p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-ink-900">{nameOf(e)}</h2>
          <p className="text-sm text-ink-600">{e.idea}</p>
        </div>
        <button type="button" onClick={onDelete} title="평가 삭제" aria-label="평가 삭제" className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-100 hover:text-red-700"><Trash2 size={16} /></button>
      </div>

      {(r.assumption || r.test) && (
        <dl className="space-y-2 rounded-lg bg-ink-50 p-3 text-sm">
          {r.assumption && <div><dt className="text-xs font-semibold text-ink-500">틀리면 끝나는 가정</dt><dd className="text-ink-900">{r.assumption}</dd></div>}
          {r.test && <div><dt className="text-xs font-semibold text-ink-500">2주 안에 할 시험</dt><dd className="text-ink-900">{r.test}</dd></div>}
          {r.where?.length > 0 && <div><dt className="text-xs font-semibold text-ink-500">첫 고객 10명을 만날 곳</dt><dd className="text-ink-900">{r.where.join(' · ')}</dd></div>}
        </dl>
      )}

      {CRITERIA.map(([n, title]) => (
        <Section key={n} title={title} right={<CriterionGrade n={n} e={e} />}>
          {n === '6' && hints.length > 0 && !e.overrides?.['6-1'] && (
            <p className="mb-1 text-sm text-amber-700">확인할 것: {hints.map((h, i) => (
              <span key={h}>{i > 0 && ', '}<a href={naver(h)} target="_blank" rel="noreferrer" className="underline underline-offset-2">{h}</a></span>
            ))}</p>
          )}
          <ul className="divide-y divide-ink-100">{keysOf(n).map((k) => <Question key={k} e={e} k={k} onAnswer={onAnswer} />)}</ul>
          {n === '5' && r.competitors.length > 0 && (
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {r.competitors.map((c) => (
                <li key={c.service}>
                  <a href={naver(c.service)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-md bg-ink-100 px-2 py-1 text-xs text-ink-700 hover:bg-ink-200">
                    {c.service}
                    <span className={c.dart || c.slug ? 'text-emerald-700' : 'text-amber-700'}>{c.dart ? '법인 확인' : c.slug ? '수집됨' : '미확인'}</span>
                    <ExternalLink size={11} className="text-ink-400" />
                  </a>
                </li>
              ))}
            </ul>
          )}
        </Section>
      ))}

      <Section title="분야별 폐업 위험" right={<Grade g={risk.g} />}>
        {risk.r && <ul className="text-sm"><BaseRateLine label={labelOf('category', risk.cat)} r={risk.r} /></ul>}
      </Section>

      <Section title="같은 문제를 푸는 회사" right={<span className="text-xs font-normal text-ink-500 tabular-nums">{r.cases.length}곳 · {countries}개국 · 투자 확인 {r.cases.filter((c) => c.funding_usd_m != null).length}곳</span>}>
        <ul className="space-y-2">
          {r.cases.map((c) => (
            <li key={c.slug} className="text-sm">
              <Link to={`/b/${c.slug}`} className="font-medium text-brand-700 hover:underline">{c.name}</Link>
              <span className="text-xs text-ink-500 tabular-nums"> {c.country ? countryKo(c.country) : ''}{c.funding_usd_m != null && ` · $${c.funding_usd_m}M`}</span>
              <span className="block text-ink-600">{c.one_liner}</span>
            </li>
          ))}
        </ul>
      </Section>
    </article>
  )
}

export default function Evaluate() {
  const access = useFieldSecret()
  const { secret, lock } = access
  const [items, setItems] = useState(null)
  const [base, setBase] = useState(null)
  const [picked, setPicked] = useState(null)
  const [idea, setIdea] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  const rpc = useCallback(async (fn, args) => {
    const { data, error } = await supabase.rpc(fn, { p_secret: secret, ...args })
    if (error?.code === '42501') lock()
    if (error) throw new Error(error.message)
    return data
  }, [secret, lock])
  const load = useCallback(async () => {
    try { setItems(await rpc('evaluation_read')) } catch (e) { setError(e.message) }
  }, [rpc])

  useEffect(() => { fetch(`${import.meta.env.BASE_URL}yc-baserate.json`).then((r) => (r.ok ? r.json() : null)).then(setBase).catch(() => {}) }, [])
  useEffect(() => { if (secret) load(); else { setItems(null); setPicked(null) } }, [secret, load])

  // 다른 기기나 닫았던 창에서 시작한 평가가 끝나는지 확인
  const running = (items ?? []).filter(isRunning)
  useEffect(() => {
    if (!running.length || !secret) return
    const t = setInterval(load, 5000)
    return () => clearInterval(t)
  }, [running.length, secret, load])

  const submit = async (ev) => {
    ev.preventDefault()
    setBusy(true)
    setError(null)
    const text = idea.trim()
    setTimeout(load, 1500) // 시작한 행을 바로 보여준다
    try {
      const { data, error } = await supabase.functions.invoke('evaluate', { body: { secret, idea: text } })
      if (error) throw new Error((await error.context?.json?.().catch(() => null))?.error ?? '서버와 연결이 끊겼습니다')
      setIdea('')
      setPicked(data.id)
    } catch (e) { setError(e.message) } finally { setBusy(false); load() }
  }
  const answer = async (id, key, value) => {
    const before = items
    setItems((xs) => xs.map((x) => {
      if (x.id !== id) return x
      const overrides = { ...x.overrides }
      if (value) overrides[key] = value; else delete overrides[key]
      return { ...x, overrides }
    }))
    try { await rpc('evaluation_answer', { p_id: id, p_key: key, p_answer: value }) } catch (e) { setItems(before); setError(e.message) }
  }
  const remove = async (id) => {
    if (!window.confirm('이 평가를 지웁니다.')) return
    try { await rpc('evaluation_delete', { p_id: id }); await load() } catch (e) { setError(e.message) }
  }

  const done = (items ?? []).filter((e) => e.status === 'done')
  const failed = (items ?? []).filter((e) => e.status === 'failed' || (e.status === 'running' && !isRunning(e)))
  const current = done.find((e) => e.id === picked) ?? done.at(-1)

  return (
    <div className="mx-auto max-w-4xl px-4 py-6">
      <h1 className="text-2xl font-bold tracking-tight">내 아이템 평가</h1>
      <FieldLock {...access} label="평가" />

      {!secret ? (
        <div className="flex justify-center py-20 text-ink-300"><Lock size={32} /></div>
      ) : (
        <>
          <form onSubmit={submit} className="mt-4 flex flex-col gap-2 sm:flex-row">
            <input value={idea} onChange={(e) => setIdea(e.target.value)} minLength={8} maxLength={200} required disabled={busy}
              aria-label="사업 아이템 한 줄" placeholder="누구의 무엇을 해결하는지 한 줄"
              className="min-w-0 flex-1 rounded-lg border border-ink-200 bg-white px-3 py-2.5 text-base sm:text-sm" />
            <button type="submit" disabled={busy || idea.trim().length < 8}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-ink-900 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-40">
              {busy && <Loader2 size={15} className="animate-spin" />}{busy ? '평가 중' : '평가'}
            </button>
          </form>
          {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
          {!busy && running.map((e) => <p key={e.id} className="mt-2 flex items-center gap-1.5 text-sm text-ink-500"><Loader2 size={14} className="animate-spin" /> 평가 중 · {e.idea}</p>)}
          {failed.map((e) => (
            <p key={e.id} className="mt-2 flex items-start gap-2 text-sm text-ink-500">
              <span className="min-w-0 flex-1"><b className="text-red-700">실패</b> {e.idea} — {e.error ?? '끝나지 않음'}</span>
              <button type="button" disabled={busy} onClick={() => setIdea(e.idea)} className="shrink-0 font-medium text-brand-700">다시 넣기</button>
              <button type="button" onClick={() => remove(e.id)} aria-label="실패 기록 삭제" className="shrink-0 text-ink-400 hover:text-red-700"><Trash2 size={15} /></button>
            </p>
          ))}
          {!items && !error && <div className="flex justify-center py-20 text-ink-400"><Loader2 className="animate-spin" /></div>}

          {done.length > 0 && (
            <div className="mt-6 overflow-x-auto rounded-xl border border-ink-200 bg-white">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b border-ink-200">
                    <th className="sticky left-0 z-10 w-28 min-w-28 bg-white p-3 text-left text-xs font-semibold text-ink-500 sm:w-44">기준</th>
                    {done.map((e) => (
                      <th key={e.id} className={`max-w-44 min-w-28 p-0 text-left align-top ${e.id === current?.id ? 'bg-brand-50' : ''}`}>
                        <button type="button" onClick={() => setPicked(e.id)} aria-pressed={e.id === current?.id} title={e.idea}
                          className={`w-full p-3 text-left font-semibold [overflow-wrap:anywhere] ${e.id === current?.id ? 'text-brand-700' : 'text-ink-800 hover:bg-ink-50'}`}>{nameOf(e)}</button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[...CRITERIA.map(([n, t]) => [t, (e) => <CriterionGrade n={n} e={e} />]),
                    ['분야별 폐업 위험', (e) => <Grade g={riskOf(e, base).g} />],
                    ['같은 문제를 푸는 회사', (e) => <span className="tabular-nums text-ink-700">{e.result.cases.length}곳</span>],
                  ].map(([title, cell]) => (
                    <tr key={title} className="border-b border-ink-100 last:border-0">
                      <th scope="row" className="sticky left-0 z-10 bg-white p-3 text-left text-xs font-medium text-ink-600 sm:text-sm">{title}</th>
                      {done.map((e) => <td key={e.id} className={`p-3 ${e.id === current?.id ? 'bg-brand-50' : ''}`}>{cell(e)}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {current && <Report key={current.id} e={current} base={base} onAnswer={(k, v) => answer(current.id, k, v)} onDelete={() => remove(current.id)} />}
        </>
      )}
    </div>
  )
}
