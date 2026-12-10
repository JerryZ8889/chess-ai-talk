import test from 'node:test'
import assert from 'node:assert/strict'
import { Chess } from 'chess.js'
import { addNode, buildActiveGame, createInitialState, getUndoTargetId, normalizeState } from '../src/lib/gameTree.js'
import { compareLines, describeBlackCapture, hintFor, moveEffects, teachingPoints, playUci, uciOf, verifyLine } from '../src/lib/chessAnalysis.js'
import { CLASSICS, classicGameAt, matchingClassic } from '../src/lib/classics.js'
import { answerCenterQuestion, localCoachAnswer, questionTarget, readCoachFacts, resolveCandidate } from '../src/lib/coach.js'
import { parseInfo } from '../src/lib/stockfish.js'
import { summarizeGame } from '../src/lib/gameStorage.js'

function gameWith(...san) {
  const chess = new Chess()
  for (const move of san) chess.move(move, { strict: true })
  return chess
}

test('黑方吃子说明使用走子和被吃棋子的实际类型', () => {
  const rook = new Chess('r3k3/8/P7/8/8/8/8/7K b - - 0 1')
  assert.equal(describeBlackCapture(playUci(rook, 'a8a6')), '黑车吃掉白兵')
  const check = gameWith('e4', 'e5', 'Bc4', 'Bc5', 'a3', 'Bxf2+')
  assert(check.inCheck())
  assert.equal(describeBlackCapture(check.history({ verbose: true }).at(-1)), '黑象吃掉白兵')
  const enPassant = gameWith('a3', 'e5', 'a4', 'e4', 'd4', 'exd3')
  assert.equal(describeBlackCapture(enPassant.history({ verbose: true }).at(-1)), '黑兵吃掉白兵')
  const quiet = gameWith('e4', 'd5', 'exd5', 'Qxd5', 'Nf3', 'Qe4+')
  assert(quiet.inCheck())
  assert.equal(describeBlackCapture(quiet.history({ verbose: true }).at(-1)), '')
  assert.equal(describeBlackCapture(gameWith('e4', 'd5', 'exd5').history({ verbose: true }).at(-1)), '')
})

test('程序校验大小易位及经过格子被攻击时的限制', () => {
  const fen = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1'
  assert.equal(playUci(new Chess(fen), 'e1g1').san, 'O-O')
  assert.equal(playUci(new Chess(fen), 'e1c1').san, 'O-O-O')
  const attacked = new Chess('r3k2r/8/8/8/8/5r2/8/R3K2R w KQkq - 0 1')
  assert.equal(playUci(attacked, 'e1g1'), null)
  assert.equal(resolveCandidate(new Chess(fen), '为什么没短易位？').move, 'e1g1')
  assert.equal(resolveCandidate(attacked, '能不能短易位？').illegal, '短易位')
  assert.equal(playUci(attacked, 'e1c1').san, 'O-O-O')
})

test('吃过路兵只在下一手合法，升变四种选择都校验', () => {
  const game = gameWith('e4', 'a6', 'e5', 'd5')
  assert.equal(playUci(game, 'e5d6').flags, 'e')
  assert.equal(game.get('d5'), undefined)
  const expired = gameWith('e4', 'a6', 'e5', 'd5', 'Nf3', 'Nf6')
  assert.equal(playUci(expired, 'e5d6'), null)
  const white = '7k/P7/8/8/8/8/8/7K w - - 0 1'
  for (const piece of 'qrbn') assert.equal(playUci(new Chess(white), `a7a8${piece}`).promotion, piece)
  assert.equal(playUci(new Chess(white), 'a7a8'), null)
  assert.equal(playUci(new Chess(white), 'a7a8x'), null)
  assert.equal(playUci(new Chess(white), ['a7a8q']), null)
})

test('正确区分将死、逼和、将军、子力不足及 50 回合和棋', () => {
  const mate = gameWith('f3', 'e5', 'g4', 'Qh4#')
  assert(mate.isCheckmate())
  assert(!mate.isDraw())
  assert(new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1').isStalemate())
  assert(new Chess('7k/8/8/8/8/8/8/6BK w - - 0 1').isInsufficientMaterial())
  const check = gameWith('e4', 'd5', 'Bb5+')
  assert(check.inCheck())
  assert(!check.isGameOver())
  const fifty = new Chess('7k/8/8/8/8/8/8/R6K w - - 99 50')
  playUci(fifty, 'a1a2')
  assert(fifty.isDrawByFiftyMoves())
})

test('旧存档恢复重放主线，三次重复和悔棋由历史决定', () => {
  let state = createInitialState()
  const chess = new Chess()
  for (const san of ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1', 'Ng8']) {
    const move = chess.move(san)
    const ply = chess.history().length
    state = addNode(state, {
      ...move, id: `ply-${ply}`, parentId: state.currentId, ply,
      moveNumber: Math.ceil(ply / 2), children: [], fenBefore: move.before,
      fenAfter: move.after, privateNote: '旧模型笔记', source: 'llm'
    })
  }
  const restored = normalizeState(JSON.parse(JSON.stringify(state)))
  assert(buildActiveGame(Chess, restored).isThreefoldRepetition())
  assert(!new Chess(chess.fen()).isThreefoldRepetition())
  assert.equal(summarizeGame({ id: 'test-01', state: restored }).status, 'draw')
  assert.equal(restored.nodes['ply-8'].privateNote, '旧模型笔记')
  assert.equal(getUndoTargetId(restored), 'ply-6')
})

test('引擎评分、将死与候选变化校验', () => {
  const parsed = parseInfo('info depth 10 seldepth 13 multipv 1 score cp 38 nodes 272 pv d2d4 d7d5 c2c4')
  assert.deepEqual(parsed, { depth: 10, rank: 1, score: { kind: 'cp', value: 38 }, pv: ['d2d4', 'd7d5', 'c2c4'] })
  assert.equal(parseInfo('info depth 10 multipv 1 score cp 38 upperbound pv d2d4'), null)
  assert.deepEqual(parseInfo('info depth 9 multipv 1 score mate -2 pv h1g1').score, { kind: 'mate', value: -2 })
  const game = new Chess()
  assert.equal(verifyLine(game, parsed.pv).length, 3)
  assert.equal(verifyLine(game, ['e2e4', 'd2d4']).length, 0)
  assert.equal(game.history().length, 0)
  assert.equal(compareLines(parsed, { depth: 10, score: { kind: 'cp', value: -200 } }), 'miss')
  assert.equal(compareLines(parsed, { depth: 10, score: { kind: 'cp', value: 19 } }), 'close')
  assert.equal(compareLines(parsed, { depth: 9, score: { kind: 'cp', value: -200 } }), null)
  assert.equal(compareLines(parsed, { depth: 10, score: { kind: 'mate', value: -1 } }), 'mate')
})

test('走法效果从落子前后推导，标明有威胁的棋子受到新保护', () => {
  const game = gameWith('e4', 'e5', 'Nf3')
  const move = playUci(game, 'b8c6')
  assert.equal(moveEffects(move).at(0), '落子后，c6 的马新保护了 e5 的兵。')
  assert.match(moveEffects(move).at(-1), /控制.*d4/)
  const open = playUci(gameWith('e4'), 'e7e5')
  assert.match(teachingPoints(open).at(0), /占住了中心的 e5.*d4/)
  const wing = playUci(gameWith('e4'), 'a7a6')
  assert.match(teachingPoints(wing).at(0), /a6 的兵能攻击 b5/)
  assert.match(answerCenterQuestion({ actual: open }, '落下后控制了哪些中心格？'), /e5 的兵控制 d4.*占据.*e5/)
  assert.equal(answerCenterQuestion({ actual: open }, '黑方为什么这么走？'), '')
  const opera = CLASSICS[0]
  const replies = opera.moves.slice(opera.startPly + 1)
  assert.match(teachingPoints(opera.answer, replies)[0], /唯一合法应手.*将死/)
})

test('白方提示先给观察对象，具体走法单列', () => {
  const fen = new Chess().fen()
  const hint = hintFor(fen, { move: 'e2e4', lines: [{ pv: ['e2e4', 'e7e5'] }] })
  assert.match(hint.text, /e2/)
  assert.doesNotMatch(hint.text, /e4/)
  assert.match(hint.move, /e4/)
  assert.match(hint.variation, /e5/)
})

test('追问锚定历史或撤回着法，比较合法候选并剔除非法变化', () => {
  const white = { moveNumber: 1, color: 'w' }
  const black = { moveNumber: 1, color: 'b' }
  assert(questionTarget([white, black], [], '第 1 回合怎么走的？').clarify)
  assert.equal(questionTarget([white, black], [], '第 1 回合黑方为什么没走 c5？').node, black)
  assert.equal(questionTarget([white], [black], '悔棋前黑方那步').node, black)
  assert.equal(questionTarget([white, black], [], '现在怎么样？').node, undefined)
  assert.equal(questionTarget([white, black], [], '我下一步该怎么走？').advice, true)
  const moves = ['e2e4', 'e7e5', 'g1f3']
  const facts = readCoachFacts({
    moves, focus: 2, hypothesis: 'c7c5',
    comparison: { best: 'e7e5', played: 'c7c5' },
    lines: [
      { pv: ['e7e5', 'g1f3'], depth: 10, score: { kind: 'cp', value: 5 } },
      { pv: ['c7c5', 'g1f3'], depth: 10, score: { kind: 'cp', value: 19 } },
      { pv: ['g1f3'] }
    ],
    withdrawn: true
  })
  assert.equal(facts.game.turn(), 'b')
  assert.equal(facts.game.history().length, 1)
  assert.equal(facts.lines.length, 2)
  assert.equal(facts.actual.san, 'e5')
  assert.match(localCoachAnswer(facts), /已.*撤回.*合法.*接近/)
  assert.equal(resolveCandidate(facts.game, '为什么没走 c7 到 c5？').move, 'c7c5')
  assert.equal(resolveCandidate(facts.game, '为什么没走 Nc6？').move, 'b8c6')
  assert.equal(resolveCandidate(facts.game, '为什么没走 Nf3？').illegal, 'Nf3')
  assert.equal(readCoachFacts({ moves: ['e2e4', 'g1f3'] }), null)
  assert.equal(readCoachFacts({ moves, focus: 4 }), null)
})

test('王不能吃受保护的棋子', () => {
  const game = new Chess('7k/8/8/8/8/4r3/4r3/4K3 w - - 0 1')
  const result = resolveCandidate(game, '能不能走 e1 到 e2？')
  assert.equal(result.illegal, 'e1e2')
  assert.match(result.reason, /e2 受对方棋子保护/)
})

test('经典棋谱逐手可重放，题目回合、参考答案和终局一致', () => {
  for (const [index, entry] of CLASSICS.entries()) {
    const expected = [{ length: 33, color: 'w', san: 'Qb8+', fullMove: 16 }, { length: 82, color: 'b', san: 'Be6', fullMove: 17 }][index]
    assert.equal(entry.ucis.length, expected.length)
    const setup = classicGameAt(entry, entry.startPly)
    assert.equal(setup.moveNumber(), expected.fullMove)
    assert.equal(setup.turn(), expected.color)
    assert.equal(playUci(setup, uciOf(entry.answer)).san, expected.san)
    const final = classicGameAt(entry, entry.ucis.length)
    assert(final.isCheckmate())
    assert.notEqual(final.turn(), expected.color)
    assert.equal(matchingClassic(entry.moves.slice(0, 4)).id, entry.id)
    assert.equal(matchingClassic(entry.moves.slice(0, 13)), null)
  }
})
