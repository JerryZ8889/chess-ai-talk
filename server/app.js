import 'dotenv/config'
import express from 'express'
import fs from 'node:fs'
import { Chess } from 'chess.js'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import { findUserById, findUserByName, publicUser } from './users.js'
import { moveEffects, teachingPoints, uciOf, verifyLine } from '../src/lib/chessAnalysis.js'
import { answerCenterQuestion, localCoachAnswer, readCoachFacts } from '../src/lib/coach.js'
import { summarizeGame } from '../src/lib/gameStorage.js'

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
    effortBody: (effort) => ({ enable_thinking: true, reasoning_effort: effort === 'low' ? 'low' : 'high' })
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

app.get('/api/games', requireUser, async (req, res) => {
  if (!supabase) return res.status(503).json({ error: '云端保存还没有配置好' })
  try {
    const { data, error } = await supabase
      .from('games')
      .select('id, state, created_at, updated_at')
      .eq('owner', req.user.id)
      .order('updated_at', { ascending: false })
    if (error) throw error
    res.json({ games: (data || []).map((row) => summarizeGame({
      id: row.id, state: row.state || {}, createdAt: row.created_at, updatedAt: row.updated_at
    })).filter(Boolean) })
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
async function callLLM(messages, model, temperature, effort, deadline, cancelSignal, { maxTokens } = {}) {
  const chosenModel = ALLOWED_MODELS.includes(model) ? model : DEFAULT_MODEL
  const config = MODEL_CONFIG[chosenModel]
  // 这次最多等多久：模型自己的时限和整个请求剩下的时间，取短的
  const waitMs = Math.min(config.timeoutMs || NORMAL_TIMEOUT_MS, deadline - Date.now())
  const slowError = () => modelFailure(chosenModel, 'timeout', `等待超时（${Math.round(waitMs / 1000)} 秒）`)
  if (waitMs < 5000) throw slowError()
  cancelSignal?.throwIfAborted()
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
        max_tokens: maxTokens || config.maxTokens,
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

function mockChat({ question }) {
  const q = String(question || '').trim()
  if (/下一步|怎么走|建议|走什么|该走/.test(q)) {
    return '轮到你走了。我倒是想看看你会不会先把中心占住；我自己接下来打算把王前那点隐患补一补，你走完我再想怎么应对。'
  }
  return '我记着这盘棋的每一步。你可以直接问我哪一步为什么那么走，或者把这好几步连起来问。'
}

app.post('/api/move', (_req, res) => {
  res.status(410).json({ error: '走棋已移到浏览器，请刷新页面后继续' })
})

const COACH_RULES = `你是中文国际象棋教练。对局中可以用黑方第一人称交流，练习中称白方和黑方。
根据程序核对过的局面和短变化回答。区分已发生的着法与可能的变化，区分合法、受保护和会被吃回。
可以解释走法的效果、威胁、防守、出子、子力配合、开放线路和可复用的检查方法。不要假装知道引擎或棋手当时的真实动机。
走法、棋子、吃子、升变、将军和将死都以给出的事实或变化为准。不添加未经核对的新变着。两步接近时可以说明都可行。
用中文棋子名称和格子。同一事实只说一次。答两到三句，约 140 字以内，不使用 Markdown 或棋谱缩写。
仔细看讲解锚点。引用早先的某步时，先按落子前的局面说明，不得把实战走完才出现的棋子位置当作落子前。`

app.post('/api/coach', requireUser, async (req, res) => {
  const payload = req.body || {}
  const question = typeof payload.question === 'string' ? payload.question.trim() : ''
  const automatic = payload.intent === 'turn'
  if (!['turn', 'question', 'exercise'].includes(payload.intent) || question.length > 1500 || (!automatic && !question)) {
    return res.status(400).json({ error: '讲解请求不完整' })
  }
  const facts = readCoachFacts(payload)
  const exercise = payload.intent === 'exercise'
  if (!facts || (automatic && facts.actual?.color !== 'b') || (exercise && !facts.actual)) {
    return res.status(400).json({ error: '棋谱或讲解局面无效' })
  }
  if (!automatic && !exercise) {
    const direct = facts.alternative ? localCoachAnswer(facts) : answerCenterQuestion(facts, question)
    if (direct) return res.json({ answer: direct, source: 'program' })
  }
  if (MODE !== 'llm') return res.status(503).json({ error: '当前使用程序分析' })
  const cancel = new AbortController()
  res.on('close', () => {
    if (!res.writableEnded) cancel.abort()
  })

  const model = ALLOWED_MODELS.includes(payload.model) ? payload.model : DEFAULT_MODEL
  const focused = facts.actual && /(?:为什么|为何)(?:要)?(?:这样走|这么走|走这一步|走这步)/.test(question)
  if (automatic || exercise || focused) {
    const actual = facts.actual
    const selected = facts.lines.find((line) => line.pv[0] === uciOf(actual))
    const continuation = selected ? verifyLine(facts.game, selected.pv).slice(1) : []
    const points = teachingPoints(actual, continuation)
    const options = points.map((point, index) => `${index + 1}. ${point}`).join('\n')
    try {
      const { text } = await callLLM([
        { role: 'system', content: '你是国际象棋教练。从程序已核实的观察点里选出最值得初学者关注的一条。只输出该观察点的数字编号。' },
        { role: 'user', content: `实战着法：${moveCn(actual)}。\n${options}${focused ? `\n用户问：${question}` : ''}` }
      ], model, 0.2, 'low', Date.now() + 15_000, cancel.signal, { maxTokens: 1400 })
      const choice = /^\s*(\d+)[.。]?\s*$/.exec(text)?.[1]
      const answer = points[Number(choice) - 1]
      if (!answer) return res.status(502).json({ error: '讲解没有选中已核对的观察点' })
      if (!cancel.signal.aborted) return res.json({
        answer: facts.withdrawn ? `这一步已经撤回。${answer}` : answer, source: 'llm', model
      })
    } catch (error) {
      if (!cancel.signal.aborted) res.status(502).json({ error: error.failure?.text || '讲解暂时不可用' })
    }
    return
  }

  const history = facts.history.map((move, index) => `第 ${Math.floor(index / 2) + 1} 回合${move.color === 'w' ? '白' : '黑'}方 ${moveCn(move)}`).join('\n')
  const details = [
    facts.withdrawn ? '正在讨论已撤回的分支。' : '',
    facts.actual ? `讲解锚点是该步落子前。实战走法：${moveCn(facts.actual)}。` : '讲解锚点是最后一步走完后的当前局面。',
    positionFacts(facts.game, { withLegalMoves: true }),
    ...(facts.actual ? moveEffects(facts.actual) : []),
    facts.actual ? `实战落子后：${positionFacts(new Chess(facts.actual.after), { withLegalMoves: false })}` : '',
    facts.alternative ? `玩家提到的合法假设：${moveCn(facts.alternative)}。` : '',
    facts.bestLine ? `比较的第一种走法：${facts.bestLine.text}。` : '',
    facts.playedLine ? `比较的第二种走法：${facts.playedLine.text}。` : '',
    facts.verdict === 'close' ? '两条比较着法的评估接近。' : '',
    facts.verdict === 'miss' || facts.verdict === 'mate' ? '第一种走法明显更好。' : '',
    facts.reverse === 'miss' || facts.reverse === 'mate' ? '第二种走法明显更好。' : '',
    ...facts.lines.map((line) => `一种引擎变化：${line.text}`)
  ].filter(Boolean).join('\n')
  const previous = Array.isArray(payload.questions) ? payload.questions.slice(-4)
    .map((item) => typeof item === 'string' ? item.slice(0, 400) : '').filter(Boolean).join('\n') : ''
  const instruction = `之前的提问（只作语言背景）：${previous || '无'}\n当前问题：${question}\n围绕该局面简短作答。若缺少证据，说明还需要哪个具体回合或格子。`
  try {
    const { text } = await callLLM([
      { role: 'system', content: COACH_RULES },
      { role: 'user', content: `实战棋谱：\n${history || '开局'}\n\n${details}\n\n${instruction}` }
    ], model, 0.3, effortFor(model, 'easy'),
    Date.now() + 25_000, cancel.signal, { maxTokens: 2600 })
    const answer = trimRepeatedText(text).trim()
    const allowedSquares = new Set((history + details).match(/\b[a-h][1-8]\b/g) || [])
    const unknown = (answer.match(/\b[a-z][0-9]\b/gi) || []).some((square) => !allowedSquares.has(square))
    const notation = /\b(?:[KQRBN][a-h1-8]{0,2}x?[a-h][1-8]|[a-h]x[a-h][1-8])\b/.test(answer)
    if (!answer || unknown || notation || answer.length > 260) {
      return res.status(502).json({ error: '讲解没有通过内容校验' })
    }
    if (!cancel.signal.aborted) res.json({ answer, source: 'llm', model })
  } catch (error) {
    if (!cancel.signal.aborted) res.status(502).json({ error: error.failure?.text || '讲解暂时不可用' })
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
export { describeRecentFacts, describeHttpError, trimRepeatedText }
