import { Chess } from 'chess.js'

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
  return [
    defended.length ? `落子后，${move.to} 的${PIECE_CN[move.promotion || move.piece]}新保护了${defended.map(name).join('、')}。` : '',
    targets.length ? `这枚棋子新攻击了${targets.map(name).join('、')}。能否安全吃子仍要看实际应手。` : ''
  ].filter(Boolean)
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
