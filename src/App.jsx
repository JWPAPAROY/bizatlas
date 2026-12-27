import { HashRouter, Routes, Route, Link, NavLink } from 'react-router-dom'
import { Map, GitCompare, Info, Activity, TrendingUp, Lightbulb, Coins } from 'lucide-react'
import { StoreProvider, useStore } from './lib/store.jsx'
import Home from './pages/Home.jsx'
import Detail from './pages/Detail.jsx'
import Compare from './pages/Compare.jsx'
import About from './pages/About.jsx'
import Today from './pages/Today.jsx'
import Trends from './pages/Trends.jsx'
import Opportunities from './pages/Opportunities.jsx'
import Grants from './pages/Grants.jsx'
import Evaluate from './pages/Evaluate.jsx'
import CompareBar from './components/CompareBar.jsx'
import ScrollManager from './components/ScrollManager.jsx'

// GitHub Pages 는 SPA 라우팅에 404 가 나므로 HashRouter 를 쓴다 (404.html 트릭 불필요).

function Header() {
  const { compare } = useStore()
  const navCls = ({ isActive }) =>
    `inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-medium sm:px-3 transition ${
      isActive ? 'bg-brand-50 text-brand-700' : 'text-ink-600 hover:bg-ink-100'
    }`

  return (
    <header className="sticky top-0 z-20 border-b border-ink-200 bg-white/85 backdrop-blur">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3">
        <Link to="/" className="flex items-center gap-2">
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand-600 text-white">
            <Map size={18} />
          </span>
          <span className="text-lg font-bold tracking-tight">BizAtlas</span>
        </Link>
        {/* 폰 폭에서는 아이콘만 남긴다 — 메뉴 6개가 글자째 들어가면 페이지가 가로로 넘친다 */}
        <nav className="flex items-center gap-0.5 sm:gap-1">
          <NavLink to="/" className={navCls} end>
            탐색
          </NavLink>
          <NavLink to="/today" className={navCls} title="오늘" aria-label="오늘">
            <Activity size={15} />
            <span className="hidden sm:inline">오늘</span>
          </NavLink>
          <NavLink to="/trends" className={navCls} title="투자 흐름" aria-label="흐름">
            <TrendingUp size={15} />
            <span className="hidden sm:inline">흐름</span>
          </NavLink>
          <NavLink to="/opportunities" className={navCls} title="기회" aria-label="기회">
            <Lightbulb size={15} />
            <span className="hidden sm:inline">기회</span>
          </NavLink>
          <NavLink to="/grants" className={navCls} title="지원금" aria-label="지원금">
            <Coins size={15} />
            <span className="hidden sm:inline">지원금</span>
          </NavLink>
          <NavLink to="/compare" className={navCls} title="비교" aria-label="비교">
            <GitCompare size={15} />
            <span className="hidden sm:inline">비교</span>
            {/* 폰 폭에서는 배지가 메뉴를 12px 넘치게 한다. 담긴 내용은 아래 비교 바가 보여주므로 숨긴다 */}
            {compare.length > 0 && (
              <span className="ml-0.5 hidden rounded-full bg-brand-600 px-1.5 text-xs font-semibold text-white sm:inline">
                {compare.length}
              </span>
            )}
          </NavLink>
          <NavLink to="/about" className={navCls} title="소개" aria-label="소개">
            <Info size={15} />
            <span className="hidden sm:inline">소개</span>
          </NavLink>
        </nav>
      </div>
    </header>
  )
}

export default function App() {
  return (
    <StoreProvider>
      <HashRouter>
        <ScrollManager />
        <div className="flex min-h-screen flex-col">
          <Header />
          <main className="flex-1">
            <Routes>
              <Route path="/" element={<Home />} />
              <Route path="/today" element={<Today />} />
              <Route path="/trends" element={<Trends />} />
              <Route path="/opportunities" element={<Opportunities />} />
              <Route path="/grants" element={<Grants />} />
              <Route path="/evaluate" element={<Evaluate />} />
              <Route path="/b/:slug" element={<Detail />} />
              <Route path="/compare" element={<Compare />} />
              <Route path="/about" element={<About />} />
              <Route path="*" element={<Home />} />
            </Routes>
          </main>
          <footer className="border-t border-ink-200 py-6 text-center text-sm text-ink-500">
            BizAtlas — 전세계 비즈니스 모델을 같은 축으로 비교합니다. 매일 자동 갱신.
          </footer>
          <CompareBar />
        </div>
      </HashRouter>
    </StoreProvider>
  )
}
