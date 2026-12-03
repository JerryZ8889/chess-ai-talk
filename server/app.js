import 'dotenv/config'
import express from 'express'
import fs from 'node:fs'
import { Chess } from 'chess.js'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import { findUserById, findUserByName, publicUser } from './users.js'
import { buildGameAt } from '../src/lib/gameTree.js'

const app = express()
const PORT = Number(process.env.PORT || 8787)
const LLM_BASE_URL = (process.env.LLM_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, '')
const LLM_API_KEY = process.env.LLM_API_KEY || ''
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || ''
const NVIDIA_API_KEY = process.env.NVIDIA_API_KEY || ''
const NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1'
// 阿里云百炼：地址是 Jerry 账号业务空间的专属域名（控制台 API Key 页「按量付费 Base URL」）
const BAILIAN_API_KEY = process.env.BAILIAN_API_KEY || ''
const BAILIAN_BASE_URL = (process.env.BAILIAN_BASE_URL || '').replace(/\/$/, '')
// 试用模型等 240 秒没结果就算超时（Jerry 定），网页随即换下一个模型接手
// （环境变量 TRIAL_TIMEOUT_MS 只用于本地测试「等太久就换模型」，线上不设）
const TRIAL_TIMEOUT_MS = Number(process.env.TRIAL_TIMEOUT_MS) || 240_000
// 各家服务都用同一种调用方式（OpenAI 兼容接口），只是地址和密钥不同。
// 顺序就是界面下拉框的顺序：第一个是默认。
// Gemini 免费层级每天只有 20 次（被拒的请求也算），所以放最后（2026-12-02 Jerry 定）。
// Gemini 3 系列官方建议温度保持默认 1，调低容易绕圈，所以不传温度。
// mediumOnly：只有「中」档（界面上「初」灰掉），不管传来什么都按「中」。
// trial：NVIDIA 三个试用模型（免费接口条款只允许测试和评估），开思考时常排队，一步可能一两分钟甚至更久；
//   别的模型没成时，网页不找它们接手。
// timeoutMs：单次最多等多久，没写就是 120 秒。
// effortBody：把难度对应的思考力度换成各家认的参数（GLM、MiniMax 认 reasoning_effort；Nemotron 只认开/关思考）
const reasoningEffort = (effort) => ({ reasoning_effort: effort })
const MODEL_CONFIG = {
  // 首选（2026-12-03 Jerry 定）：用百炼送的 100 万免费额度（2026-12-13 到期，已开「用完即停」）。
  // 百炼上它默认开思考，思考力度只有 low / high / max；「中」用 high——排行榜约 1400 分测的就是默认开思考。
  // 实测 4 个局面：high 一步 5–34 秒，偶尔近 2 分钟；不传温度（默认 1.0）
  'deepseek-v4.1-flash': {
    baseUrl: BAILIAN_BASE_URL,
    apiKey: BAILIAN_BASE_URL ? BAILIAN_API_KEY : '',
    maxTokens: 30000,
    mediumOnly: true,
    timeoutMs: 240_000,
    effortBody: () => ({ enable_thinking: true, reasoning_effort: 'high' })
  },
  'openai/gpt-oss-120b': { baseUrl: LLM_BASE_URL, apiKey: LLM_API_KEY, maxTokens: 8000, sendTemperature: true, effortBody: reasoningEffort },
  'z-ai/glm-5.3-flash': { baseUrl: NVIDIA_BASE_URL, apiKey: NVIDIA_API_KEY, maxTokens: 16000, trial: true, mediumOnly: true, timeoutMs: TRIAL_TIMEOUT_MS, effortBody: reasoningEffort },
  'minimaxai/minimax-m3.1-flash': { baseUrl: NVIDIA_BASE_URL, apiKey: NVIDIA_API_KEY, maxTokens: 16000, trial: true, mediumOnly: true, timeoutMs: TRIAL_TIMEOUT_MS, effortBody: reasoningEffort },
  'nvidia/nemotron-3-ultra-550b-a55b': {
    baseUrl: NVIDIA_BASE_URL,
    apiKey: NVIDIA_API_KEY,
    maxTokens: 16000,
    trial: true,
    mediumOnly: true,
    timeoutMs: TRIAL_TIMEOUT_MS,
    // 传 reasoning_effort 反而容易想得极久，只开思考、长度交给模型自己定
    effortBody: () => ({ chat_template_kwargs: { enable_thinking: true } })
  },
  'gemini-3-flash-preview': {
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    apiKey: GEMINI_API_KEY,
    maxTokens: 30000,
    effortBody: reasoningEffort
  }
}
// 网站后台一次请求最多 300 秒（vercel.json 的 maxDuration）。到点 Vercel 直接掐断、什么都不返回，
// 所以我们自己先在 290 秒收尾，留几秒把结果送回网页。
// 每次请求只用一个模型；换模型由网页再发一次新请求，所以每个模型都有完整的时间
const REQUEST_BUDGET_MS = 290_000
const NORMAL_TIMEOUT_MS = 120_000
const ALLOWED_MODELS = Object.keys(MODEL_CONFIG).filter((id) => MODEL_CONFIG[id].apiKey)
const DEFAULT_MODEL = ALLOWED_MODELS.includes(process.env.LLM_MODEL)
  ? process.env.LLM_MODEL
  : ALLOWED_MODELS[0]
const MODE = ALLOWED_MODELS.length ? 'llm' : 'mock'
// 难度 = 模型想多久（思考力度）。只有初、中两档，不用高档（见 DESIGN.md 分支二）。
// 走棋和对话回答都用同一个模型、同一个档位（2026-12-02 Jerry 定）。
// 只有「中」的模型：选了它们，不管传来什么都按「中」
const DIFFICULTY_EFFORT = { easy: 'low', medium: 'medium' }
const DEFAULT_DIFFICULTY = 'medium'
function effortFor(model, difficulty) {
  if (MODEL_CONFIG[model]?.mediumOnly) return DIFFICULTY_EFFORT.medium
  return DIFFICULTY_EFFORT[difficulty] || DIFFICULTY_EFFORT[DEFAULT_DIFFICULTY]
}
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
    // 只有「中」档的模型（界面上把「初」灰掉）
    mediumOnly: ALLOWED_MODELS.filter((id) => MODEL_CONFIG[id].mediumOnly),
    // 试用模型（别的模型没成时，网页不找它们接手）
    trial: ALLOWED_MODELS.filter((id) => MODEL_CONFIG[id].trial),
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

  // 从开局重走一遍：只看眼前局面判不出「三次重复」
  const game = buildGameAt(Chess, nodes, row.state.currentId)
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

// ---------- 局面事实：程序按规则算好交给模型，模型不用自己在脑子里摆棋盘 ----------
// 背景（2026-12-02）：用户问「你刚才怎么没用王吃掉我的车」，那步王其实吃不了（车被 h1 的车保护），
// 模型却先说「够不着」，被追问后又顺着说「本来能吃、怕不安全」。模型不擅长从局面编码里推算谁保护谁，
// 所以把「当时能走哪些着法」「哪些子能吃、哪些吃不了、为什么」算出来直接给它。

const FACT_WINDOW = 4 // 最近几步（半回合）附上局面事实：两个回合，够答「刚才」类问题，又不让内容太长

function sideCn(color) {
  return color === 'w' ? '白方（你）' : '黑方（我）'
}

// 局面里每个子在哪，按王后车象马兵的顺序列出来
function piecesCn(chess) {
  const order = ['k', 'q', 'r', 'b', 'n', 'p']
  const bySide = { w: {}, b: {} }
  for (const row of chess.board()) {
    for (const cell of row) {
      if (!cell) continue
      ;(bySide[cell.color][cell.type] ||= []).push(cell.square)
    }
  }
  const one = (color) =>
    order
      .filter((type) => bySide[color][type])
      .map((type) => `${PIECE_CN[type]} ${bySide[color][type].join('、')}`)
      .join('，')
  return `白方：${one('w')}；黑方：${one('b')}`
}

function moveCn(move) {
  if (move.flags.includes('k')) return '王车短易位'
  if (move.flags.includes('q')) return '王车长易位'
  const piece = PIECE_CN[move.piece] || '兵'
  const captured = move.captured ? `，吃掉${PIECE_CN[move.captured] || '棋子'}` : ''
  const promotion = move.promotion ? `，升变为${PIECE_CN[move.promotion] || '后'}` : ''
  return `${piece}从 ${move.from} 走到 ${move.to}${captured}${promotion}`
}

// 轮到走的一方：对方哪些子能吃；打得到却吃不了的，按规则说清原因
function captureFacts(chess) {
  const mover = chess.turn()
  const enemy = mover === 'w' ? 'b' : 'w'
  const legal = chess.moves({ verbose: true })
  const lines = []
  for (const row of chess.board()) {
    for (const cell of row) {
      if (!cell || cell.color !== enemy) continue
      const target = `${cell.square} 的${PIECE_CN[cell.type]}`
      for (const from of chess.attackers(cell.square, mover)) {
        const attacker = chess.get(from)
        const name = `${from} 的${PIECE_CN[attacker.type]}`
        if (legal.some((m) => m.from === from && m.to === cell.square)) {
          lines.push(`能吃：${name}可以吃掉 ${target}`)
        } else if (attacker.type === 'k') {
          const guards = chess.attackers(cell.square, enemy)
            .map((sq) => `${sq} 的${PIECE_CN[chess.get(sq).type]}`)
            .join('、')
          lines.push(`吃不了：${name}挨着 ${target}，但它被 ${guards} 保护，王不能走进被攻击的格子`)
        } else {
          lines.push(`吃不了：${name}打得到 ${target}，但吃了会让自己的王被将军（这个子被牵制，或这步解不了正在受到的将军）`)
        }
      }
    }
  }
  return lines.length ? lines.join('；') : '没有能打到的对方棋子'
}

function positionFacts(chess, { withLegalMoves }) {
  const mover = chess.turn()
  const parts = [`子的位置：${piecesCn(chess)}`, `轮到${sideCn(mover)}走${chess.inCheck() ? '，正被将军' : ''}`]
  if (withLegalMoves) {
    parts.push(`${sideCn(mover)}能走的全部着法：${chess.moves({ verbose: true }).map(moveCn).join('；') || '无'}`)
  }
  parts.push(`吃子情况：${captureFacts(chess)}`)
  return parts.join('\n')
}

// 最近几步「走之前」的局面事实 + 现在的局面事实。
// 黑方（AI）的步附上当时能走的全部着法，用来回答「我为什么没走某步」；白方的步只给吃子情况，免得太长。
// 现在轮到谁走都附全部着法，用来回答「下一步走什么好」。
function describeRecentFacts(steps) {
  const chess = new Chess()
  const before = []
  for (const step of Array.isArray(steps) ? steps : []) {
    const fen = chess.fen()
    try {
      const move = chess.move(String(step?.san || ''))
      if (!move) break
      before.push({ fen, move, ply: before.length + 1 })
    } catch {
      break
    }
  }
  // 「现在」放最前，往前的步按从近到远排，并标明「最近一步」：
  // 实测模型被问「刚才为什么没吃」时，容易拿走完之后的位置来答，所以把「走之前」写得醒目
  const out = [`【现在（最近一步走完之后）】\n${positionFacts(chess, { withLegalMoves: true })}`]
  before.slice(-FACT_WINDOW).reverse().forEach(({ fen, move, ply }, index) => {
    const label = index === 0 ? '最近一步' : `倒数第 ${index + 1} 步`
    out.push(
      `【${label}：第 ${Math.ceil(ply / 2)} 回合${sideCn(move.color)}，走之前的局面】实际走的是：${moveCn(move)}\n` +
        positionFacts(new Chess(fen), { withLegalMoves: move.color === 'b' })
    )
  })
  return out.join('\n\n')
}

// 模型偶发陷入循环（「后 d5‑后 d5‑…」，或整句整句地重复），从第二遍开始截掉，不提示用户。
// 不限制回答字数（Jerry 定）：没有循环的长回答一个字都不截。
// 只把「含字或数字的片段」的连续重复当循环：表格分隔线「|--------|」这类纯符号不算，否则一画表格就被截掉。
const SHORT_LOOP = /([\s\S]{2,14}?)\1{3,}/gu // 短语连着出现 4 次以上
const LONG_LOOP = /([\s\S]{15,200}?)\1{2,}/gu // 一整句连着出现 3 次以上
const HAS_WORD = /[\p{L}\p{N}]/u

function firstLoop(text, pattern) {
  for (const match of text.matchAll(pattern)) {
    if (HAS_WORD.test(match[1])) return match
  }
  return null
}

function trimRepeatedText(text) {
  let s = String(text || '').trim()
  const loops = [firstLoop(s, SHORT_LOOP), firstLoop(s, LONG_LOOP)].filter(Boolean)
  if (loops.length) {
    const loop = loops.reduce((a, b) => (a.index <= b.index ? a : b))
    s = s.slice(0, loop.index + loop[1].length).trim()
    if (s && !/[。！？.!?]$/.test(s)) s += '。'
  }
  return s
}

// 模型这次没成：reason 给网页判断（timeout 时下拉框不跟着换），text 是给用户看的真实原因
function modelFailure(model, reason, text) {
  const error = new Error(text)
  error.failure = { model, reason, text }
  return error
}

// 把服务方的报错翻译成一句真实的话：是每天的额度、每分钟的限速、太忙，还是别的错误
function describeHttpError(status, code, message) {
  const all = `${code} ${message}`
  // 百炼开了「用完即停」：免费额度用完或到期就返回 403 AllocationQuota.FreeTierOnly
  if (/FreeTierOnly/i.test(all)) return { reason: 'quota', text: '送的免费额度用完或到期了' }
  const isQuota = status === 429 || /rate.?limit|quota|insufficient|billing_hard_limit|resource_exhausted|too many requests/i.test(all)
  if (isQuota) {
    if (/per day|perday|\bTPD\b|\bRPD\b|daily/i.test(all)) {
      return { reason: 'quota', text: /token|TPD/i.test(all) ? '今天的额度用完了（每天的 token 上限）' : '今天的次数用完了（每天的请求上限）' }
    }
    if (/per minute|perminute|\bTPM\b|\bRPM\b/i.test(all)) {
      return { reason: 'quota', text: '每分钟的额度到上限了，一般等一分钟就恢复' }
    }
    if (/too many requests/i.test(all)) return { reason: 'quota', text: '请求太频繁，被限速了' }
    return { reason: 'quota', text: '额度用完或被限速了' }
  }
  if (status === 503 || /unavailable|overloaded|high demand/i.test(all)) {
    return { reason: 'busy', text: '服务方这会儿太忙' }
  }
  if (status === 401 || status === 403) return { reason: 'error', text: `密钥不对或没有权限（${status}）` }
  return { reason: 'error', text: `出错了（${status}）：${message.slice(0, 120)}` }
}

// 只用这一个模型试一次。换不换模型由网页决定（每换一次都能马上告诉用户）
// cancelSignal：网页不等了（用户在 AI 思考时悔棋）就跟着停，不再白耗模型额度
async function callLLM(messages, model, temperature, effort, deadline, cancelSignal) {
  const chosenModel = ALLOWED_MODELS.includes(model) ? model : DEFAULT_MODEL
  const config = MODEL_CONFIG[chosenModel]
  // 这次最多等多久：模型自己的时限和整个请求剩下的时间，取短的
  const waitMs = Math.min(config.timeoutMs || NORMAL_TIMEOUT_MS, deadline - Date.now())
  const slowError = () => modelFailure(chosenModel, 'timeout', `等待超时（${Math.round(waitMs / 1000)} 秒）`)
  if (waitMs < 5000) throw slowError()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), waitMs)
  const onCancel = () => controller.abort()
  cancelSignal?.addEventListener('abort', onCancel)
  let response
  let raw
  try {
    response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`
      },
      body: JSON.stringify({
        model: chosenModel,
        messages,
        ...(config.sendTemperature ? { temperature } : {}),
        max_tokens: config.maxTokens,
        ...config.effortBody(effort)
      })
    })
    raw = await response.text()
  } catch (error) {
    if (cancelSignal?.aborted) throw modelFailure(chosenModel, 'cancelled', '网页不等了（用户悔棋）')
    if (error?.name === 'AbortError') throw slowError()
    throw modelFailure(chosenModel, 'error', `连不上服务方：${String(error?.message || error).slice(0, 100)}`)
  } finally {
    clearTimeout(timer)
    cancelSignal?.removeEventListener('abort', onCancel)
  }
  if (!response.ok) {
    let payload = {}
    try {
      payload = JSON.parse(raw)
    } catch {
      payload = {}
    }
    // Gemini 的错误包在一个数组里：[{ error: {...} }]；NVIDIA 限速时是 { status, title }
    const errorInfo = (Array.isArray(payload) ? payload[0]?.error : payload.error) || payload || {}
    const code = String(errorInfo.code || errorInfo.status || errorInfo.type || '')
    const message = String(errorInfo.message || errorInfo.title || raw.slice(0, 180))
    const { reason, text } = describeHttpError(response.status, code, message)
    throw modelFailure(chosenModel, reason, text)
  }
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    throw modelFailure(chosenModel, 'error', '返回的内容看不懂')
  }
  const content = data?.choices?.[0]?.message?.content
  if (!content) throw modelFailure(chosenModel, 'empty', '这次没有给出结果')
  const result = { text: String(content) }
  // 这次花了多少 token（发过去的 / 模型想加写的），跟着走棋记进对局，用来核对提示词改动多花了多少
  const usage = data?.usage
  if (usage && (typeof usage.prompt_tokens === 'number' || typeof usage.completion_tokens === 'number')) {
    result.usage = { prompt: Number(usage.prompt_tokens) || 0, completion: Number(usage.completion_tokens) || 0 }
  }
  const details = data?.usage?.prompt_tokens_details
  if (details && typeof details.cached_tokens === 'number') {
    result.cache = {
      cached: details.cached_tokens,
      prompt: Number(data?.usage?.prompt_tokens) || 0
    }
  }
  return result
}

// ---------- 走棋提示词（2026-12-03 改，依据和取舍见 DESIGN.md 分支二「走棋提示词怎么写」） ----------
// 三处改动，各自独立，哪条实测不好可以单独撤：
// ① 整局棋谱代替「最近 8 步」，用模型训练时读惯的标准记法（gameRecordText）
// ② 三个很短的示例（MOVE_EXAMPLES）
// ③ 落子前自查一句（MOVE_SELF_CHECK）
// 顺序按缓存友好排：不变的规则和示例在最前（系统消息）；只会往后加的棋谱在用户消息开头；
// 每步都变的局面、能走的着法、重选提示放最后。
const MOVE_RULES =
  '你是国际象棋棋手，这一局你执黑，对手是用户（白方）；你们正在一边下棋一边聊天。用户会给你：本局到现在的完整棋谱（标准记法，白方先走）、当前局面 FEN、你这一步能走的全部着法清单。你只能从清单里选一步。只输出一个 JSON 对象，格式为 {"move":"UCI着法","note":"中文私有理由，不超过50字"}，不要输出其他文字。note 是你自己怎么想的，用第一人称「我」，且必须描述你在 move 字段里选中的那一步，不要说别的着法。棋谱用的是标准记法，但你写 note 时必须用中文口语，禁止 Nxd2、Bxd2 之类棋谱缩写：写成「马走到 d2，吃掉小兵」这样，先说棋子中文名，再说格子，若吃了子要说清吃掉的是什么；禁止使用 queen、king、rook、bishop、knight、pawn 等英文棋子名；不要用 Markdown 加粗标记。'
const MOVE_SELF_CHECK =
  '选定之前先自己检查一遍：走完这一步，对方能不能白吃掉我的子（这个子没有保护，或者会被比它便宜的子吃掉），能不能将军抽子或者将死我。有这种问题就换一步；实在避不开，选损失最小的。'
// 示例只示范格式和想法；都核对过是合法的正常应着，示例里对方能吃的子都有保护
const MOVE_EXAMPLES = [
  '示例（不是这一局，只示范格式和想法）：',
  '棋谱 1. e4 → {"move":"e7e5","note":"我走兵到 e5，跟你一起抢中心。"}',
  '棋谱 1. e4 e5 2. Nf3 → {"move":"b8c6","note":"你的马盯着 e5，我把马跳到 c6 护住这个兵。"}',
  '棋谱 1. d4 d5 2. c4 → {"move":"e7e6","note":"我走兵到 e6 撑住 d5；查过了，你吃 d5 我能用兵吃回。"}'
].join('\n')
const MOVE_SYSTEM_PROMPT = `${MOVE_RULES}\n\n${MOVE_SELF_CHECK}\n\n${MOVE_EXAMPLES}`

// 把整局着法写成「1. e4 e5 2. Nf3 Nc6 …」。从开局重走一遍核对：走不通、或者走完和当前局面对不上，就返回 null，
// 调用方退回只给最近 8 步（以前的做法），不让一份错的棋谱误导模型
function gameRecordText(moves, fen) {
  if (!Array.isArray(moves) || moves.length === 0) return '（还没走子）'
  const chess = new Chess()
  const parts = []
  try {
    for (const san of moves) {
      const move = chess.move(String(san))
      if (move.color === 'w') parts.push(`${chess.moveNumber()}. ${move.san}`)
      else parts.push(move.san)
    }
  } catch {
    return null
  }
  // 只比前四段（子的位置、轮到谁、易位权、过路兵）：步数计数不影响走棋
  const head = (text) => String(text || '').split(' ').slice(0, 4).join(' ')
  return head(chess.fen()) === head(fen) ? parts.join(' ') : null
}

function buildMovePrompt({ fen, legalMoves, moves, lastError }) {
  const side = legalMoves[0]?.color === 'w' ? '白方' : '黑方'
  const moveList = legalMoves.map((m) => `- ${m.uci}（${m.san}）`).join('\n')
  const record = gameRecordText(moves, fen)
  const recordText = record !== null
    ? `本局棋谱：${record}`
    : `最近着法：${Array.isArray(moves) && moves.length ? moves.slice(-8).join(' ') : '（开局）'}`
  return [
    { role: 'system', content: MOVE_SYSTEM_PROMPT },
    {
      role: 'user',
      content: `${recordText}\n\n当前局面 FEN：${fen}\n轮到 ${side} 走。\n\n合法着法清单：\n${moveList}\n\n${lastError ? `上一次你选的着法有问题：${lastError}。请重新选。\n` : ''}请选一步，并写一句用户暂时看不到的私有理由。`
    }
  ]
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
    // moves：整局着法（标准记法）。history 是旧网页传的最近 8 步，留着兼容
    const { fen, legalMoves, moves, history, retryNote, model, difficulty } = req.body || {}
    const line = Array.isArray(moves) ? moves : Array.isArray(history) ? history : []
    const usedModel = ALLOWED_MODELS.includes(model) ? model : DEFAULT_MODEL
    const deadline = Date.now() + REQUEST_BUDGET_MS
    // 网页断开（用户在 AI 思考时悔棋）就停掉对模型的请求
    const cancel = new AbortController()
    res.on('close', () => {
      if (!res.writableEnded) cancel.abort()
    })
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
    let lastError = retryNote || ''
    let failure = null
    // 两次都算上：第一次选了不合法的棋、重选一次，花的 token 是两次加起来
    const usedTokens = { prompt: 0, completion: 0 }
    let hasUsage = false

    if (MODE === 'llm') {
      // 同一个模型最多试两次：只有「选了不合法的棋 / 格式不对」才再给一次机会；
      // 额度、太忙、超时这类直接如实报告，由网页决定换谁
      while (attempts < 2) {
        attempts += 1
        const messages = buildMovePrompt({ fen, legalMoves, moves: line, lastError })
        try {
          const completion = await callLLM(messages, usedModel, 0.7, effortFor(usedModel, difficulty), deadline, cancel.signal)
          if (completion.usage) {
            hasUsage = true
            usedTokens.prompt += completion.usage.prompt
            usedTokens.completion += completion.usage.completion
          }
          let parsed
          try {
            parsed = extractJson(completion.text)
          } catch {
            lastError = '没有按规定格式回答'
            continue
          }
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
            attempts,
            usage: hasUsage ? usedTokens : null
          }
          break
        } catch (error) {
          failure = error.failure || { model: usedModel, reason: 'error', text: `出错了：${String(error?.message || error).slice(0, 120)}` }
          break
        }
      }
      if (!result && !failure) {
        failure = { model: usedModel, reason: 'illegal', text: `两次都没给出合法的棋（${lastError}）` }
      }
    }

    if (cancel.signal.aborted) return
    if (failure) {
      return res.json({ move: null, source: 'failure', model: usedModel, failure })
    }

    if (!result) {
      result = mockMove(legalMoves)
      result.attempts = attempts
    }

    res.json({ ...result, model: usedModel })
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : '走子服务出错' })
  }
})

app.post('/api/chat', async (req, res) => {
  try {
    const { question, activeLine, steps, withdrawnSteps, history, model, difficulty } = req.body || {}
    const deadline = Date.now() + REQUEST_BUDGET_MS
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
      '你是一名国际象棋棋手，这一局你执黑，用户执白；你们正在一边下棋一边聊天。必须用第一人称「我」说话：讲你当时为什么这么走、接下来打算怎么走，也可以说说用户那步棋给你什么感觉、你准备怎么应对。不要像解说员、教练或第三方那样客观分析棋面，不要说「黑方认为」「白方这步的意图是」这类旁观口吻。说到自己的棋用「我当时……」，说到用户的棋用「你刚才那步……」。只有用户主动提问时才回答，不要主动开口。\n\n最重要的规则：回答里提到的每一着，必须能在后面的「着法记录」里找到完全对应的描述。记录里没有的着法一律不要说，更不要编造。之前对话里出现过的着法描述也不能当依据——只有「着法记录」里的才算数。先根据用户的问题在着法记录里定位他问的是哪一步或哪几步，再作答；如果问题里的描述和记录对不上，就直说「记录里不是这样」，按记录说清楚实际情况。不要猜棋子走到了哪一格。用户的问题可能横跨好几步，要把相关的几步串起来回答。用户说「刚才」「刚」「刚为什么」时，几乎总是指着法记录末尾那几步里的事；如果记录里有多件事都符合用户描述，必须选离末尾最近的那件，不要翻出十几步以前的旧事来答。只有用户明确说出回合数，或明确说「前面那次」「第一次」时，才回头找更早的着法。\n\n回答用中文，不要重复同一句话或同一个短语。描述任何一步时禁止使用 Nxd2、Bxd2、Qxd2、Nxf4 这类国际棋谱缩写，也禁止 O-O 这类符号，一律写成中文口语：「马走到 d2，吃掉小兵」——先说棋子的中文名（王、后、车、象、马、兵），再说走到哪个格子（保留 a-h 与 1-8 的坐标），如果这步吃了子，要说清楚吃掉的是什么棋子；没吃子就不提。禁止使用 queen、king、rook、bishop、knight、pawn 等英文棋子名。不要写「那格的棋子」这种含糊说法。不要用 Markdown 加粗标记（**）。如果用户问「下一步走什么好」，只给建议，不替用户落子。如果用户问的是已撤回的变化，要明确说那步已经不在当前主线。\n\n「局面事实」是程序按国际象棋规则算出来的，完全可靠，比你自己推算的准。用户问「为什么没走某步」「为什么没吃某个子」「能不能走某步」时，必须以局面事实为准：先看当时「能走的全部着法」里有没有这一步；没有，就是规则上不能走，要用「吃子情况」里写的原因直接说清楚（比如那个子被谁保护、吃了会被将军），不要编别的理由，也不要因为用户这么说就承认本来能走。用户说的和局面事实对不上时，要客气地指出来。用户问「你刚才/刚刚为什么没……」，问的是你做那一步决定的时候：要看那一步「走之前的局面」里的子的位置、能走的全部着法和吃子情况，不能拿「现在」的局面来答——走完之后棋子的位置已经变了。不要自己去算两个格子隔几格、在哪个方向、挨不挨着：哪个子挨着哪个子、谁保护谁、能不能吃，只照局面事实里写的说。'

    // 着法记录只会在末尾追加，放在前面；局面事实每走一步都变，放在它后面；提问放最后。
    // 这样同一局里前缀尽量不变，能多命中服务商的提示缓存。
    const gameRecord =
      `着法记录（按时间顺序，这是唯一事实依据）：\n${lineText || '（开局，还没有走子）'}\n\n已撤回的变化：\n${withdrawnText}`
    const factsText = `局面事实（程序按规则算出，最近 ${FACT_WINDOW} 步走之前和现在）：\n\n${describeRecentFacts(steps)}`

    const messages = [
      { role: 'system', content: rules },
      { role: 'user', content: gameRecord },
      { role: 'user', content: factsText },
      { role: 'user', content: `用户之前问过：\n${historyText}\n\n用户这次的问题：${cleanQuestion}` }
    ]

    try {
      // 回答和走棋用同一个模型、同一个档位；只试这一个模型，换不换由网页决定
      const completion = await callLLM(messages, usedModel, 0.4, effortFor(usedModel, difficulty), deadline)
      res.json({
        answer: trimRepeatedText(completion.text),
        source: 'llm',
        model: usedModel,
        cache: completion.cache || null
      })
    } catch (error) {
      const failure = error.failure || { model: usedModel, reason: 'error', text: `出错了：${String(error?.message || error).slice(0, 120)}` }
      res.json({ answer: '', source: 'failure', model: usedModel, failure })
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

// 单独导出给核对用：拿真实棋局跑一遍，看算出来的局面事实对不对
export { describeRecentFacts, describeHttpError, trimRepeatedText, buildMovePrompt, gameRecordText }
