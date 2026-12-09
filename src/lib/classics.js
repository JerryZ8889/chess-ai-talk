import { Chess } from 'chess.js'
import { playUci, uciOf } from './chessAnalysis.js'

export const CLASSICS = [
  {
    id: 'opera',
    title: '歌剧院之局',
    players: '保罗·莫菲 对 布伦瑞克公爵与伊苏阿尔伯爵',
    year: 1858,
    theme: '强制将杀',
    source: 'https://en.wikipedia.org/wiki/Opera_Game',
    startPly: 30,
    question: '轮到白方。看黑王有哪些退路，能不能用连续将军结束对局？',
    hint: '先看 g5 的象控制了哪些格子，再找白后能从哪里将军。',
    lesson: '白后到 b8 将军，迫使黑马离开 d7。白车随后沿 d 线到底将死。算弃子时，先确认对手有哪些合法应手，再判断下一次将军能否封住退路。',
    pgn: '1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0'
  },
  {
    id: 'century',
    title: '世纪之局',
    players: '唐纳德·伯恩 对 鲍比·费舍尔',
    year: 1956,
    theme: '先手反击',
    source: 'https://en.wikipedia.org/wiki/The_Game_of_the_Century_(chess)',
    startPly: 33,
    question: '轮到黑方。黑后正受攻击。除了撤后，有没有能让白方忙于应付的走法？',
    hint: '看看 g4 的黑象能否参与反击。试着计算白方吃后后，你能否立刻用将军夺回先手。',
    lesson: '黑象到 e6 后，白象若吃掉 b6 的后，黑象便能吃 c4 的象并将军，接下来黑马配合连续将军并赢回子力。子被攻击时，先把将军与强制应手一道算进去。',
    pgn: '1. Nf3 Nf6 2. c4 g6 3. Nc3 Bg7 4. d4 O-O 5. Bf4 d5 6. Qb3 dxc4 7. Qxc4 c6 8. e4 Nbd7 9. Rd1 Nb6 10. Qc5 Bg4 11. Bg5 Na4 12. Qa3 Nxc3 13. bxc3 Nxe4 14. Bxe7 Qb6 15. Bc4 Nxc3 16. Bc5 Rfe8+ 17. Kf1 Be6 18. Bxb6 Bxc4+ 19. Kg1 Ne2+ 20. Kf1 Nxd4+ 21. Kg1 Ne2+ 22. Kf1 Nc3+ 23. Kg1 axb6 24. Qb4 Ra4 25. Qxb6 Nxd1 26. h3 Rxa2 27. Kh2 Nxf2 28. Re1 Rxe1 29. Qd8+ Bf8 30. Nxe1 Bd5 31. Nf3 Ne4 32. Qb8 b5 33. h4 h5 34. Ne5 Kg7 35. Kg1 Bc5+ 36. Kf1 Ng3+ 37. Ke1 Bb4+ 38. Kd1 Bb3+ 39. Kc1 Ne2+ 40. Kb1 Nc3+ 41. Kc1 Rc2# 0-1'
  }
].map((entry) => {
  const game = new Chess()
  game.loadPgn(entry.pgn, { strict: true })
  const moves = game.history({ verbose: true })
  return { ...entry, moves, ucis: moves.map(uciOf), answer: moves[entry.startPly] }
})

export function classicGameAt(entry, ply) {
  const game = new Chess()
  for (const move of entry.ucis.slice(0, ply)) playUci(game, move)
  return game
}

export function matchingClassic(nodes) {
  if (nodes.length < 4 || nodes.length > 12) return null
  return CLASSICS.find((entry) => nodes.every((node, index) => node.san === entry.moves[index]?.san)) || null
}
