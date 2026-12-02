import { useEffect, useMemo, useState } from 'react'
import { Chess } from 'chess.js'
import BoardPanel from './components/BoardPanel.jsx'
import ChatPanel from './components/ChatPanel.jsx'
import {
  ROOT_ID,
  addNode,
  buildActiveGame,
  createInitialState,
  getActiveNodes,
  getUndoTargetId,
  getWithdrawnNodes,
  isNodeActive,
  loadState,
  makeNodeId,
  normalizeState,
  stepLabel
} from './lib/gameTree.js'

const STORAGE_KEY = 'chess-ai-talk-state-v1'
const GAME_STORAGE_KEY = 'chess-ai-talk-game-id'
const MODEL_STORAGE_KEY = 'chess-ai-talk-model'
const MODEL_OPTIONS = ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b']
const MODEL_LABELS = {
  'openai/gpt-oss-120b': 'GPT-OSS 120B',
  'qwen/qwen3.8-27b': 'Qwen 3.8 27B'
}
const CLOUD_LABELS = {
  loading: '读取云端…',
  saving: '正在保存…',
  saved: '已保存到云端',
  new: '新对局，等待第一步',
  offline: '云端未连接，暂存在本机'
}

function createGameId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return `g_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

function readUrlGameId() {
  const value = new URLSearchParams(window.location.search).get('game')
  return value && /^[A-Za-z0-9_-]{6,64}$/.test(value) ? value : null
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

export default function App() {
  const [gameId, setGameId] = useState(
    () => readUrlGameId() || localStorage.getItem(GAME_STORAGE_KEY) || createGameId()
  )
  const [state, setState] = useState(() => (readUrlGameId() ? createInitialState() : loadState(STORAGE_KEY)))
  const [cloudReady, setCloudReady] = useState(false)
  const [cloudStatus, setCloudStatus] = useState('loading')
  const [copied, setCopied] = useState(false)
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
  const [error, setError] = useState('')
  const [notice, setNotice] = useState(null)

  const currentNode = state.nodes[state.currentId]
  const game = useMemo(() => new Chess(currentNode.fenAfter), [currentNode.fenAfter])
  const gameOver = game.isGameOver()
  const activeNodes = useMemo(() => getActiveNodes(state), [state])
  const withdrawnNodes = useMemo(() => getWithdrawnNodes(state), [state])

  const focusNode = state.focusId ? state.nodes[state.focusId] : null
  const focusStep = focusNode
    ? {
        ...focusNode,
        status: isNodeActive(state, focusNode.id) ? 'active' : 'withdrawn'
      }
    : null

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
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  }, [state])

  useEffect(() => {
    localStorage.setItem(GAME_STORAGE_KEY, gameId)
    const url = new URL(window.location.href)
    url.searchParams.set('game', gameId)
    window.history.replaceState({}, '', url.toString())

    let cancelled = false
    setCloudReady(false)
    setCloudStatus('loading')

    fetch(`/api/game/${encodeURIComponent(gameId)}`)
      .then(async (response) => {
        if (response.status === 404) return null
        if (!response.ok) throw new Error('读取云端对局失败')
        const data = await response.json()
        return data.state
      })
      .then((remoteState) => {
        if (cancelled) return
        const normalized = remoteState ? normalizeState(remoteState) : null
        if (normalized) setState(normalized)
        setCloudStatus(normalized ? 'saved' : 'new')
      })
      .catch(() => {
        if (!cancelled) setCloudStatus('offline')
      })
      .finally(() => {
        if (!cancelled) setCloudReady(true)
      })

    return () => {
      cancelled = true
    }
  }, [gameId])

  useEffect(() => {
    if (!cloudReady) return undefined
    setCloudStatus('saving')
    const timer = setTimeout(async () => {
      try {
        const response = await fetch('/api/game', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: gameId, state })
        })
        if (!response.ok) throw new Error('保存失败')
        setCloudStatus('saved')
      } catch {
        setCloudStatus('offline')
      }
    }, 400)
    return () => clearTimeout(timer)
  }, [state, gameId, cloudReady])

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
          model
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
    setGameId(createGameId())
    setState(createInitialState())
    setCloudReady(false)
    setCloudStatus('loading')
    setSelectedSquare(null)
    setDragSource(null)
    setPromotion(null)
    setError('')
  }

  async function handleCopyLink() {
    const url = new URL(window.location.href)
    url.searchParams.set('game', gameId)
    try {
      await navigator.clipboard.writeText(url.toString())
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch {
      setError('复制失败，请手动复制地址栏里的链接。')
    }
  }

  function handleExport() {
    const pgn = buildActiveGame(Chess, state).pgn()
    const blob = new Blob([pgn], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'chess-game.pgn'
    link.click()
    URL.revokeObjectURL(url)
  }

  async function handleSend(question) {
    const targetId = state.focusId || state.currentId
    const targetNode = state.nodes[targetId] || currentNode
    const userMessage = {
      id: makeNodeId(),
      role: 'user',
      text: question,
      focusId: targetId,
      time: Date.now()
    }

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
          focusStep: targetNode.id === ROOT_ID
            ? null
            : {
                ...targetNode,
                status: isNodeActive(state, targetId) ? 'active' : 'withdrawn'
              },
          currentFen: currentNode.fenAfter,
          activeLine: activeNodes.map((node) => node.san),
          withdrawn: withdrawnNodes.map((node) => `第 ${node.moveNumber} 回合 ${node.san}（已撤回）`),
          history: state.messages.slice(-8).map((message) => ({
            role: message.role,
            text: message.text
          })),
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
      focusId: targetId,
      source,
      time: Date.now()
    }

    setState((prev) => {
      const prevNode = prev.nodes[targetId]
      const qa = prevNode
        ? [...(prevNode.qa || []), { question, answer }]
        : []
      return {
        ...prev,
        messages: [...prev.messages, aiMessage],
        nodes: prevNode ? { ...prev.nodes, [targetId]: { ...prevNode, qa } } : prev.nodes
      }
    })
    setSending(false)
  }

  const needsAI = !thinking && !gameOver && game.turn() === 'b'

  let statusText = '轮到你走'
  if (thinking) statusText = 'AI 正在思考…'
  else if (needsAI) statusText = 'AI 暂停：额度用完或出错了，点「重试 AI」'
  else if (game.isCheckmate()) statusText = game.turn() === 'w' ? '你被将死了' : '你将死了 AI'
  else if (game.isStalemate()) statusText = '逼和，棋局结束'
  else if (game.isDraw()) statusText = '和棋'
  else if (game.inCheck()) statusText = game.turn() === 'w' ? '你被将军' : 'AI 被将军'

  return (
    <main className="app-shell">
      <header className="topbar">
        <div>
          <h1>国际象棋 · 边下边聊</h1>
          <p>你执白先走，AI 执黑。想问哪一步，就点哪一步。</p>
        </div>
        <div className="top-actions">
          <span className={`cloud-state cloud-${cloudStatus}`}>{CLOUD_LABELS[cloudStatus]}</span>
          {needsAI && (
            <button type="button" onClick={() => runAI(state)} disabled={sending}>
              重试 AI
            </button>
          )}
          <button type="button" onClick={handleUndo} disabled={thinking || sending || activeNodes.length === 0}>
            悔棋
          </button>
          <button type="button" onClick={handleNewGame} disabled={thinking || sending}>
            新局
          </button>
          <button type="button" onClick={handleCopyLink}>
            {copied ? '链接已复制' : '复制对局链接'}
          </button>
          <button type="button" onClick={handleExport}>
            导出棋谱
          </button>
        </div>
      </header>

      {error && <div className="error-banner">{error}</div>}
      {mode === 'offline' && (
        <div className="error-banner">后台没连上。先运行 npm run dev 或 npm start。</div>
      )}

      <div className="layout">
        <section className="board-panel">
          <div className="board-status">
            <span className={`status-dot ${thinking ? 'busy' : ''}`} />
            <strong>{statusText}</strong>
            {mode === 'mock' && <span className="demo-badge">演示模式</span>}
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
          <p className="board-hint">
            {focusStep
              ? `当前讨论：${stepLabel(focusStep)}`
              : '点击棋子看它可以走到哪几个点；也可以直接拖动。'}
          </p>
        </section>

        <ChatPanel
          messages={state.messages}
          focusStep={focusStep}
          activeNodes={activeNodes}
          withdrawnNodes={withdrawnNodes}
          onFocus={(id) => setState((prev) => ({ ...prev, focusId: id }))}
          onSend={handleSend}
          sending={sending}
          mode={mode}
          model={model}
          availableModels={availableModels}
          onModelChange={setModel}
        />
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
                  {{ q: '后', r: '车', b: '象', n: '马' }[piece] || piece}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {notice && (
        <div className="modal-backdrop" onClick={() => setNotice(null)}>
          <div className="modal notice-modal" onClick={(event) => event.stopPropagation()}>
            <h3>{notice.type === 'switched' ? '模型已自动切换' : '两个模型都暂时不可用'}</h3>
            <p>
              {notice.type === 'switched'
                ? `${MODEL_LABELS[notice.from] || notice.from} 额度用完或暂时限流，已自动切换到 ${MODEL_LABELS[notice.to] || notice.to}。${notice.context === 'chat' ? '刚才的问题已用新模型重新回答。' : '刚才那步已用新模型重新计算。'}`
                : '两个模型都没额度或都在限流。这次没有代替你走棋，也没有编造回答；请检查 Groq 账号额度，恢复后点「重试 AI」或重新提问。'}
            </p>
            <button type="button" onClick={() => setNotice(null)}>知道了</button>
          </div>
        </div>
      )}
    </main>
  )
}
