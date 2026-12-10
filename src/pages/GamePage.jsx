import { useEffect, useMemo, useRef, useState } from 'react'
import { Chess } from 'chess.js'
import { BoardFrame } from '../components/BoardPanel.jsx'
import ChatPanel from '../components/ChatPanel.jsx'
import MoveRecord from '../components/MoveRecord.jsx'
import UserBar from '../components/UserBar.jsx'
import { MoveHint, PromotionChoice } from '../components/TeachingPanels.jsx'
import { useTeachingModels } from '../lib/useTeachingModels.js'
import { useGameTeaching } from '../lib/useGameTeaching.js'
import { matchingClassic } from '../lib/classics.js'
import { describeBlackCapture, playUci } from '../lib/chessAnalysis.js'
import { calculateMove } from '../lib/stockfish.js'
import { userHeaders } from '../lib/session.js'
import { chatTimeline, createRoundLesson } from '../lib/roundLessons.js'
import { gameStorageKey } from '../lib/gameStorage.js'
import {
  ROOT_ID,
  addNode,
  buildGameAt,
  getActiveNodes,
  getUndoTargetId,
  getWithdrawnNodes,
  loadState,
  makeNodeId,
  normalizeState
} from '../lib/gameTree.js'

// 云端读不到时，隔多久再读一次
const CLOUD_RETRY_MS = 15_000

function readLocalMeta(key) {
  try {
    const meta = JSON.parse(localStorage.getItem(key) || 'null')
    if (meta && typeof meta.changedAt === 'number') return { dirty: Boolean(meta.dirty), changedAt: meta.changedAt }
  } catch {
    // 读坏了就当本机没有没传的改动
  }
  return { dirty: false, changedAt: 0 }
}

function writeLocalMeta(key, meta) {
  localStorage.setItem(key, JSON.stringify(meta))
}
// 棋力偏好沿用现有浏览器设置。
const DIFFICULTY_STORAGE_KEY = 'chess-ai-talk-difficulty'
const DIFFICULTY_OPTIONS = ['easy', 'medium']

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
export default function GamePage({ user, gameId, onBack, onNewGame, onLogout, onForbidden, onClassic }) {
  const storageKey = gameStorageKey(user.id, gameId)
  const metaKey = `${storageKey}:meta`
  const [state, setState] = useState(() => loadState(storageKey))
  const [cloudReady, setCloudReady] = useState(false)
  const [cloudChecked, setCloudChecked] = useState(false)
  const savedJsonRef = useRef(null) // 云端现在那份的内容，用来判断要不要再存
  const localJsonRef = useRef(null) // 本机现在那份的内容，用来判断这次是不是真改了
  const saveChainRef = useRef(Promise.resolve()) // 云端保存排队按顺序发，旧的不会后到把新的盖掉
  const pendingSaveRef = useRef(null) // 等着发、还没发出去的那次保存
  const [selectedSquare, setSelectedSquare] = useState(null)
  const [dragSource, setDragSource] = useState(null)
  const [promotion, setPromotion] = useState(null)
  const [engineStatus, setEngineStatus] = useState(null)
  const [engineRetry, setEngineRetry] = useState(0)
  const engineRunRef = useRef(null)
  const [freshId, setFreshId] = useState(null)
  const models = useTeachingModels()
  const { mode, model, fallbackModels } = models
  const engineLessonModel = useRef(null)
  engineLessonModel.current = mode === 'mock' || mode === 'offline' ? null : model
  const [difficulty, setDifficulty] = useState(() => {
    const saved = localStorage.getItem(DIFFICULTY_STORAGE_KEY)
    // 以前存过的「难」已取消，回到「中」
    return DIFFICULTY_OPTIONS.includes(saved) ? saved : 'medium'
  })
  const currentNode = state.nodes[state.currentId]
  // 带完整历史的对局，才判得出「三次重复」
  const game = useMemo(
    () => buildGameAt(Chess, state.nodes, state.currentId),
    [state.nodes, state.currentId]
  )
  const blackCapture = useMemo(() => {
    if (currentNode.color !== 'b' || !currentNode.san?.includes('x')) return ''
    return describeBlackCapture(game.history({ verbose: true }).at(-1))
  }, [game, currentNode.color, currentNode.san])
  const gameOver = game.isGameOver()
  const needsEngine = !gameOver && game.turn() === 'b'
  const engineFailure = engineStatus?.position === currentNode.id && engineStatus.failed
  const thinking = cloudChecked && needsEngine && !engineFailure
  const boardDisabled = !cloudChecked || gameOver || needsEngine || Boolean(promotion)
  const activeNodes = useMemo(() => getActiveNodes(state), [state.nodes, state.currentId])
  const opening = matchingClassic(activeNodes)
  const withdrawnNodes = useMemo(() => getWithdrawnNodes(state), [state.nodes, state.currentId])
  const timeline = useMemo(() => chatTimeline(
    state.messages, [...activeNodes, ...withdrawnNodes].filter((node) => node.color === 'b')
  ), [state.messages, activeNodes, withdrawnNodes])
  const withdrawnIds = useMemo(() => new Set(withdrawnNodes.map((node) => node.id)), [withdrawnNodes])
  const teaching = useGameTeaching({ user, state, setState, activeNodes, withdrawnNodes, model, fallbackModels, mode, freshId, cloudChecked })


  const lastMove = currentNode.id === ROOT_ID
    ? null
    : { from: currentNode.from, to: currentNode.to }

  const moveSource = dragSource || selectedSquare
  const legalTargets = useMemo(() => {
    if (!moveSource || boardDisabled) return []
    const g = new Chess(currentNode.fenAfter)
    return [...new Set(g.moves({ square: moveSource, verbose: true }).map((m) => m.to))]
  }, [moveSource, currentNode.fenAfter, boardDisabled])

  // 本机存档。另记一笔：本机有没有还没传上云端的改动（dirty）、最后一次改是什么时候（changedAt），
  // 打开这局时拿它和云端那份比谁新（见 DESIGN.md 分支八）
  useEffect(() => {
    const json = JSON.stringify(state)
    localStorage.setItem(storageKey, json)
    if (localJsonRef.current === null || json === localJsonRef.current) {
      localJsonRef.current = json // 刚打开、内容没变：不动那笔记录
      return
    }
    localJsonRef.current = json
    writeLocalMeta(metaKey, { dirty: json !== savedJsonRef.current, changedAt: Date.now() })
  }, [state, storageKey, metaKey])

  // 读云端那份。读不到（断网、后台出错）就隔一会儿再读；读到之前不往云端存，免得拿本机旧档盖掉云端新档
  useEffect(() => {
    let cancelled = false
    let retryTimer = null
    setCloudReady(false)

    const load = () => {
      fetch(`/api/game/${encodeURIComponent(gameId)}`, {
        headers: userHeaders(user),
        signal: AbortSignal.timeout(5_000)
      })
        .then(async (response) => {
          if (response.status === 404) return { found: false }
          if (response.status === 403 || response.status === 401) {
            // 不是自己的对局：不读、不存，回到对局列表
            cancelled = true
            onForbidden()
            return null
          }
          if (!response.ok) throw new Error('读取云端对局失败')
          const data = await response.json()
          return { found: true, state: data.state, updatedAt: data.updatedAt }
        })
        .then((result) => {
          if (cancelled || !result) return
          const normalized = result.found ? normalizeState(result.state) : null
          if (normalized) {
            savedJsonRef.current = JSON.stringify(normalized)
            // 本机有还没传上去的改动，而且改得比云端那份晚：以本机为准，下面的自动保存会把它补传上去。
            // 否则以云端为准（比如在别的设备上接着下过）
            const meta = readLocalMeta(metaKey)
            const cloudTime = Date.parse(result.updatedAt || '') || 0
            if (!(meta.dirty && meta.changedAt > cloudTime)) setState(normalized)
          }
          setCloudReady(true)
          setCloudChecked(true)
        })
        .catch(() => {
          if (cancelled) return
          setCloudChecked(true)
          retryTimer = setTimeout(load, CLOUD_RETRY_MS)
        })
    }
    load()

    return () => {
      cancelled = true
      clearTimeout(retryTimer)
    }
  }, [gameId, user]) // eslint-disable-line react-hooks/exhaustive-deps

  function pushToCloud(snapshot, json) {
    saveChainRef.current = saveChainRef.current.then(() =>
      fetch('/api/game', {
        method: 'POST',
        headers: userHeaders(user, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ id: gameId, state: snapshot })
      })
        .then((response) => {
          if (!response.ok) return
          savedJsonRef.current = json
          // 传上去的就是本机现在这份：本机不再有没传的改动
          if (json === localJsonRef.current) {
            writeLocalMeta(metaKey, { ...readLocalMeta(metaKey), dirty: false })
          }
        })
        .catch(() => {})
    )
  }

  useEffect(() => {
    pendingSaveRef.current = null
    if (!cloudReady) return undefined
    // 内容和云端那份一样就不存：只是打开看看，不该把「最后更新」时间改掉（对局列表按它排序）
    const json = JSON.stringify(state)
    if (json === savedJsonRef.current) return undefined
    pendingSaveRef.current = { state, json }
    const timer = setTimeout(() => {
      pendingSaveRef.current = null
      pushToCloud(state, json)
    }, 400)
    return () => clearTimeout(timer)
  }, [state, gameId, cloudReady, user]) // eslint-disable-line react-hooks/exhaustive-deps

  // 离开这局时还有没发出去的保存，马上发：不然刚走的那步要等下次打开这局才补传，列表里也看不到
  useEffect(() => () => {
    const pending = pendingSaveRef.current
    if (pending) pushToCloud(pending.state, pending.json)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    localStorage.setItem(DIFFICULTY_STORAGE_KEY, difficulty)
  }, [difficulty])

  function canDragPiece(piece) {
    if (!piece || boardDisabled) return false
    if (!String(piece.pieceType || '').startsWith('w')) return false
    return game.turn() === 'w'
  }

  function tryUserMove(from, to, promotionChoice) {
    if (!cloudChecked || gameOver || needsEngine || (promotion && !promotionChoice)) return false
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
    teaching.clearHint()
    setState((previous) => previous.currentId === currentNode.id ? addNode(previous, userNode) : previous)
    setSelectedSquare(null)
    setDragSource(null)
    return true
  }

  useEffect(() => {
    if (!cloudChecked || !needsEngine) return
    const run = new AbortController()
    engineRunRef.current = run
    const position = currentNode.id
    const engineGame = buildGameAt(Chess, state.nodes, position)
    setEngineStatus({ position, failed: false })
    calculateMove(engineGame, difficulty, run.signal)
      .then((result) => {
        if (run.signal.aborted) return
        const legalMoves = serializeMoves(engineGame.moves({ verbose: true }))
        const move = playUci(engineGame, result.move)
        if (!move) throw new Error('引擎返回的着法不合法')
        const node = newStep({
          parentId: position,
          move,
          fenBefore: currentNode.fenAfter,
          fenAfter: engineGame.fen(),
          ply: currentNode.ply + 1,
          source: 'engine'
        })
        node.legalMoves = legalMoves
        node.engineLines = result.lines
        node.difficulty = difficulty
        const lesson = createRoundLesson(node, engineLessonModel.current)
        setFreshId(node.id)
        setState((previous) => {
          if (previous.currentId !== position) return previous
          return { ...addNode(previous, node), messages: [...previous.messages, lesson] }
        })
      })
      .catch(() => {
        if (!run.signal.aborted) setEngineStatus({ position, failed: true })
      })
    return () => {
      run.abort()
      if (engineRunRef.current === run) engineRunRef.current = null
    }
    // 同一局面计算期间切换棋力时，下一次计算才应用新设置。
  }, [cloudChecked, currentNode.id, currentNode.fenAfter, needsEngine, engineRetry])

  function handleSquareClick({ square, piece }) {
    if (boardDisabled) return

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
    const target = getUndoTargetId(state)
    if (!target) return
    engineRunRef.current?.abort()
    teaching.clearHint()
    setState((prev) => ({ ...prev, currentId: target }))
    setSelectedSquare(null)
    setDragSource(null)
    setPromotion(null)
    setEngineStatus(null)
  }

  let statusText = '轮到你走'
  if (!cloudChecked) statusText = '正在读取对局…'
  else if (thinking) statusText = '电脑正在计算…'
  else if (engineFailure && needsEngine) statusText = '电脑暂时没能走棋'
  else if (game.isCheckmate()) statusText = game.turn() === 'w' ? '你被将死了' : '你将死了电脑'
  else if (game.isStalemate()) statusText = '逼和，棋局结束'
  else if (game.isThreefoldRepetition()) statusText = '同一个局面出现了三次，和棋'
  else if (game.isInsufficientMaterial()) statusText = '双方剩下的子都将不死对方，和棋'
  else if (game.isDrawByFiftyMoves()) statusText = '连着 50 个回合没吃子、没动兵，和棋'
  else if (game.isDraw()) statusText = '和棋'
  else if (blackCapture && game.inCheck()) statusText = '你被将军'

  if (cloudChecked && blackCapture) statusText = `${blackCapture}，${statusText}`

  return (
    <main className="app-shell">
      <header className="topbar">
        <div>
          <button type="button" className="back-link" onClick={onBack}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M19 12H5" /><path d="m11 18-6-6 6-6" /></svg>
            我的对局
          </button>
          <h1>国际象棋 · 边下边聊</h1>
          <p>你执白，电脑执黑。边下棋，边看讲解。</p>
        </div>
        <div className="top-actions">
          {engineFailure && needsEngine && (
            <button type="button" className="primary" onClick={() => setEngineRetry((value) => value + 1)}>
              重试走棋
            </button>
          )}
          <button type="button" onClick={handleUndo} disabled={!cloudChecked || activeNodes.length === 0}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></svg>
            悔棋
          </button>
          <button type="button" onClick={onNewGame}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 5v14" /><path d="M5 12h14" /></svg>
            新局
          </button>
          <span className="topbar-divider" aria-hidden="true" />
          <UserBar user={user} onLogout={onLogout} />
        </div>
      </header>

      <div className="layout">
        <section className="board-panel">
          <div className={`board-status ${needsEngine && engineFailure ? 'warn' : ''}`}>
            <span className={`status-dot ${thinking ? 'busy' : ''}`} />
            <strong role="status">{statusText}</strong>
            <label className="model-switch board-skill">
              <span>棋力</span>
              <select value={difficulty} onChange={(event) => setDifficulty(event.target.value)}>
                <option value="easy">初</option>
                <option value="medium">中</option>
              </select>
            </label>
          </div>
          <BoardFrame
            fen={currentNode.fenAfter}
            lastMove={lastMove}
            selectedSquare={selectedSquare}
            legalTargets={legalTargets}
            onSquareClick={handleSquareClick}
            onPieceDrop={handlePieceDrop}
            onDragStart={setDragSource}
            onDragCancel={() => setDragSource(null)}
            canDrag={canDragPiece}
            disabled={boardDisabled}
          />
          {opening && (
            <button type="button" className="opening-reference" onClick={() => onClassic(opening.id)}>
              同样的开局 · {opening.title}
            </button>
          )}
          {!gameOver && !needsEngine && <MoveHint hint={teaching.hint} onToggle={teaching.toggleHint} disabled={boardDisabled} />}
          <p className="board-hint">
            点击棋子看它可以走到哪几个点；也可以直接拖动。
          </p>
        </section>

        <ChatPanel
          messages={timeline}
          nodes={state.nodes}
          withdrawnIds={withdrawnIds}
          canTeach={teaching.canTeach}
          onRetryLesson={teaching.retryLesson}
          onSend={teaching.send}
          sending={teaching.sending}
          models={models}
        />

        <MoveRecord activeNodes={activeNodes} withdrawnNodes={withdrawnNodes} />
      </div>

      <PromotionChoice choice={promotion} color="w" onCancel={() => {
        setPromotion(null)
        setSelectedSquare(null)
        setDragSource(null)
      }}
        onChoose={(piece) => {
          setPromotion(null)
          tryUserMove(promotion.from, promotion.to, piece)
        }} />
    </main>
  )
}
