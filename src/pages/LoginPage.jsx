import { useState } from 'react'
import { PIECE_IMAGES } from '../lib/pieces.js'

// 登录：只输名字。认哪些名字由后台 server/users.js 决定。
export default function LoginPage({ onLogin }) {
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event) {
    event.preventDefault()
    if (!name.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name })
      })
      const data = await response.json().catch(() => ({}))
      if (response.status === 404) setError('没有这个用户，检查一下名字')
      else if (!response.ok || !data.user) setError('后台没连上，稍后再试')
      else onLogin(data.user)
    } catch {
      setError('后台没连上，稍后再试')
    }
    setBusy(false)
  }

  return (
    <main className="login-page">
      <form className="login-card" onSubmit={submit}>
        <div className="login-pieces" aria-hidden="true">
          <img src={PIECE_IMAGES.wP} alt="" />
          <img src={PIECE_IMAGES.wN} alt="" />
          <img src={PIECE_IMAGES.wK} alt="" className="login-king" />
          <img src={PIECE_IMAGES.bN} alt="" />
          <img src={PIECE_IMAGES.bP} alt="" />
        </div>

        <div className="login-title">
          <h1>国际象棋 · 边下边聊</h1>
          <p>输入名字进入，你的棋局只存在你自己名下。</p>
        </div>

        <div className="field">
          <label htmlFor="login-name">你的名字</label>
          <input
            id="login-name"
            type="text"
            autoComplete="off"
            autoFocus
            placeholder="输入名字"
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              if (error) setError('')
            }}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? 'login-error' : undefined}
          />
          {error && (
            <p className="field-error" id="login-error" role="alert">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5" /><path d="M12 16.5h.01" /></svg>
              {error}
            </p>
          )}
        </div>

        <button type="submit" className="primary login-submit" disabled={busy || !name.trim()}>
          进入
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></svg>
        </button>
      </form>
    </main>
  )
}
