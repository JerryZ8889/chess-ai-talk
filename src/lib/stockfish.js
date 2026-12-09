import { Chess } from 'chess.js'
import { playUci, uciOf, verifyLine } from './chessAnalysis.js'

export const PLAY_SETTINGS = {
  easy: { skill: 0, depth: 5, time: 180, multi: 4 },
  medium: { skill: 9, depth: 10, time: 430, multi: 4 }
}
const ANALYSIS = { skill: 20, depth: 10, time: 950, multi: 1 }
const ENGINE_URL = '/stockfish/stockfish-19-lite-single.js'
const COMMAND_TIMEOUT_MS = 12_000

export function parseInfo(text) {
  const match = /^info depth (\d+).*? multipv (\d+) score (cp|mate) (-?\d+)(?: (lowerbound|upperbound))?.*? pv (.+)$/.exec(text)
  if (!match || match[5]) return null
  return {
    depth: Number(match[1]),
    rank: Number(match[2]),
    score: { kind: match[3], value: Number(match[4]) },
    pv: match[6].trim().split(/\s+/).slice(0, 6)
  }
}

function startEngine(signal) {
  signal?.throwIfAborted()
  const worker = new Worker(ENGINE_URL)
  let pending = null
  let failure = null
  const stop = (error) => {
    if (failure) return
    failure = error
    worker.terminate()
    pending?.reject(error)
  }
  const abort = () => stop(signal.reason)
  signal?.addEventListener('abort', abort, { once: true })
  worker.onerror = () => stop(new Error('浏览器无法启动 Stockfish'))
  worker.onmessage = ({ data }) => {
    if (typeof data !== 'string') return
    for (const line of data.trim().split(/\r?\n/)) {
      if (pending?.handle(line)) break
    }
  }

  function command(commands, match, onLine = () => {}) {
    return new Promise((resolve, reject) => {
      if (failure) return reject(failure)
      const timer = setTimeout(() => stop(new Error('Stockfish 计算超时')), COMMAND_TIMEOUT_MS)
      const finish = (callback, value) => {
        clearTimeout(timer)
        pending = null
        callback(value)
      }
      pending = {
        reject: (error) => finish(reject, error),
        handle: (line) => {
          const result = match(line)
          if (result) {
            finish(resolve, result)
            return true
          }
          onLine(line)
          return false
        }
      }
      try {
        for (const text of commands) worker.postMessage(text)
      } catch (error) {
        stop(error)
      }
    })
  }

  return {
    command,
    close() {
      signal?.removeEventListener('abort', abort)
      stop(new Error('Stockfish 已关闭'))
    }
  }
}

async function withEngine(signal, fn) {
  const engine = startEngine(signal)
  try {
    await engine.command(['uci'], (line) => line === 'uciok')
    return await fn(engine)
  } finally {
    engine.close()
  }
}

async function search(engine, game, settings, onlyMove) {
  const history = game.history({ verbose: true })
  const initial = history[0]?.before || game.fen()
  const prefix = history.length ? ` moves ${history.map(uciOf).join(' ')}` : ''
  const restriction = onlyMove ? ` searchmoves ${onlyMove}` : ''
  const ranks = new Map()
  await engine.command([
    'ucinewgame',
    'setoption name Hash value 16',
    `setoption name Skill Level value ${settings.skill}`,
    `setoption name MultiPV value ${settings.multi}`,
    'isready'
  ], (line) => line === 'readyok')
  const result = await engine.command([
    `position fen ${initial}${prefix}`,
    `go depth ${settings.depth} movetime ${settings.time}${restriction}`
  ], (line) => /^bestmove (\S+)/.exec(line), (line) => {
    const info = parseInfo(line)
    if (info) ranks.set(info.rank, info)
  })
  const [move] = verifyLine(game, [result[1]])
  if (!move || (onlyMove && result[1] !== onlyMove)) throw new Error('引擎未返回可用的走法')
  const lines = [...ranks.values()].sort((a, b) => a.rank - b.rank)
    .filter((line) => verifyLine(game, line.pv).length === line.pv.length)
  return { move: result[1], lines }
}

export function calculateMove(game, difficulty, signal) {
  return withEngine(signal, (engine) => search(engine, game, PLAY_SETTINGS[difficulty] || ANALYSIS))
}

export function analyzeChoices(game, choices, signal, { identifyBest = true } = {}) {
  return withEngine(signal, async (engine) => {
    const best = identifyBest ? await search(engine, game, ANALYSIS) : null
    const lines = best ? [...best.lines] : []
    for (const move of new Set(choices)) {
      if (lines.some((line) => line.pv[0] === move)) continue
      const copy = new Chess(game.fen())
      if (!playUci(copy, move)) continue
      const result = await search(engine, game, ANALYSIS, move)
      lines.push(...result.lines.filter((line) => line.pv[0] === move))
    }
    return { best: best?.move || null, lines }
  })
}
