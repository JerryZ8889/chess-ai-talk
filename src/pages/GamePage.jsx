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
  buildGameAt,
  getActiveNodes,
  getUndoTargetId,
  getWithdrawnNodes,
  loadState,
  makeNodeId,
  normalizeState
} from '../lib/gameTree.js'

// 本机兜底存档按「人 + 对局」分开，两个人在同一台设备上用也不会串
const localStateKey = (userId, gameId) => `chess-ai-talk-state-v2:${userId}:${gameId}`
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
const MODEL_STORAGE_KEY = 'chess-ai-talk-model'
// 下拉框顺序：DeepSeek（首选）→ GPT-OSS → 三个 NVIDIA 试用模型 → Gemini。实际列出哪些由后台按密钥决定
const MODEL_OPTIONS = [
  'deepseek-v4.1-flash',
  'openai/gpt-oss-120b',
  'z-ai/glm-5.3-flash',
  'minimaxai/minimax-m3.1-flash',
  'nvidia/nemotron-3-ultra-550b-a55b',
  'gemini-3-flash-preview'
]
// 难度：初/中 = 模型想多久；走棋和对话回答都按这个档位
const DIFFICULTY_STORAGE_KEY = 'chess-ai-talk-difficulty'
const DIFFICULTY_OPTIONS = ['easy', 'medium']
// 试用模型（NVIDIA）：别的模型没成时不找它们接手；它们和 DeepSeek 都只有「中」。后台 /api/health 也会告诉前端
const TRIAL_DEFAULT = ['z-ai/glm-5.3-flash', 'minimaxai/minimax-m3.1-flash', 'nvidia/nemotron-3-ultra-550b-a55b']
const MEDIUM_ONLY_DEFAULT = ['deepseek-v4.1-flash', ...TRIAL_DEFAULT]
const MODEL_LABELS = {
  'deepseek-v4.1-flash': 'DeepSeek V4.1 Flash',
  'openai/gpt-oss-120b': 'GPT-OSS 120B',
  'z-ai/glm-5.3-flash': 'GLM 5.3 Flash',
  'minimaxai/minimax-m3.1-flash': 'MiniMax M3.1 Flash',
  'nvidia/nemotron-3-ultra-550b-a55b': 'Nemotron 3 Ultra',
  'gemini-3-flash-preview': 'Gemini 3 Flash'
}
const modelLabel = (id) => MODEL_LABELS[id] || id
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
  const metaKey = `${storageKey}:meta`
  const [state, setState] = useState(() => loadState(storageKey))
  const [cloudReady, setCloudReady] = useState(false)
  const savedJsonRef = useRef(null) // 云端现在那份的内容，用来判断要不要再存
  const localJsonRef = useRef(null) // 本机现在那份的内容，用来判断这次是不是真改了
  const saveChainRef = useRef(Promise.resolve()) // 云端保存排队按顺序发，旧的不会后到把新的盖掉
  const pendingSaveRef = useRef(null) // 等着发、还没发出去的那次保存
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
  const [mediumOnly, setMediumOnly] = useState(MEDIUM_ONLY_DEFAULT)
  const [trialModels, setTrialModels] = useState(TRIAL_DEFAULT)
  const [difficulty, setDifficulty] = useState(() => {
    const saved = localStorage.getItem(DIFFICULTY_STORAGE_KEY)
    // 以前存过的「难」已取消，回到「中」
    return DIFFICULTY_OPTIONS.includes(saved) ? saved : 'medium'
  })
  // 只有「中」档的模型：不改用户存下的难度，只是这时按「中」走、「初」灰掉；换回别的模型又恢复原来的选择
  const modelMediumOnly = mediumOnly.includes(model)
  const effectiveDifficulty = modelMediumOnly ? 'medium' : difficulty
  const [error, setError] = useState('')
  // 模型切换弹窗：{ lines: [...] }，每换一次模型加一行，点「确定」才关
  const [notice, setNotice] = useState(null)
  // 这会儿实际在想棋的是哪个模型（换模型接手时和下拉框不一样）；只管走棋，回答问题不动它
  const [workingModel, setWorkingModel] = useState(null)
  // 这次想棋开始时下拉框里的模型和难度。想棋中途换了下拉框，这次照旧用原来的想完，下一步才用新的；
  // 想用新的马上重想，点「重试 AI」（只有换过、而且和正在想的不一样时才能点）
  const [aiRunSettings, setAiRunSettings] = useState(null)
  // 下拉框现在选的模型。模型没成、换别的接手成功时，用它判断用户中途有没有自己换过
  const modelRef = useRef(model)
  modelRef.current = model
  // 这次打开页面后，让 AI 走棋没走成（额度用完、出错、给了不合法的棋）。
  // 用来区分「黑方暂停」的原因：确实没走成，还是只是还没走（比如 AI 想到一半你离开了这局）
  const [aiFailed, setAiFailed] = useState(false)
  // 正在进行的这次 AI 走棋：悔棋时用它掐掉请求；过时的那次回来什么都不做
  const aiRunRef = useRef(null)

  const currentNode = state.nodes[state.currentId]
  // 带完整历史的对局，才判得出「三次重复」
  const game = useMemo(
    () => buildGameAt(Chess, state.nodes, state.currentId),
    [state.nodes, state.currentId]
  )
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
      fetch(`/api/game/${encodeURIComponent(gameId)}`, { headers: userHeaders(user) })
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
        })
        .catch(() => {
          if (!cancelled) retryTimer = setTimeout(load, CLOUD_RETRY_MS)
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
    fetch('/api/health')
      .then((response) => response.json())
      .then((data) => {
        setMode(data.mode || 'unknown')
        if (Array.isArray(data.models) && data.models.length > 0) {
          setAvailableModels(data.models)
          if (!data.models.includes(model)) setModel(data.models[0])
        }
        if (Array.isArray(data.mediumOnly)) setMediumOnly(data.mediumOnly)
        if (Array.isArray(data.trial)) setTrialModels(data.trial)
      })
      .catch(() => setMode('offline'))
  }, [])

  // 离开这局时，AI 还在想就不等了
  useEffect(() => () => aiRunRef.current?.abort(), [])

  useEffect(() => {
    localStorage.setItem(MODEL_STORAGE_KEY, model)
  }, [model])

  useEffect(() => {
    localStorage.setItem(DIFFICULTY_STORAGE_KEY, difficulty)
  }, [difficulty])

  // 弹窗里加一行：每换一次模型、每个模型出了什么事，都当场如实告诉用户
  function addNoticeLine(line) {
    setNotice((prev) => ({ lines: [...(prev?.lines || []), line] }))
  }

  // 让模型走棋或回答。后台每次只用一个模型；这个不成，网页马上弹窗说明原因，再换下一个发一次。
  // 顺序：先用选的模型，再按下拉框顺序找 DeepSeek、GPT-OSS、Gemini（不找 NVIDIA 试用模型接手：它们都慢）。
  // 下拉框：选的模型是「等待超时」时不换（试用模型偶尔排队，下次还先用它）；
  // 是没额度、太忙、出错等其他原因时，换成接手成功的那个模型。
  // signal：用户悔棋掐掉了这次，就安静地收手——不弹窗、不换模型、不再找下一个。
  async function askModels(kind, buildBody, signal) {
    const chain = [model, ...availableModels.filter((id) => id !== model && !trialModels.includes(id))]
    let firstReason = null
    for (let i = 0; i < chain.length; i += 1) {
      const current = chain[i]
      // 棋盘上方写的是在想棋的模型；回答问题和走棋分开，回答换模型不改它
      if (kind === 'move') setWorkingModel(current)
      let data
      try {
        const response = await fetch(`/api/${kind}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(buildBody(current)),
          signal
        })
        data = await response.json().catch(() => ({}))
        if (!response.ok) {
          data = { failure: { reason: 'error', text: `出错了（${response.status}）：${data.error || '网站后台没给出原因'}` } }
        }
      } catch (err) {
        data = { failure: { reason: 'error', text: `连不上网站后台：${err.message}` } }
      }
      if (signal?.aborted) return null
      if (!data.failure) {
        // 用户中途自己换过下拉框，就以用户选的为准，不拿接手的模型盖掉
        if (i > 0 && firstReason !== 'timeout' && modelRef.current === model) setModel(current)
        return data
      }
      if (i === 0) firstReason = data.failure.reason
      const next = chain[i + 1]
      addNoticeLine(`${modelLabel(current)} ${data.failure.text}，${next ? `已切换至 ${modelLabel(next)}。` : '没有别的模型可以接手了。'}`)
    }
    addNoticeLine(kind === 'move'
      ? '这一步没走成，棋局先停在这里，稍后点「重试 AI」再试。'
      : '这个问题没回答成，稍后可以再问一次。')
    return null
  }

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
    // 带历史重走，你这步造成三次重复时就不再让 AI 走
    const g = buildGameAt(Chess, baseState.nodes, baseState.currentId)
    if (g.isGameOver()) return

    const legal = serializeMoves(g.moves({ verbose: true }))
    if (legal.length === 0) return

    aiRunRef.current?.abort()
    const run = new AbortController()
    aiRunRef.current = run
    setThinking(true)
    setAiRunSettings({ model, difficulty: effectiveDifficulty })
    setAiFailed(false)
    setError('')
    let response

    // 整局着法都给（以前只给最近 8 步）：模型训练时读惯了整局棋谱，见 DESIGN.md 分支二「走棋提示词怎么写」
    const moves = getActiveNodes(baseState).map((node) => node.san)
    const data = await askModels('move', (useModel) => ({
      fen: baseNode.fenAfter,
      legalMoves: legal,
      moves,
      model: useModel,
      difficulty: effectiveDifficulty
    }), run.signal)
    // 等的时候用户悔棋了：这次作废，「思考中」已由悔棋收掉
    if (run.signal.aborted) return
    aiRunRef.current = null
    if (!data?.move) {
      setAiFailed(true)
      setThinking(false)
      return
    }
    response = data

    const chosen =
      legal.find((m) => m.uci === response.move) ||
      legal.find((m) => m.san === response.move)

    if (!chosen) {
      setError('AI 给出的着法不在合法清单里，棋局先停在这里。')
      setAiFailed(true)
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
      // 记下是哪个模型、什么档位走的这步，花了多少 token：以后核对提示词改动的效果和花费
      aiNode.model = response.model || null
      aiNode.difficulty = effectiveDifficulty
      if (response.usage) aiNode.usage = response.usage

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

  // AI 思考时也能悔棋：掐掉这次请求，撤回你刚走的那步。
  // 回答问题和走棋是分开的：AI 在回答时也能悔棋，回答照常进行、不打断
  function handleUndo() {
    const target = getUndoTargetId(state)
    if (!target) return
    if (aiRunRef.current) {
      aiRunRef.current.abort()
      aiRunRef.current = null
      setThinking(false)
      setWorkingModel(null)
    }
    setState((prev) => ({ ...prev, currentId: target }))
    setSelectedSquare(null)
    setDragSource(null)
    setAiFailed(false)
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

    const data = await askModels('chat', (useModel) => ({
      question,
      currentFen: currentNode.fenAfter,
      activeLine: activeNodes.map((node) => node.san),
      steps: activeNodes.map(compactStep),
      withdrawnSteps: withdrawnNodes.map(compactStep),
      history: state.messages.filter((message) => message.role === 'user').slice(-6).map((message) => message.text),
      model: useModel,
      difficulty: effectiveDifficulty
    }))
    if (!data?.answer) {
      setSending(false)
      return
    }
    const answer = data.answer
    const source = data.source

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
  // 想棋时「重试 AI」显示但灰着；下拉框换了模型或难度、而且和正在想的不一样，才能点：打断这次，用新的重想
  const settingsChanged = Boolean(aiRunSettings) && (
    effectiveDifficulty !== aiRunSettings.difficulty ||
    (model !== aiRunSettings.model && model !== workingModel)
  )
  const retryEnabled = needsAI || (thinking && settingsChanged)

  let statusText = '轮到你走'
  if (thinking) statusText = `黑方正在思考…（${modelLabel(workingModel || model)}）`
  else if (needsAI) {
    statusText = aiFailed
      ? '黑方暂停：额度用完或出错了，点「重试 AI」'
      : '黑方还没走，点「重试 AI」让它走这一步'
  }
  else if (game.isCheckmate()) statusText = game.turn() === 'w' ? '你被将死了' : '你将死了 AI'
  else if (game.isStalemate()) statusText = '逼和，棋局结束'
  else if (game.isThreefoldRepetition()) statusText = '同一个局面出现了三次，和棋'
  else if (game.isInsufficientMaterial()) statusText = '双方剩下的子都将不死对方，和棋'
  else if (game.isDrawByFiftyMoves()) statusText = '连着 50 个回合没吃子、没动兵，和棋'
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
          {(needsAI || thinking) && (
            <button
              type="button"
              className="primary"
              onClick={() => runAI(state)}
              disabled={!retryEnabled}
              title={thinking && !retryEnabled ? '在下拉框换了模型或难度以后，可以点这里打断，用新的重新想' : undefined}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 5v6h-6" /></svg>
              重试 AI
            </button>
          )}
          <button type="button" onClick={handleUndo} disabled={activeNodes.length === 0}>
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
        <div className="error-banner">连不上网站后台，AI 暂时不能走棋和回答。检查一下网络，再刷新页面。</div>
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
          difficulty={effectiveDifficulty}
          onDifficultyChange={setDifficulty}
          mediumOnly={modelMediumOnly}
          trialModel={trialModels.includes(model)}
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
            <h3>模型切换</h3>
            {notice.lines.map((line, index) => (
              <p key={index}>{line}</p>
            ))}
            <button type="button" onClick={() => setNotice(null)}>确定</button>
          </div>
        </div>
      )}
    </main>
  )
}
