import { useEffect, useMemo, useRef, useState } from 'react'
import { Chess } from 'chess.js'
import BoardPanel from '../components/BoardPanel.jsx'
import ChatPanel from '../components/ChatPanel.jsx'
import MoveRecord from '../components/MoveRecord.jsx'
import UserBar from '../components/UserBar.jsx'
import { PIECE_IMAGES } from '../lib/pieces.js'
import { userHeaders } from '../lib/session.js'
import {
  ROOT_ID,
  addNode,
  getActiveNodes,
  getUndoTargetId,
  getWithdrawnNodes,
  loadState,
  makeNodeId,
  normalizeState
} from '../lib/gameTree.js'

// 本机兜底存档按「人 + 对局」分开，两个人在同一台设备上用也不会串
const localStateKey = (userId, gameId) => `chess-ai-talk-state-v2:${userId}:${gameId}`
const MODEL_STORAGE_KEY = 'chess-ai-talk-model'
const MODEL_OPTIONS = ['openai/gpt-oss-120b', 'gemini-3-flash-preview']
// 走棋难度：初/中 = 模型走棋前想多久；只管走棋，对话不受影响
const DIFFICULTY_STORAGE_KEY = 'chess-ai-talk-difficulty'
const DIFFICULTY_OPTIONS = ['easy', 'medium']
const MODEL_LABELS = {
  'openai/gpt-oss-120b': 'GPT-OSS 120B',
  'gemini-3-flash-preview': 'Gemini 3 Flash'
}
function serializeMoves(moves) {
  return moves.map((move) => ({
    from: move.from,
    to: move.to,
    piece: move.piece,
    color: move.color,
    captured: move.captured || null,
    promotion: move.promotion || '',
    flags: move.flags,
    san: move.san,
    uci: `${move.from}${move.to}${move.promotion || ''}`
  }))
}

function newStep({ parentId, move, fenBefore, fenAfter, ply, privateNote, source }) {
  return {
    id: makeNodeId(),
    parentId,
    children: [],
    ply,
    moveNumber: Math.ceil(ply / 2),
    color: move.color,
    from: move.from,
    to: move.to,
    promotion: move.promotion || '',
    san: move.san,
    uci: `${move.from}${move.to}${move.promotion || ''}`,
    fenBefore,
    fenAfter,
    privateNote,
    source,
    legalMoves: [],
    qa: [],
    createdAt: Date.now()
  }
}

// 一局棋的页面。换一局时由外层用 key 整个重建，所以这里的 gameId 不会变。
export default function GamePage({ user, gameId, onBack, onNewGame, onLogout, onForbidden }) {
  const storageKey = localStateKey(user.id, gameId)
  const [state, setState] = useState(() => loadState(storageKey))
  const [cloudReady, setCloudReady] = useState(false)
  const savedJsonRef = useRef(null) // 云端现在那份的内容，用来判断要不要再存
  const [selectedSquare, setSelectedSquare] = useState(null)
  const [dragSource, setDragSource] = useState(null)
  const [promotion, setPromotion] = useState(null)
  const [thinking, setThinking] = useState(false)
  const [sending, setSending] = useState(false)
  const [mode, setMode] = useState('unknown')
  const [model, setModel] = useState(() => {
    const saved = localStorage.getItem(MODEL_STORAGE_KEY)
    return MODEL_OPTIONS.includes(saved) ? saved : MODEL_OPTIONS[0]
  })
  const [availableModels, setAvailableModels] = useState(MODEL_OPTIONS)
  const [difficulty, setDifficulty] = useState(() => {
    const saved = localStorage.getItem(DIFFICULTY_STORAGE_KEY)
    // 以前存过的「难」已取消，回到「中」
    return DIFFICULTY_OPTIONS.includes(saved) ? saved : 'medium'
  })
  const [error, setError] = useState('')
  const [notice, setNotice] = useState(null)

  const currentNode = state.nodes[state.currentId]
  const game = useMemo(() => new Chess(currentNode.fenAfter), [currentNode.fenAfter])
  const gameOver = game.isGameOver()
  const activeNodes = useMemo(() => getActiveNodes(state), [state])
  const withdrawnNodes = useMemo(() => getWithdrawnNodes(state), [state])

  const lastMove = currentNode.id === ROOT_ID
    ? null
    : { from: currentNode.from, to: currentNode.to }

  const moveSource = dragSource || selectedSquare
  const legalTargets = useMemo(() => {
    if (!moveSource || gameOver) return []
    const g = new Chess(currentNode.fenAfter)
    return [...new Set(g.moves({ square: moveSource, verbose: true }).map((m) => m.to))]
  }, [moveSource, currentNode.fenAfter, gameOver])

  useEffect(() => {
    localStorage.setItem(storageKey, JSON.stringify(state))
  }, [state, storageKey])

  useEffect(() => {
    let cancelled = false
    setCloudReady(false)

    fetch(`/api/game/${encodeURIComponent(gameId)}`, { headers: userHeaders(user) })
      .then(async (response) => {
        if (response.status === 404) return null
        if (response.status === 403 || response.status === 401) {
          // 不是自己的对局：不读、不存，回到对局列表
          cancelled = true
          onForbidden()
          return null
        }
        if (!response.ok) throw new Error('读取云端对局失败')
        const data = await response.json()
        return data.state
      })
      .then((remoteState) => {
        if (cancelled) return
        const normalized = remoteState ? normalizeState(remoteState) : null
        if (normalized) {
          savedJsonRef.current = JSON.stringify(normalized)
          setState(normalized)
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setCloudReady(true)
      })

    return () => {
      cancelled = true
    }
  }, [gameId, user]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!cloudReady) return undefined
    // 内容和云端那份一样就不存：只是打开看看，不该把「最后更新」时间改掉（对局列表按它排序）
    const json = JSON.stringify(state)
    if (json === savedJsonRef.current) return undefined
    const timer = setTimeout(() => {
      fetch('/api/game', {
        method: 'POST',
        headers: userHeaders(user, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ id: gameId, state })
      })
        .then((response) => {
          if (response.ok) savedJsonRef.current = json
        })
        .catch(() => {})
    }, 400)
    return () => clearTimeout(timer)
  }, [state, gameId, cloudReady, user])

  useEffect(() => {
    fetch('/api/health')
      .then((response) => response.json())
      .then((data) => {
        setMode(data.mode || 'unknown')
        if (Array.isArray(data.models) && data.models.length > 0) {
          setAvailableModels(data.models)
          if (!data.models.includes(model)) setModel(data.models[0])
        }
      })
      .catch(() => setMode('offline'))
  }, [])

  useEffect(() => {
    localStorage.setItem(MODEL_STORAGE_KEY, model)
  }, [model])

  useEffect(() => {
    localStorage.setItem(DIFFICULTY_STORAGE_KEY, difficulty)
  }, [difficulty])

  function canDragPiece(piece) {
    if (!piece || thinking || gameOver) return false
    if (!String(piece.pieceType || '').startsWith('w')) return false
    return game.turn() === 'w'
  }

  function tryUserMove(from, to, promotionChoice) {
    if (thinking || gameOver) return false
    const g = new Chess(currentNode.fenAfter)
    if (g.turn() !== 'w') return false

    const legal = g.moves({ verbose: true }).filter((m) => m.from === from && m.to === to)
    if (legal.length === 0) return false

    if (legal.some((m) => m.promotion) && !promotionChoice) {
      setPromotion({
        from,
        to,
        options: [...new Set(legal.map((m) => m.promotion).filter(Boolean))]
      })
      return true
    }

    const result = g.move({ from, to, promotion: promotionChoice || undefined })
    if (!result) return false

    const fenBefore = currentNode.fenAfter
    const userNode = newStep({
      parentId: currentNode.id,
      move: result,
      fenBefore,
      fenAfter: g.fen(),
      ply: currentNode.ply + 1,
      source: 'user'
    })
    userNode.legalMoves = serializeMoves(legal)
    const nextState = addNode(state, userNode)

    setState(nextState)
    setSelectedSquare(null)
    setDragSource(null)
    runAI(nextState)
    return true
  }

  async function runAI(baseState) {
    const baseNode = baseState.nodes[baseState.currentId]
    const g = new Chess(baseNode.fenAfter)
    if (g.isGameOver()) return

    const legal = serializeMoves(g.moves({ verbose: true }))
    if (legal.length === 0) return

    setThinking(true)
    setError('')
    let response

    try {
      const history = getActiveNodes(baseState).map((node) => node.san).slice(-8)
      const responseRaw = await fetch('/api/move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fen: baseNode.fenAfter,
          legalMoves: legal,
          history,
          model,
          difficulty
        })
      })
      const data = await responseRaw.json()
      if (!responseRaw.ok) throw new Error(data.error || '走子服务出错')
      response = data
      if (data.switchNotice) {
        setModel(data.switchNotice.to)
        setNotice({ type: 'switched', ...data.switchNotice, context: 'move' })
      }
      if (data.quotaNotice) {
        setNotice({ type: 'quota', ...data.quotaNotice, context: 'move' })
        setThinking(false)
        return
      }
      if (!data.move) {
        setError(`AI 没能给出合法着法：${data.error || '请重试'}。棋局先停在这里。`)
        setThinking(false)
        return
      }
    } catch (err) {
      setError(`AI 调用失败：${err.message}。棋局先停在这里，可以点「重试 AI」。`)
      setThinking(false)
      return
    }

    const chosen =
      legal.find((m) => m.uci === response.move) ||
      legal.find((m) => m.san === response.move)

    if (!chosen) {
      setError('AI 给出的着法不在合法清单里，棋局先停在这里。')
      setThinking(false)
      return
    }

    const result = g.move({
      from: chosen.from,
      to: chosen.to,
      promotion: chosen.promotion || undefined
    })

    if (result) {
      const aiNode = newStep({
        parentId: baseNode.id,
        move: result,
        fenBefore: baseNode.fenAfter,
        fenAfter: g.fen(),
        ply: baseNode.ply + 1,
        privateNote: response.note || '',
        source: response.source || 'unknown'
      })
      aiNode.legalMoves = legal
      if (response.fallbackReason) aiNode.fallbackReason = response.fallbackReason

      setState((prev) => {
        if (prev.currentId !== baseNode.id) return prev
        return addNode(prev, aiNode)
      })
    }

    setThinking(false)
  }

  function handleSquareClick({ square, piece }) {
    if (thinking || gameOver || game.turn() !== 'w') return

    if (!selectedSquare) {
      if (piece && canDragPiece(piece)) {
        const moves = game.moves({ square, verbose: true })
        if (moves.length > 0) setSelectedSquare(square)
      }
      return
    }

    if (square === selectedSquare) {
      setSelectedSquare(null)
      return
    }

    const moved = tryUserMove(selectedSquare, square)
    if (!moved) {
      if (piece && canDragPiece(piece)) setSelectedSquare(square)
      else setSelectedSquare(null)
    }
  }

  function handlePieceDrop({ sourceSquare, targetSquare }) {
    return tryUserMove(sourceSquare, targetSquare)
  }

  function handleUndo() {
    if (thinking || sending) return
    const target = getUndoTargetId(state)
    if (!target) return
    setState((prev) => ({ ...prev, currentId: target }))
    setSelectedSquare(null)
    setDragSource(null)
    setError('')
  }

  function handleNewGame() {
    if (thinking || sending) return
    onNewGame()
  }

  async function handleSend(question) {
    const userMessage = {
      id: makeNodeId(),
      role: 'user',
      text: question,
      time: Date.now()
    }

    const compactStep = (node) => ({
      moveNumber: node.moveNumber,
      color: node.color,
      san: node.san,
      fenBefore: node.fenBefore || '',
      privateNote: node.privateNote || ''
    })

    setState((prev) => ({ ...prev, messages: [...prev.messages, userMessage] }))
    setSending(true)

    let answer = ''
    let source = 'error'
    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question,
          currentFen: currentNode.fenAfter,
          activeLine: activeNodes.map((node) => node.san),
          steps: activeNodes.map(compactStep),
          withdrawnSteps: withdrawnNodes.map(compactStep),
          history: state.messages.filter((message) => message.role === 'user').slice(-6).map((message) => message.text),
          model
        })
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || '对话服务出错')
      if (data.switchNotice) {
        setModel(data.switchNotice.to)
        setNotice({ type: 'switched', ...data.switchNotice, context: 'chat' })
      }
      if (data.quotaNotice) {
        setNotice({ type: 'quota', ...data.quotaNotice, context: 'chat' })
        setSending(false)
        return
      }
      if (!data.answer) {
        setError(`AI 没能回答：${data.error || '请重试'}。`)
        setSending(false)
        return
      }
      answer = data.answer
      source = data.source
    } catch (err) {
      setError(`AI 调用失败：${err.message}。`)
      setSending(false)
      return
    }

    const aiMessage = {
      id: makeNodeId(),
      role: 'ai',
      text: answer,
      source,
      time: Date.now()
    }

    setState((prev) => ({ ...prev, messages: [...prev.messages, aiMessage] }))
    setSending(false)
  }

  const needsAI = !thinking && !gameOver && game.turn() === 'b'

  let statusText = '轮到你走'
  if (thinking) statusText = '黑方正在思考…'
  else if (needsAI) statusText = '黑方暂停：额度用完或出错了，点「重试 AI」'
  else if (game.isCheckmate()) statusText = game.turn() === 'w' ? '你被将死了' : '你将死了 AI'
  else if (game.isStalemate()) statusText = '逼和，棋局结束'
  else if (game.isDraw()) statusText = '和棋'
  else if (game.inCheck()) statusText = game.turn() === 'w' ? '你被将军' : 'AI 被将军'

  return (
    <main className="app-shell">
      <header className="topbar">
        <div>
          <button type="button" className="back-link" onClick={onBack}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M19 12H5" /><path d="m11 18-6-6 6-6" /></svg>
            我的对局
          </button>
          <h1>国际象棋 · 边下边聊</h1>
          <p>你执白先走，AI 执黑。一边下棋，一边讨论。</p>
        </div>
        <div className="top-actions">
          {needsAI && (
            <button type="button" className="primary" onClick={() => runAI(state)} disabled={sending}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 5v6h-6" /></svg>
              重试 AI
            </button>
          )}
          <button type="button" onClick={handleUndo} disabled={thinking || sending || activeNodes.length === 0}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></svg>
            悔棋
          </button>
          <button type="button" onClick={handleNewGame} disabled={thinking || sending}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 5v14" /><path d="M5 12h14" /></svg>
            新局
          </button>
          <span className="topbar-divider" aria-hidden="true" />
          <UserBar user={user} onLogout={onLogout} />
        </div>
      </header>

      {error && <div className="error-banner">{error}</div>}
      {mode === 'offline' && (
        <div className="error-banner">后台没连上。先运行 npm run dev 或 npm start。</div>
      )}

      <div className="layout">
        <section className="board-panel">
          <div className={`board-status ${needsAI && !thinking ? 'warn' : ''}`}>
            <span className={`status-dot ${thinking ? 'busy' : ''}`} />
            <strong>{statusText}</strong>
            {mode === 'mock' && <span className="demo-badge">演示模式</span>}
          </div>
          <div className="board-coords">
            <div className="rank-labels" aria-hidden="true">
              {['8', '7', '6', '5', '4', '3', '2', '1'].map((rank) => <span key={rank}>{rank}</span>)}
            </div>
            <div className="board-frame">
              <BoardPanel
                fen={currentNode.fenAfter}
                lastMove={lastMove}
                selectedSquare={selectedSquare}
                legalTargets={legalTargets}
                onSquareClick={handleSquareClick}
                onPieceDrop={handlePieceDrop}
                onDragStart={setDragSource}
                onDragCancel={() => setDragSource(null)}
                canDrag={canDragPiece}
                disabled={thinking || gameOver || game.turn() !== 'w'}
              />
            </div>
            <div />
            <div className="file-labels" aria-hidden="true">
              {['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((file) => <span key={file}>{file}</span>)}
            </div>
          </div>
          <p className="board-hint">
            点击棋子看它可以走到哪几个点；也可以直接拖动。
          </p>
        </section>

        <ChatPanel
          messages={state.messages}
          onSend={handleSend}
          sending={sending}
          mode={mode}
          model={model}
          modelLabels={MODEL_LABELS}
          availableModels={availableModels}
          onModelChange={setModel}
          difficulty={difficulty}
          onDifficultyChange={setDifficulty}
          difficultyLocked={thinking}
        />

        <MoveRecord activeNodes={activeNodes} withdrawnNodes={withdrawnNodes} />
      </div>

      {promotion && (
        <div className="modal-backdrop" onClick={() => setPromotion(null)}>
          <div className="modal" onClick={(event) => event.stopPropagation()}>
            <h3>升变</h3>
            <p>这个兵到底线了，想变成什么棋子？</p>
            <div className="promotion-options">
              {promotion.options.map((piece) => (
                <button
                  key={piece}
                  type="button"
                  onClick={() => {
                    const choice = { from: promotion.from, to: promotion.to }
                    setPromotion(null)
                    tryUserMove(choice.from, choice.to, piece)
                  }}
                >
                  {PIECE_IMAGES[`w${piece.toUpperCase()}`] && (
                    <img src={PIECE_IMAGES[`w${piece.toUpperCase()}`]} alt="" />
                  )}
                  {{ q: '后', r: '车', b: '象', n: '马' }[piece] || piece}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {notice && (
        <div className="modal-backdrop">
          <div className="modal notice-modal">
            <h3>{notice.type === 'switched' ? '模型已自动切换' : '模型都暂时用不了'}</h3>
            <p>
              {notice.type === 'switched'
                ? `${MODEL_LABELS[notice.from] || notice.from} ${notice.reason === 'empty' ? '这次没有给出结果' : notice.reason === 'busy' ? '服务方这会儿太忙' : '额度用完或暂时限流'}，已自动切换到 ${MODEL_LABELS[notice.to] || notice.to}。${notice.context === 'chat' ? '刚才的问题已用新模型重新回答。' : '刚才那步已用新模型重新计算。'}`
                : '两个模型都没额度、在限流或服务方太忙。这次没有代替你走棋，也没有编造回答；限流一般等一分钟就好，之后点「重试 AI」或重新提问。'}
            </p>
            <button type="button" onClick={() => setNotice(null)}>确定</button>
          </div>
        </div>
      )}
    </main>
  )
}
