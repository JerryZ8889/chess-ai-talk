import 'dotenv/config'
import express from 'express'
import fs from 'node:fs'
import { Chess } from 'chess.js'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import { findUserById, findUserByName, publicUser } from './users.js'

const app = express()
const PORT = Number(process.env.PORT || 8787)
const LLM_BASE_URL = (process.env.LLM_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, '')
const LLM_API_KEY = process.env.LLM_API_KEY || ''
const ALLOWED_MODELS = ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b']
const DEFAULT_MODEL = ALLOWED_MODELS.includes(process.env.LLM_MODEL)
  ? process.env.LLM_MODEL
  : ALLOWED_MODELS[0]
const MODE = LLM_API_KEY ? 'llm' : 'mock'
const SUPABASE_URL = process.env.SUPABASE_URL || ''
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || ''
const supabase = SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY
  ? createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }
    })
  : null

app.use(express.json({ limit: '6mb' }))

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    mode: MODE,
    model: MODE === 'llm' ? DEFAULT_MODEL : null,
    models: ALLOWED_MODELS,
    cloud: supabase ? 'ready' : 'offline'
  })
})

function validGameId(id) {
  return /^[A-Za-z0-9_-]{6,64}$/.test(String(id || ''))
}

// 登录：只认 server/users.js 里的名字
app.post('/api/login', (req, res) => {
  const user = findUserByName(req.body?.name)
  if (!user) return res.status(404).json({ error: '没有这个用户' })
  res.json({ user: publicUser(user) })
})

// 读写对局都要带上当前用户（请求头 X-Chess-User 放用户编号）
function requireUser(req, res, next) {
  const user = findUserById(String(req.get('x-chess-user') || ''))
  if (!user) return res.status(401).json({ error: '请先登录' })
  req.user = user
  next()
}

// 列表卡片要的摘要：当前局面、上一步、第几回合、聊了几次、状态
function summarizeGame(row) {
  const nodes = row.state?.nodes || {}
  const current = nodes[row.state?.currentId]
  if (!current || !current.ply) return null // 一步没走的局不列出来

  const game = new Chess(current.fenAfter)
  let status = game.turn() === 'w' ? 'turn' : 'paused'
  if (game.isCheckmate()) status = game.turn() === 'w' ? 'lost' : 'won'
  else if (game.isDraw()) status = 'draw'

  const messages = Array.isArray(row.state.messages) ? row.state.messages : []
  return {
    id: row.id,
    fen: current.fenAfter,
    lastMove: current.from ? { from: current.from, to: current.to } : null,
    moveNumber: current.moveNumber,
    chats: messages.filter((message) => message.role === 'user').length,
    status,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

app.get('/api/games', requireUser, async (req, res) => {
  if (!supabase) return res.status(503).json({ error: '云端保存还没有配置好' })
  try {
    const { data, error } = await supabase
      .from('games')
      .select('id, state, created_at, updated_at')
      .eq('owner', req.user.id)
      .order('updated_at', { ascending: false })
    if (error) throw error
    res.json({ games: (data || []).map(summarizeGame).filter(Boolean) })
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : '读取对局列表失败' })
  }
})

app.get('/api/game/:id', requireUser, async (req, res) => {
  const id = String(req.params.id || '')
  if (!validGameId(id)) return res.status(400).json({ error: '对局编号不合法' })
  if (!supabase) return res.status(503).json({ error: '云端保存还没有配置好' })

  try {
    const { data, error } = await supabase
      .from('games')
      .select('state, owner, updated_at')
      .eq('id', id)
      .maybeSingle()
    if (error) throw error
    if (!data) return res.status(404).json({ error: '找不到这局棋' })
    if (data.owner !== req.user.id) return res.status(403).json({ error: '这局棋不是你的' })
    res.json({ id, state: data.state, updatedAt: data.updated_at })
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : '读取云端对局失败' })
  }
})

app.post('/api/game', requireUser, async (req, res) => {
  const { id, state } = req.body || {}
  if (!validGameId(id)) return res.status(400).json({ error: '对局编号不合法' })
  if (!state?.nodes?.root || !state.nodes[state.currentId]) {
    return res.status(400).json({ error: '棋局内容不完整' })
  }
  if (!supabase) return res.status(503).json({ error: '云端保存还没有配置好' })

  try {
    const { data: existing, error: readError } = await supabase
      .from('games')
      .select('owner')
      .eq('id', id)
      .maybeSingle()
    if (readError) throw readError
    if (existing && existing.owner !== req.user.id) {
      return res.status(403).json({ error: '这局棋不是你的' })
    }

    const { error } = await supabase.from('games').upsert(
      { id, owner: req.user.id, state, updated_at: new Date().toISOString() },
      { onConflict: 'id' }
    )
    if (error) throw error
    res.json({ ok: true, id, savedAt: new Date().toISOString() })
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : '保存云端对局失败' })
  }
})

function extractJson(text) {
  const cleaned = String(text || '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('模型没有返回规定格式')
  return JSON.parse(cleaned.slice(start, end + 1))
}

const PIECE_CN = { p: '兵', n: '马', b: '象', r: '车', q: '后', k: '王' }

// 按实际走子校正模型写下的私有理由：只有确实与事实冲突时才重写，其余原样保留
function cleanNote(note, move) {
  const text = String(note || '').trim()
  if (!text || !move) return text
  const pieceCn = PIECE_CN[move.piece] || '兵'
  const capturedCn = move.captured ? PIECE_CN[move.captured] || '棋子' : ''
  const claimsCapture = /吃掉|吃了|吃回|capture|took/i.test(text) && !/防止|避免|别让|要是|如果|准备|打算/.test(text)
  const englishPiece = /\b(queen|king|rook|bishop|knight|pawn)\b/i.test(text)
  if (!(claimsCapture && !move.captured) && !englishPiece) return text
  if (move.captured) {
    return `我把${pieceCn}从 ${move.from} 走到 ${move.to}，吃掉你的${capturedCn}。`
  }
  const inCenter = ['d4', 'd5', 'e4', 'e5'].includes(move.to)
  if (move.piece === 'p') {
    return `我走兵到 ${move.to}${inCenter ? '，先把中心占住' : '，往前压一压'}。`
  }
  return `我把${pieceCn}从 ${move.from} 走到 ${move.to}${inCenter ? '，把子力放到中心' : '，调整一下位置'}。`
}

// 把主线棋谱还原成中文明细，并附上每步当时的想法，作为模型唯一可引用的事实依据
function describeMainLine(steps, sanLine) {
  const source = Array.isArray(steps) && steps.length ? steps : (Array.isArray(sanLine) ? sanLine.map((san) => ({ san })) : [])
  const chess = new Chess()
  const out = []
  for (const step of source) {
    const san = String(step?.san || step || '')
    try {
      const move = chess.move(san)
      if (!move) continue
      const ply = out.length + 1
      const side = move.color === 'w' ? '白方' : '黑方'
      const piece = PIECE_CN[move.piece] || '兵'
      const captured = move.captured ? PIECE_CN[move.captured] || '棋子' : ''
      const note = cleanNote(step?.privateNote, move)
      out.push(
        `第 ${Math.ceil(ply / 2)} 回合${side}：${piece}从 ${move.from} 走到 ${move.to}${captured ? `，吃掉${captured}` : ''}${note ? `。当时的想法：${note}` : ''}`
      )
    } catch {
      continue
    }
  }
  return out
}

// 模型偶发陷入同一短语的循环，截断尾部重复
function trimRepeatedText(text) {
  let s = String(text || '').trim()
  if (s.length > 1200) s = s.slice(0, 1200)
  const match = s.match(/(.{2,14}?)\1{3,}/)
  if (match) {
    s = s.slice(0, match.index + match[1].length).trim()
    if (s && !/[。！？.!?]$/.test(s)) s += '。'
  }
  return s
}

async function callLLM(messages, model = DEFAULT_MODEL, temperature = 0.7) {
  const chosenModel = ALLOWED_MODELS.includes(model) ? model : DEFAULT_MODEL
  const response = await fetch(`${LLM_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${LLM_API_KEY}`
    },
    body: JSON.stringify({
      model: chosenModel,
      messages,
      temperature,
      max_tokens: 8000,
      reasoning_effort: 'low'
    })
  })
  const raw = await response.text()
  if (!response.ok) {
    let payload = {}
    try {
      payload = JSON.parse(raw)
    } catch {
      payload = {}
    }
    const errorInfo = payload.error || {}
    const code = String(errorInfo.code || errorInfo.type || '')
    const message = String(errorInfo.message || raw.slice(0, 180))
    const quota =
      response.status === 429 ||
      /rate.?limit|quota|insufficient|billing_hard_limit/i.test(`${code} ${message}`)
    const error = new Error(`${chosenModel} 不可用：${message.slice(0, 160)}`)
    error.quota = quota
    error.model = chosenModel
    throw error
  }
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    throw new Error('模型服务返回的内容无法解析')
  }
  const content = data?.choices?.[0]?.message?.content
  if (!content) {
    const empty = new Error('模型没有返回内容')
    empty.retryable = true
    throw empty
  }
  const result = { text: String(content) }
  const details = data?.usage?.prompt_tokens_details
  if (details && typeof details.cached_tokens === 'number') {
    result.cache = {
      cached: details.cached_tokens,
      prompt: Number(data?.usage?.prompt_tokens) || 0
    }
  }
  return result
}

async function callWithFallback(messages, preferredModel, temperature = 0.7) {
  const first = ALLOWED_MODELS.includes(preferredModel) ? preferredModel : DEFAULT_MODEL
  const order = [first, ...ALLOWED_MODELS.filter((id) => id !== first)]
  const errors = []
  let firstReason = 'quota'

  for (const model of order) {
    try {
      const result = await callLLM(messages, model, temperature)
      return {
        text: result.text,
        cache: result.cache,
        model,
        switchedFrom: model === first ? null : first,
        switchReason: firstReason
      }
    } catch (error) {
      // 额度/限流、以及空回答都算可切换；其他错误直接抛出
      if (!error.quota && !error.retryable) throw error
      errors.push(error)
      if (errors.length === 1) firstReason = error.quota ? 'quota' : 'empty'
    }
  }

  // 两个都失败：只有全是额度问题时才弹「额度用完」；否则按普通错误处理
  if (errors.every((error) => error.quota)) {
    const exhausted = new Error('两个模型都暂时不可用（额度或限流）')
    exhausted.quota = true
    exhausted.bothExhausted = true
    exhausted.detail = errors[0]?.message || ''
    throw exhausted
  }
  const failed = new Error(errors[0]?.message || '两个模型都没有返回内容')
  failed.retryable = true
  throw failed
}

function mockMove(legalMoves) {
  const scored = legalMoves.map((move) => {
    let score = 0
    const flags = String(move.flags || '')
    if (flags.includes('c') || flags.includes('e')) score += 6
    if (flags.includes('p')) score += 8
    const san = String(move.san || '')
    if (san.includes('#')) score += 100
    else if (san.includes('+')) score += 4
    const to = String(move.to || '')
    if (to.length >= 2) {
      const file = to.charCodeAt(0) - 97
      const rank = Number(to[1]) - 1
      score += 3 - (Math.abs(file - 3.5) + Math.abs(rank - 3.5)) * 0.5
    }
    return { move, score }
  })
  scored.sort((a, b) => b.score - a.score)
  const chosen = scored[0]?.move || legalMoves[0]
  return {
    move: chosen.uci,
    note: `我走 ${chosen.san}，先把子力往中心放，同时不把王前的掩护拆开。`,
    source: 'mock'
  }
}

function mockChat({ question }) {
  const q = String(question || '').trim()
  if (/下一步|怎么走|建议|走什么|该走/.test(q)) {
    return '轮到你走了。我倒是想看看你会不会先把中心占住；我自己接下来打算把王前那点隐患补一补，你走完我再想怎么应对。'
  }
  return '我记着这盘棋的每一步。你可以直接问我哪一步为什么那么走，或者把这好几步连起来问。'
}

app.post('/api/move', async (req, res) => {
  try {
    const { fen, legalMoves, history, retryNote, model } = req.body || {}
    const usedModel = ALLOWED_MODELS.includes(model) ? model : DEFAULT_MODEL
    if (!Array.isArray(legalMoves) || legalMoves.length === 0) {
      return res.status(400).json({ error: '当前没有可选着法，请把合法着法清单传过来' })
    }

    const legalMap = new Map()
    for (const move of legalMoves) {
      if (move.uci) legalMap.set(String(move.uci).toLowerCase(), move)
      if (move.san) legalMap.set(String(move.san).toLowerCase(), move)
    }

    let result = null
    let attempts = 0
    let lastError = ''
    let currentModel = usedModel
    let switchNotice = null
    let quotaNotice = null

    if (MODE === 'llm') {
      while (attempts < 2) {
        attempts += 1
        const side = legalMoves[0]?.color === 'w' ? '白方' : '黑方'
        const moveList = legalMoves
          .map((m) => `- ${m.uci}（${m.san}）`)
          .join('\n')
        const recent = Array.isArray(history) ? history.slice(-8).join(' ') : '（开局）'
        const messages = [
          {
            role: 'system',
            content: '你是国际象棋棋手，这一局你执黑，对手是用户（白方）；你们正在一边下棋一边聊天。你只能从用户给出的合法着法清单里选一步。只输出一个 JSON 对象，格式为 {"move":"UCI着法","note":"中文私有理由，不超过50字"}，不要输出其他文字。note 是你自己怎么想的，用第一人称「我」，且必须描述你在 move 字段里选中的那一步，不要说别的着法。例如「我走兵到 e4，先占中心，再防住他后面的斜线」。描述走子必须用中文口语，禁止 Nxd2、Bxd2 之类棋谱缩写：写成「马走到 d2，吃掉小兵」这样，先说棋子中文名，再说格子，若吃了子要说清吃掉的是什么；禁止使用 queen、king、rook、bishop、knight、pawn 等英文棋子名；不要用 Markdown 加粗标记。'
          },
          {
            role: 'user',
            content: `当前局面 FEN：${fen}\n轮到 ${side} 走。\n最近着法：${recent}\n\n合法着法清单：\n${moveList}\n\n${retryNote ? `上一次你选的着法有问题：${retryNote}。请重新选。\n` : ''}请选一步，并写一句用户暂时看不到的私有理由。`
          }
        ]
        try {
          const completion = await callWithFallback(messages, currentModel)
          currentModel = completion.model
          if (completion.switchedFrom && !switchNotice) {
            switchNotice = {
              from: completion.switchedFrom,
              to: completion.model,
              reason: completion.switchReason || 'quota'
            }
          }
          const parsed = extractJson(completion.text)
          const candidate = String(parsed.move || parsed.uci || parsed.san || '').trim()
          const chosen = legalMap.get(candidate.toLowerCase())
          if (!chosen) {
            lastError = `${candidate || '空着法'} 不在合法清单里`
            continue
          }
          let actualMove = null
          try {
            const chess = new Chess(fen)
            const uci = String(chosen.uci || '')
            actualMove = chess.move({
              from: uci.slice(0, 2),
              to: uci.slice(2, 4),
              promotion: uci.slice(4) || undefined
            })
          } catch {
            actualMove = null
          }
          const rawNote = String(parsed.note || '').slice(0, 120) || '这步是我从当前可选着法里挑的。'
          result = {
            move: chosen.uci,
            note: cleanNote(rawNote, actualMove),
            source: 'llm',
            attempts
          }
          break
        } catch (error) {
          if (error.quota) {
            quotaNotice = { bothExhausted: true, detail: error.message }
            lastError = error.message
            break
          }
          lastError = error instanceof Error ? error.message : '模型调用失败'
        }
      }
    }

    if (quotaNotice) {
      return res.json({
        move: null,
        source: 'quota',
        model: currentModel,
        switchNotice,
        quotaNotice
      })
    }

    if (!result && MODE === 'llm') {
      return res.json({
        move: null,
        source: 'error',
        model: currentModel,
        switchNotice,
        error: lastError || '模型没有给出合法着法',
        quotaNotice: null
      })
    }

    if (!result) {
      result = mockMove(legalMoves)
      result.attempts = attempts
    }

    res.json({
      ...result,
      model: currentModel,
      switchNotice,
      quotaNotice: null
    })
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : '走子服务出错' })
  }
})

app.post('/api/chat', async (req, res) => {
  try {
    const { question, currentFen, activeLine, steps, withdrawnSteps, history, model } = req.body || {}
    const usedModel = ALLOWED_MODELS.includes(model) ? model : DEFAULT_MODEL
    const cleanQuestion = String(question || '').trim()
    if (!cleanQuestion) return res.status(400).json({ error: '问题不能为空' })

    if (MODE !== 'llm') {
      return res.json({
        answer: mockChat({ question: cleanQuestion }),
        source: 'mock',
        model: usedModel
      })
    }

    const lineText = describeMainLine(steps, activeLine).join('\n')
    // 撤回的着法不在当前主线上，无法从开局重放，直接用记录里的回合和着法名描述
    const withdrawnText = Array.isArray(withdrawnSteps) && withdrawnSteps.length
      ? withdrawnSteps.map((step) => {
          const side = step.color === 'w' ? '白方' : '黑方'
          const note = String(step.privateNote || '').trim()
          const cleaned = cleanNote(note, step.fenBefore ? (() => {
            try { return new Chess(step.fenBefore).move(step.san) } catch { return null }
          })() : null)
          return `第 ${step.moveNumber} 回合${side} ${step.san}（已撤回）${cleaned ? `。当时的想法：${cleaned}` : ''}`
        }).join('\n')
      : '（无）'
    // 只传用户问过的话：AI 自己以前的回答可能含不实描述，回传会污染当前判断
    const historyText = Array.isArray(history)
      ? history.slice(-6).map((text) => `用户（白方）之前问：${text}`).join('\n') || '（无）'
      : '（无）'

    // 缓存优化：不变的规则和棋局记录放前面，每次都会变的提问放最后。
    // 同一个局面下连续讨论时，前面的部分前缀完全一致，可命中服务商的提示缓存。
    const rules =
      '你是一名国际象棋棋手，这一局你执黑，用户执白；你们正在一边下棋一边聊天。必须用第一人称「我」说话：讲你当时为什么这么走、接下来打算怎么走，也可以说说用户那步棋给你什么感觉、你准备怎么应对。不要像解说员、教练或第三方那样客观分析棋面，不要说「黑方认为」「白方这步的意图是」这类旁观口吻。说到自己的棋用「我当时……」，说到用户的棋用「你刚才那步……」。只有用户主动提问时才回答，不要主动开口。\n\n最重要的规则：回答里提到的每一着，必须能在后面的「着法记录」里找到完全对应的描述。记录里没有的着法一律不要说，更不要编造。之前对话里出现过的着法描述也不能当依据——只有「着法记录」里的才算数。先根据用户的问题在着法记录里定位他问的是哪一步或哪几步，再作答；如果问题里的描述和记录对不上，就直说「记录里不是这样」，按记录说清楚实际情况。不要猜棋子走到了哪一格。用户的问题可能横跨好几步，要把相关的几步串起来回答。用户说「刚才」「刚」「刚为什么」时，几乎总是指着法记录末尾那几步里的事；如果记录里有多件事都符合用户描述，必须选离末尾最近的那件，不要翻出十几步以前的旧事来答。只有用户明确说出回合数，或明确说「前面那次」「第一次」时，才回头找更早的着法。\n\n回答用中文，不要重复同一句话或同一个短语。描述任何一步时禁止使用 Nxd2、Bxd2、Qxd2、Nxf4 这类国际棋谱缩写，也禁止 O-O 这类符号，一律写成中文口语：「马走到 d2，吃掉小兵」——先说棋子的中文名（王、后、车、象、马、兵），再说走到哪个格子（保留 a-h 与 1-8 的坐标），如果这步吃了子，要说清楚吃掉的是什么棋子；没吃子就不提。禁止使用 queen、king、rook、bishop、knight、pawn 等英文棋子名。不要写「那格的棋子」这种含糊说法。不要用 Markdown 加粗标记（**）。如果用户问「下一步走什么好」，只给建议，不替用户落子。如果用户问的是已撤回的变化，要明确说那步已经不在当前主线。'

    const gameRecord =
      `当前局面 FEN：${currentFen || ''}\n\n着法记录（按时间顺序，这是唯一事实依据）：\n${lineText || '（开局，还没有走子）'}\n\n已撤回的变化：\n${withdrawnText}`

    const messages = [
      { role: 'system', content: rules },
      { role: 'user', content: gameRecord },
      { role: 'user', content: `用户之前问过：\n${historyText}\n\n用户这次的问题：${cleanQuestion}` }
    ]

    try {
      const completion = await callWithFallback(messages, usedModel, 0.4)
      res.json({
        answer: trimRepeatedText(completion.text),
        source: 'llm',
        model: completion.model,
        cache: completion.cache || null,
        switchNotice: completion.switchedFrom
          ? { from: completion.switchedFrom, to: completion.model, reason: completion.switchReason || 'quota' }
          : null
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : '模型调用失败'
      res.json({
        answer: '',
        source: error.quota ? 'quota' : 'error',
        model: usedModel,
        error: error.quota ? null : message,
        quotaNotice: error.quota
          ? { bothExhausted: true, detail: message }
          : null
      })
    }
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : '对话服务出错' })
  }
})

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const distDir = path.resolve(__dirname, '../dist')
if (process.env.VERCEL !== '1' && fs.existsSync(distDir)) {
  app.use(express.static(distDir))
  app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/api')) {
      return res.sendFile(path.join(distDir, 'index.html'))
    }
    next()
  })
}

export default app
