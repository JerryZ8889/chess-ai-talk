import { Chess } from 'chess.js'
import { describeMove, formatLine, teachingPoints, verifyLine } from './chessAnalysis.js'
import { makeNodeId } from './gameTree.js'

export const roundLessonId = (nodeId) => `lesson:${nodeId}`

function describeRound(node) {
  const uci = node.uci || `${node.from}${node.to}${node.promotion || ''}`
  const fallback = { actual: node.san || '', effect: '', variation: '' }
  try {
    const game = new Chess(node.fenBefore)
    const [move] = verifyLine(game, [uci])
    if (!move) return fallback
    const line = node.engineLines?.find((item) => item.pv?.[0] === uci)
    const variation = line?.pv.length > 1 ? formatLine(node.fenBefore, line.pv) : ''
    const continuation = variation ? verifyLine(game, line.pv).slice(1) : []
    return { actual: describeMove(move), effect: teachingPoints(move, continuation)[0], variation }
  } catch {
    return fallback
  }
}

export function createRoundLesson(node, model, repeated = false) {
  return {
    id: repeated ? makeNodeId() : roundLessonId(node.id),
    role: 'lesson',
    nodeId: node.id,
    time: repeated ? Date.now() : node.createdAt,
    repeated,
    status: model ? 'queued' : 'program',
    model: model || null,
    ...describeRound(node)
  }
}

export function updateRoundLesson(state, id, edit) {
  const index = state.messages.findIndex((message) => message.id === id && message.role === 'lesson')
  if (index === -1) return state
  const current = state.messages[index]
  if (!state.nodes[current.nodeId]) return state
  const next = edit(current)
  if (next === current) return state
  const messages = [...state.messages]
  messages[index] = next
  return { ...state, messages }
}

export function chatTimeline(messages, blackNodes) {
  const originals = new Set(messages.filter((message) => message.role === 'lesson' && !message.repeated)
    .map((message) => message.nodeId))
  const older = blackNodes.filter((node) => !originals.has(node.id)).map((node) => createRoundLesson(node))
  return [...older, ...messages].sort((a, b) => (a.time || 0) - (b.time || 0))
}
