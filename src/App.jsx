import { useEffect, useState } from 'react'
import ClassicsPage from './pages/ClassicsPage.jsx'
import GamePage from './pages/GamePage.jsx'
import GamesPage from './pages/GamesPage.jsx'
import LoginPage from './pages/LoginPage.jsx'
import { clearUser, loadUser, saveUser } from './lib/session.js'

// 对局和经典棋谱各有独立地址，支持刷新和浏览器返回。

function createGameId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return `g_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

function readRoute() {
  const params = new URLSearchParams(window.location.search)
  const game = params.get('game')
  const classic = params.get('classic')
  if (classic != null) return { classic }
  if (game && /^[A-Za-z0-9_-]{6,64}$/.test(game)) return { game }
  return {}
}

function setRouteUrl(route, replace = false) {
  const url = new URL(window.location.href)
  url.searchParams.delete('game')
  url.searchParams.delete('classic')
  if (route.game) url.searchParams.set('game', route.game)
  if (route.classic) url.searchParams.set('classic', route.classic)
  window.history[replace ? 'replaceState' : 'pushState']({}, '', url.toString())
}

export default function App() {
  const [user, setUser] = useState(loadUser)
  const [route, setRoute] = useState(readRoute)
  const gameId = route.game
  const [notice, setNotice] = useState('')

  useEffect(() => {
    const onPopState = () => setRoute(readRoute())
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  function open(next, { replace = false } = {}) {
    setRouteUrl(next, replace)
    setRoute(next)
    setNotice('')
  }

  function handleLogin(nextUser) {
    saveUser(nextUser)
    setUser(nextUser)
  }

  function handleLogout() {
    clearUser()
    setUser(null)
    open({}, { replace: true })
  }

  if (!user) return <LoginPage onLogin={handleLogin} />

  if (route.classic != null) {
    return <ClassicsPage id={route.classic} user={user} onOpen={(classic) => open({ classic })}
      onBack={() => open({})} onLogout={handleLogout} />
  }

  if (!gameId) {
    return (
      <GamesPage
        user={user}
        notice={notice}
        onOpen={(game) => open({ game })}
        onClassics={() => open({ classic: 'list' })}
        onNewGame={() => open({ game: createGameId() })}
        onLogout={handleLogout}
      />
    )
  }

  return (
    <GamePage
      key={`${user.id}:${gameId}`}
      user={user}
      gameId={gameId}
      onBack={() => open({})}
      onClassic={(classic) => open({ classic })}
      onNewGame={() => open({ game: createGameId() })}
      onLogout={handleLogout}
      onForbidden={() => {
        open({}, { replace: true })
        setNotice('那局棋不是你的，打不开。')
      }}
    />
  )
}
