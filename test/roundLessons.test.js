import test from 'node:test'
import assert from 'node:assert/strict'
import { Chess } from 'chess.js'
import { addNode, createInitialState, getWithdrawnNodes, normalizeState } from '../src/lib/gameTree.js'
import { chatTimeline, createRoundLesson, updateRoundLesson } from '../src/lib/roundLessons.js'

function movesWithHistory() {
  let state = createInitialState()
  const game = new Chess()
  const nodes = ['e4', 'e5', 'Nf3', 'Nc6'].map((san, index) => {
    const move = game.move(san)
    const node = {
      ...move, id: String(index + 1), parentId: state.currentId, ply: index + 1,
      moveNumber: Math.floor(index / 2) + 1, children: [], createdAt: (index + 1) * 100,
      fenBefore: move.before, fenAfter: move.after
    }
    state = addNode(state, node)
    return node
  })
  return { state, black: [nodes[1], nodes[3]] }
}

test('旧棋局的程序讲解插入原时间顺序，不改存档', () => {
  const { state, black } = movesWithHistory()
  state.messages = [{ id: 'q', role: 'user', text: '为什么？', time: 250 }]
  const timeline = chatTimeline(state.messages, black)
  assert.deepEqual(timeline.map((item) => item.id), ['lesson:2', 'q', 'lesson:4'])
  assert.equal(timeline[0].actual, '兵从 e7 到 e5')
  assert.match(timeline[0].effect, /中心/)
  assert.equal(state.messages.length, 1)
})

test('迟到的讲解原地更新，重讲保留为独立消息', () => {
  const { state, black } = movesWithHistory()
  const first = createRoundLesson(black[0], 'first-model')
  const second = createRoundLesson(black[1], 'first-model')
  const repeated = createRoundLesson(black[0], 'second-model', true)
  assert.notEqual(first.id, repeated.id)
  assert.equal(repeated.nodeId, first.nodeId)
  state.messages = [first, { id: 'q', role: 'user', time: 250 }, second, repeated]
  const secondDone = updateRoundLesson(state, second.id, (item) => ({ ...item, status: 'done', text: '第二回合' }))
  const bothDone = updateRoundLesson(secondDone, first.id, (item) => ({ ...item, status: 'done', text: '第一回合' }))
  const restored = normalizeState(JSON.parse(JSON.stringify(bothDone)))
  const timeline = chatTimeline(restored.messages, black)
  assert.deepEqual(timeline.map((item) => item.id), [first.id, 'q', second.id, repeated.id])
  assert.equal(timeline[0].text, '第一回合')
  assert.equal(timeline[2].text, '第二回合')
  assert.equal(timeline[3].model, 'second-model')
})

test('悔棋分支中的讲解和模型状态随棋局一起恢复', () => {
  const { state, black } = movesWithHistory()
  const lesson = createRoundLesson(black[1], 'model')
  state.messages = [lesson]
  state.currentId = black[0].id
  const restored = normalizeState(JSON.parse(JSON.stringify(state)))
  assert(getWithdrawnNodes(restored).some((node) => node.id === lesson.nodeId))
  const updated = updateRoundLesson(restored, lesson.id, (item) => ({ ...item, status: 'done', text: '已撤回的回合讲解' }))
  assert.equal(updated.currentId, black[0].id)
  assert.equal(updated.messages[0].text, '已撤回的回合讲解')
  assert.equal(updateRoundLesson(updated, 'missing', () => lesson), updated)
})
