import { useEffect, useState } from 'react'
import MiniBoard from '../components/MiniBoard.jsx'
import UserBar from '../components/UserBar.jsx'
import { localGameSummaries } from '../lib/gameStorage.js'
import { userHeaders } from '../lib/session.js'

const STATUS = {
  turn: { label: '进行中 · 轮到你走', tone: 'turn', action: '继续下' },
  paused: { label: '进行中 · 轮到电脑', tone: 'paused', action: '继续下' },
  won: { label: '你赢了 · 将死', tone: 'won', action: '回看' },
  lost: { label: '你输了 · 被将死', tone: 'lost', action: '回看' },
  draw: { label: '和棋', tone: 'draw', action: '回看' }
}

function pad(n) {
  return String(n).padStart(2, '0')
}

function dayLabel(date) {
  const today = new Date()
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  const same = (a, b) => a.toDateString() === b.toDateString()
  if (same(date, today)) return '今天'
  if (same(date, yesterday)) return '昨天'
  return `${date.getMonth() + 1}月${date.getDate()}日`
}

function clock(date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function describe(game) {
  const started = new Date(game.createdAt)
  const updated = new Date(game.updatedAt)
  const chats = game.chats > 0 ? `聊了 ${game.chats} 次` : '还没聊'
  return {
    title: `${started.getMonth() + 1}月${started.getDate()}日 ${clock(started)} 开始`,
    meta: `${game.moveNumber} 回合 · ${chats} · ${dayLabel(updated)} ${clock(updated)} 更新`
  }
}

// 我的对局：登录后先到这里。只列走过至少一步的对局，最近下的在前面。
export default function GamesPage({ user, notice, onOpen, onNewGame, onClassics, onLogout }) {
  const [games, setGames] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    fetch('/api/games', { headers: userHeaders(user), signal: AbortSignal.timeout(5_000) })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(data.error || '读取对局列表失败')
        if (!cancelled) setGames(data.games || [])
      })
      .catch(() => {
        if (cancelled) return
        setGames(localGameSummaries(user.id))
        setError('暂时连不上云端，当前显示这台设备上的对局。')
      })
    return () => {
      cancelled = true
    }
  }, [user])

  return (
    <main className="app-shell">
      <header className="topbar">
        <div>
          <h1>国际象棋 · 边下边聊</h1>
          <p>你执白，电脑执黑。边下棋，边看讲解。</p>
        </div>
        <div className="top-actions">
          <UserBar user={user} onLogout={onLogout} />
        </div>
      </header>

      {notice && <div className="error-banner">{notice}</div>}
      {error && <div className="error-banner">{error}</div>}

      <div className="games-head">
        <div>
          <h2>我的对局</h2>
          {games && games.length > 0 && (
            <p>共 {games.length} 局，最近下的在前面。点一局接着下，或回看。</p>
          )}
        </div>
        <div className="classic-actions">
          <button type="button" onClick={onClassics}>经典棋谱</button>
          <button type="button" className="primary" onClick={onNewGame}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 5v14" /><path d="M5 12h14" /></svg>
            新局
          </button>
        </div>
      </div>

      {games === null && !error && <p className="page-note">正在读取…</p>}

      {games && games.length === 0 && (
        <div className="empty-games">
          <p>还没有对局。点「新局」开始第一盘。</p>
        </div>
      )}

      {games && games.length > 0 && (
        <div className="game-grid">
          {games.map((game) => {
            const status = STATUS[game.status] || STATUS.turn
            const { title, meta } = describe(game)
            return (
              <button
                type="button"
                key={game.id}
                className="game-card"
                onClick={() => onOpen(game.id)}
                aria-label={`${title}，${status.label}，${meta}`}
              >
                <MiniBoard fen={game.fen} lastMove={game.lastMove} />
                <span className="game-card-body">
                  <span className={`status-chip ${status.tone}`}>{status.label}</span>
                  <span className="game-card-title">{title}</span>
                  <span className="game-card-meta">{meta}</span>
                </span>
                <span className="game-card-action">
                  {status.action}
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></svg>
                </span>
              </button>
            )
          })}
        </div>
      )}

      {games && games.length > 0 && <p className="page-note">还没走过一步的对局不列在这里。</p>}
    </main>
  )
}
