import { useEffect, useState } from 'react'
import GamePage from './pages/GamePage.jsx'
import GamesPage from './pages/GamesPage.jsx'
import LoginPage from './pages/LoginPage.jsx'
import { clearUser, loadUser, saveUser } from './lib/session.js'

// 三个页面：没登录 → 登录页；地址里没有 ?game= → 我的对局；有 → 那一局。
// 页面切换写进浏览器历史，浏览器的「返回」也能用。

function createGameId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return `g_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

function readUrlGameId() {
  const value = new URLSearchParams(window.location.search).get('game')
  return value && /^[A-Za-z0-9_-]{6,64}$/.test(value) ? value : null
}

function setUrlGameId(gameId, replace = false) {
  const url = new URL(window.location.href)
  if (gameId) url.searchParams.set('game', gameId)
  else url.searchParams.delete('game')
  window.history[replace ? 'replaceState' : 'pushState']({}, '', url.toString())
}

export default function App() {
  const [user, setUser] = useState(loadUser)
  const [gameId, setGameId] = useState(readUrlGameId)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    const onPopState = () => setGameId(readUrlGameId())
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  function open(id, { replace = false } = {}) {
    setUrlGameId(id, replace)
    setGameId(id)
    setNotice('')
  }

  function handleLogin(nextUser) {
    saveUser(nextUser)
    setUser(nextUser)
  }

  function handleLogout() {
    clearUser()
    setUser(null)
    setUrlGameId(null, true)
    setGameId(null)
    setNotice('')
  }

  if (!user) return <LoginPage onLogin={handleLogin} />

  if (!gameId) {
    return (
      <GamesPage
        user={user}
        notice={notice}
        onOpen={(id) => open(id)}
        onNewGame={() => open(createGameId())}
        onLogout={handleLogout}
      />
    )
  }

  return (
    <GamePage
      key={`${user.id}:${gameId}`}
      user={user}
      gameId={gameId}
      onBack={() => open(null)}
      onNewGame={() => open(createGameId())}
      onLogout={handleLogout}
      onForbidden={() => {
        setUrlGameId(null, true)
        setGameId(null)
        setNotice('那局棋不是你的，打不开。')
      }}
    />
  )
}
