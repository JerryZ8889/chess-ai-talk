import { Chess } from 'chess.js'
import { describeCenterControl, describeMove, compareLines, moveEffects, playUci, uciOf, verifyLine } from './chessAnalysis.js'
import { getPathToRoot } from './gameTree.js'

const CN_PIECES = { 兵: 'p', 马: 'n', 象: 'b', 车: 'r', 后: 'q', 王: 'k' }

export function questionTarget(active, withdrawn, question) {
  const isWithdrawn = /撤回|悔棋前/.test(question)
  const round = /第\s*(\d+)\s*(?:回合|手)/.exec(question)
  const side = /白方|我刚才|我那步|我这步|我的走法/.test(question) ? 'w'
    : /黑方|电脑|你刚才|你那步|你这步|你为什么/.test(question) ? 'b' : null
  const advice = /下一[步手]|怎么走好|走什么好|该怎么走|该走哪|推荐.*走/.test(question)
  const candidate = /为什么.*(?:没|不)|能不能|可不可以|可以.*吗|能走.*吗|换成|如果.*(?:走|吃|易位)/.test(question)
  if (advice && !round && !isWithdrawn) return { advice: true, candidate: false }
  const pool = isWithdrawn ? withdrawn : active
  if (round) {
    const matches = pool.filter((node) => node.moveNumber === Number(round[1]) && (!side || node.color === side))
    if (matches.length !== 1) return { clarify: matches.length ? '你想问这回合的白方还是黑方？可以加上棋子和格子。' : '棋谱里找不到这一步。请补一下回合数和白方或黑方。' }
    return { node: matches[0], candidate, withdrawn: isWithdrawn }
  }
  if (!side && !isWithdrawn && !/刚才|那一步|那步/.test(question) &&
    (/现在|当前/.test(question) || (candidate && /能不能|可不可以|可以.*吗|能走.*吗/.test(question)))) return { candidate }
  const node = [...pool].reverse().find((item) => !side || item.color === side)
  return { node, candidate, withdrawn: isWithdrawn }
}

export function lineToNode(state, id = state.currentId) {
  return getPathToRoot(state.nodes, id).slice(1).map((node) => node.uci || `${node.from}${node.to}${node.promotion || ''}`)
}

export function resolveCandidate(game, question, actual) {
  const legal = game.moves({ verbose: true })
  const text = question.replaceAll('×', 'x').replaceAll('О', 'O')
  if (/易位/.test(text)) {
    const wantsShort = /短易位|王翼|王侧/.test(text)
    const wantsLong = /长易位|后翼|后侧/.test(text)
    const options = legal.filter((move) => (move.flags.includes('k') && !wantsLong) ||
      (move.flags.includes('q') && !wantsShort))
    if (options.length === 1) return { move: uciOf(options[0]) }
    if (options.length > 1) return { clarify: '这里两边都可以易位。你想问短易位还是长易位？' }
    return { illegal: wantsShort ? '短易位' : wantsLong ? '长易位' : '王车易位' }
  }
  const squares = [...text.matchAll(/\b[a-h][1-8]/gi)].map((match) => match[0].toLowerCase())
  const san = text.match(/(?:O-O(?:-O)?|[KQRBN](?:[a-h1-8]{0,2})x?[a-h][1-8][+#]?|[a-h]x[a-h][1-8](?:=[QRBN])?[+#]?|[a-h][1-8]=[QRBN][+#]?)/)?.[0]
  const uci = text.match(/\b[a-h][1-8]\s*[-–→到至]?\s*[a-h][1-8][qrbn]?\b/i)?.[0]
    ?.toLowerCase().replace(/[^a-h1-8qrbn]/g, '')
  if (uci || san) {
    const match = legal.find((move) => uci === uciOf(move) || (san && move.san.replace(/[+#]$/, '') === san.replace(/[+#]$/, '')))
    return match ? { move: uciOf(match) } : {
      illegal: uci || san,
      reason: uci ? explainIllegalCapture(game, uci.slice(2, 4), uci.slice(0, 2)) : ''
    }
  }
  const wording = /(?:没(?:有)?|不|能不能|可不可以|可以|如果|换成)(.+)/.exec(text)?.[1] || text
  const pieceName = /[兵马象车后王]/.exec(wording)?.[0]
  const piece = pieceName && CN_PIECES[pieceName]
  const destination = squares.at(-1)
  const capturedName = /吃(?:掉)?(?:我的|你的|对方(?:的)?|白方(?:的)?|黑方(?:的)?)?(?:小)?([兵马象车后王])/.exec(wording)?.[1]
  const sourceType = capturedName && !/[用拿让]?[兵马象车后王][^兵马象车后王]*吃/.test(wording) ? null : piece
  if (!destination && !capturedName) return { clarify: '你想比较哪一步？可以写出棋子的起点和终点，比如「g8 到 f6」。' }
  const from = squares.length > 1 ? squares[0] : null
  const moves = legal.filter((move) =>
    (!destination || move.to === destination) && (!from || move.from === from) &&
    (!sourceType || move.piece === sourceType) && (!capturedName || move.captured === CN_PIECES[capturedName]) &&
    (destination || uciOf(move) !== actual)
  )
  if (moves.length === 1) return { move: uciOf(moves[0]) }
  if (moves.length > 1) return { clarify: '这里有多种合法走法。请告诉我你指的是哪个起点和终点。' }
  const target = destination || (capturedName && findUniqueEnemy(game, CN_PIECES[capturedName]))
  return {
    illegal: destination ? `${sourceType ? pieceName : '棋子'}到 ${destination}` : `吃掉对方的${capturedName}`,
    reason: target ? explainIllegalCapture(game, target, from, sourceType) : ''
  }
}

function findUniqueEnemy(game, type) {
  const found = game.board().flat().filter((piece) => piece?.type === type && piece.color !== game.turn())
  return found.length === 1 ? found[0].square : null
}

function explainIllegalCapture(game, target, from, type) {
  const victim = game.get(target)
  if (!victim || victim.color === game.turn()) return ''
  const attackers = game.attackers(target, game.turn())
    .filter((square) => (!from || square === from) && (!type || game.get(square).type === type))
  if (attackers.length !== 1) return ''
  const [square] = attackers
  const piece = game.get(square)
  const guards = game.attackers(target, victim.color)
  if (piece.type === 'k' && guards.length) return `${target} 受对方棋子保护，王不能走入受攻击的格子。`
  return game.inCheck() ? '当时还需要解除将军。'
    : '这枚棋子虽然能攻击那个格子，但这步会让己方王被将军。'
}

export function readCoachFacts({ moves, focus, lines, comparison, hypothesis, withdrawn }) {
  if (!Array.isArray(moves) || moves.length > 4096) return null
  if (focus != null && (!Number.isInteger(focus) || focus < 1 || focus > moves.length)) return null
  const game = new Chess()
  const history = []
  let position
  for (const [index, uci] of moves.entries()) {
    if (index + 1 === focus) {
      position = new Chess()
      for (const played of history) playUci(position, uciOf(played))
    }
    const move = playUci(game, uci)
    if (!move) return null
    history.push(move)
  }

  const actual = focus == null ? null : history[focus - 1]
  position ||= game
  const best = typeof comparison?.best === 'string' ? comparison.best : null
  const selected = typeof comparison?.played === 'string' ? comparison.played : null
  const verified = (Array.isArray(lines) ? lines : []).slice(0, 8).flatMap((line) => {
    const replayed = verifyLine(position, line?.pv)
    if (!replayed.length) return []
    const score = line.score
    const validScore = (score?.kind === 'cp' || score?.kind === 'mate') &&
      Number.isInteger(score.value) && Math.abs(score.value) <= 32_000
    return [{
      pv: replayed.map(uciOf),
      text: replayed.map((move) => `${move.color === 'w' ? '白' : '黑'}方${describeMove(move)}`).join(' → '),
      score: validScore ? score : null,
      depth: Number.isInteger(line.depth) ? line.depth : 0
    }]
  })
  const bestLine = verified.find((line) => line.pv[0] === best)
  const playedLine = verified.find((line) => line.pv[0] === selected)
  const verdict = compareLines(bestLine, playedLine)
  const reverse = compareLines(playedLine, bestLine)
  const alternative = typeof hypothesis === 'string' ? verifyLine(position, [hypothesis])[0] : null
  return { history, game: position, actual, lines: verified, bestLine, playedLine, verdict, reverse, alternative, withdrawn: withdrawn === true }
}

export function answerCenterQuestion(facts, question) {
  if (!facts?.actual || !/(?:控制|攻击).{0,8}(?:哪些|哪几个|什么)中心格/.test(question)) return ''
  return `${facts.withdrawn ? '这一步已经撤回。' : ''}${describeCenterControl(facts.actual)}`
}

export function localCoachAnswer(facts) {
  if (!facts) return ''
  const { actual, alternative, bestLine, playedLine, verdict, reverse, withdrawn, lines, game } = facts
  const context = withdrawn ? '这一步已经撤回。' : ''
  if (alternative && actual && uciOf(alternative) === uciOf(actual)) {
    return `${context}你说的正是实战走法。${describeMove(actual)}。`
  }
  if (alternative && actual && bestLine && playedLine) {
    const change = verdict === 'close' ? '引擎对两步的评价接近。'
      : verdict === 'miss' || verdict === 'mate' ? '这次分析显示，实战走法更有利。'
      : reverse === 'miss' || reverse === 'mate' ? '这次分析显示，假设走法更有利。' : ''
    const actualEffect = moveEffects(actual).at(0)
    const otherEffect = moveEffects(alternative).at(0)
    const effects = [actualEffect ? `实战：${actualEffect}` : '', otherEffect ? `如果改走这一步：${otherEffect}` : ''].filter(Boolean)
    return [
      `${context}${describeMove(alternative)}是合法的。${change}`,
      ...effects,
      `实战走法的一种后续：${bestLine.text}`,
      `假设走法的可能后续：${playedLine.text}`
    ].join('\n')
  }
  if (alternative) {
    return `${context}${describeMove(alternative)}是合法的。${actual ? `实战走的是${describeMove(actual)}。` : ''}`
  }
  if (actual) {
    const line = lines.find((candidate) => candidate.pv[0] === uciOf(actual))
    const effect = moveEffects(actual).at(0) || ''
    return `${context}实战走的是${describeMove(actual)}。${effect}${line?.pv.length > 1 ? `\n一种可能的变化：${line.text}。` : ''}`
  }
  if (bestLine) return `可以考虑这条走法：${bestLine.text}。`
  if (game.isCheckmate()) return '现在已经将死，棋局结束。'
  if (game.isGameOver()) return '这局已结束，可以回看前面的某一步。'
  return game.inCheck() ? '当前一方被将军。先看如何应将。' : '可以指定一个回合，或问一个起点和终点明确的走法。'
}

export async function requestCoach(user, payload, model, signal) {
  const response = await fetch('/api/coach', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Chess-User': user.id },
    body: JSON.stringify({ ...payload, model }),
    signal
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok || !data.answer) throw new Error(data.error || '讲解暂时不可用')
  return data
}
