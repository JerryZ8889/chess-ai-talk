import { Chess } from 'chess.js'

const CENTER = ['d4', 'e4', 'd5', 'e5']
const PIECE_CN = { p: '兵', n: '马', b: '象', r: '车', q: '后', k: '王' }
export const uciOf = (move) => `${move.from}${move.to}${move.promotion || ''}`

export function playUci(game, uci) {
  if (typeof uci !== 'string' || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) return null
  try {
    const move = game.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci[4]
    })
    if (uciOf(move) === uci) return move
    game.undo()
    return null
  } catch {
    return null
  }
}

export function describeMove(move) {
  const check = move.san.endsWith('#') ? '，将死' : move.san.endsWith('+') ? '，将军' : ''
  if (move.flags.includes('k')) return `王车短易位${check}`
  if (move.flags.includes('q')) return `王车长易位${check}`
  const capture = move.captured ? `，吃掉${PIECE_CN[move.captured]}` : ''
  const promote = move.promotion ? `，升变为${PIECE_CN[move.promotion]}` : ''
  return `${PIECE_CN[move.piece]}从 ${move.from} 到 ${move.to}${capture}${promote}${check}`
}

export function describeBlackCapture(move) {
  if (move?.color !== 'b' || !move.captured) return ''
  return `黑${PIECE_CN[move.piece]}吃掉白${PIECE_CN[move.captured]}`
}

export function moveEffects(move) {
  const before = new Chess(move.before)
  const after = new Chess(move.after)
  const enemy = after.turn()
  const changed = after.board().flat().filter((piece) => piece && piece.square !== move.to
    && after.attackers(piece.square, move.color).includes(move.to)
    && !before.attackers(piece.square, move.color).includes(move.from))
  const defended = changed.filter((piece) => piece.color === move.color
    && after.attackers(piece.square, enemy).length)
  const targets = changed.filter((piece) => piece.color !== move.color && piece.type !== 'k')
  const name = (piece) => `${piece.square} 的${PIECE_CN[piece.type]}`
  const control = CENTER.filter((square) => after.attackers(square, move.color).includes(move.to)
    && !before.attackers(square, move.color).includes(move.from))
  const centerEffect = CENTER.includes(move.to)
    ? `这步占住了中心的 ${move.to}${control.length ? `，新控制了 ${control.join('、')}` : ''}。`
    : control.length ? `移动后的棋子新控制了中心的 ${control.join('、')}。` : ''
  return [
    defended.length ? `落子后，${move.to} 的${PIECE_CN[move.promotion || move.piece]}新保护了 ${defended.map(name).join('、')}。` : '',
    targets.length ? `这枚棋子新攻击了 ${targets.map(name).join('、')}。能否安全吃子仍要看实际应手。` : '',
    centerEffect
  ].filter(Boolean)
}

export function describeCenterControl(move) {
  const after = new Chess(move.after)
  const controlled = CENTER.filter((square) => after.attackers(square, move.color).includes(move.to))
  const piece = `${move.to} 的${PIECE_CN[move.promotion || move.piece]}`
  const occupied = CENTER.includes(move.to) ? `。它还占据了中心的 ${move.to}` : ''
  const attacks = controlled.length ? `控制 ${controlled.join('、')}` : '没有直接攻击中心四格'
  return `这步走完后，${piece}${attacks}${occupied}。`
}

export function teachingPoints(move, continuation = []) {
  const [reply, finish] = continuation
  const after = new Chess(move.after)
  const points = []
  if (after.isCheckmate()) {
    points.push('这一步已经将死。看将杀时，可以逐项检查王能否逃走、能否吃掉将军的子、能否挡住攻击。')
  } else if (after.inCheck()) {
    const forced = reply && after.moves().length === 1
    const end = finish?.san.endsWith('#') ? `随后${describeMove(finish)}。` : ''
    points.push(forced
      ? `这一步将军，对方唯一合法应手是${describeMove(reply)}。${end || '算将军时，先把对方能走的应手数清楚。'}`
      : '这一步将军。计算后续时，先把对方能走的解将方式列出来，再找下一步。')
  }
  if (move.captured && reply?.captured && reply.to === move.to) {
    points.push(`在一种可能的应手里，对方可以${describeMove(reply)}。算这次交换时，要把对方吃回后双方少了什么子一起算进去。`)
  }
  if (move.flags.includes('k') || move.flags.includes('q')) {
    points.push('易位把王从中心移向边侧，也把车带到更靠近中心的位置。开局可以先把出子和王的安全一起安排。')
  }
  for (const effect of moveEffects(move)) {
    const principle = effect.includes('保护') ? '判断一个子能不能吃，先找保护它的棋子，再核对对方能否吃回。'
      : effect.includes('攻击') ? '下棋时先找新的攻击目标，再算对手最直接的回应。'
        : '开局看中心时，留意棋子踩在哪一格，也留意它能攻击哪些格。'
    points.push(`${effect}${principle}`)
  }
  if (move.captured) points.push(`这一步吃掉了对方的${PIECE_CN[move.captured]}。想吃子时，接着检查对方的将军和吃回。`)
  if (!points.length && move.piece === 'p' && !move.promotion) {
    const [file, rank] = move.to
    const next = Number(rank) + (move.color === 'w' ? 1 : -1)
    const squares = [file.charCodeAt(0) - 1, file.charCodeAt(0) + 1]
      .filter((column) => column >= 97 && column <= 104)
      .map((column) => `${String.fromCharCode(column)}${next}`)
    if (squares.length) points.push(`走到 ${move.to} 的兵能攻击 ${squares.join('、')}。看边兵时，留意它改变了对手哪些落点的安全性。`)
  }
  if (!points.length) {
    points.push(`${describeMove(move)}。复盘这种走法时，先检查对手下一手能将军、能吃子，还是有别的直接威胁。`)
  }
  return points
}

export function verifyLine(game, pv, limit = 6) {
  if (!Array.isArray(pv) || !pv.length || pv.length > 30) return []
  const moves = []
  try {
    for (const uci of pv.slice(0, limit)) {
      if (game.isGameOver()) return []
      const move = playUci(game, uci)
      if (!move) return []
      moves.push(move)
    }
    return moves
  } finally {
    moves.forEach(() => game.undo())
  }
}

export function formatLine(fen, pv) {
  return verifyLine(new Chess(fen), pv)
    .map((move) => `${move.color === 'w' ? '白' : '黑'}方${describeMove(move)}`)
    .join(' → ')
}

export function compareLines(best, played) {
  if (!best || !played || best.depth !== played.depth || best.depth < 8) return null
  const left = best.score
  const right = played.score
  if (!left || !right) return null
  if (left.kind === 'cp' && right.kind === 'cp') {
    const loss = left.value - right.value
    if (left.value > -350 && loss >= 150) return 'miss'
    if (Math.abs(loss) <= 35) return 'close'
    return null
  }
  if (right.kind === 'mate' && right.value < 0 && (left.kind === 'mate' ? left.value > 0 : left.value > -350)) {
    return 'mate'
  }
  return left.kind === 'mate' && left.value === right.value ? 'close' : null
}

export function hintFor(fen, result) {
  const game = new Chess(fen)
  const [move] = verifyLine(game, [result.move])
  if (!move) return null
  const target = `${move.from} 的${PIECE_CN[move.piece]}`
  const text = game.inCheck()
    ? `先考虑怎么解除将军，看看 ${target} 能做什么。`
    : move.san.endsWith('#') || move.san.endsWith('+')
      ? `看看 ${target} 有没有可以将军的走法。`
      : move.captured
        ? `看看 ${target} 能吃到哪个子，再想对方能不能吃回来。`
        : move.promotion
          ? `看看 ${target} 能不能走到底线。`
          : `先看看 ${target} 有哪些落点，再想对手最直接的应对。`
  const line = result.lines.find((item) => item.pv[0] === result.move)
  return { text, move: describeMove(move), variation: line && formatLine(fen, line.pv) }
}
