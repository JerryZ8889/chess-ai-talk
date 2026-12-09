import { Chess } from 'chess.js'
import { buildGameAt, normalizeState } from './gameTree.js'

export const gameStorageKey = (userId, gameId) => `chess-ai-talk-state-v2:${userId}:${gameId}`

export function summarizeGame({ id, state, createdAt, updatedAt }) {
  const current = state.nodes?.[state.currentId]
  if (!current?.ply) return null
  const game = buildGameAt(Chess, state.nodes, state.currentId)
  const status = game.isCheckmate() ? (game.turn() === 'w' ? 'lost' : 'won')
    : game.isDraw() ? 'draw' : game.turn() === 'w' ? 'turn' : 'paused'
  return {
    id, status, createdAt, updatedAt,
    fen: current.fenAfter,
    lastMove: { from: current.from, to: current.to },
    moveNumber: current.moveNumber,
    chats: (state.messages || []).filter((message) => message.role === 'user').length
  }
}

export function localGameSummaries(userId) {
  const prefix = gameStorageKey(userId, '')
  const games = []
  for (const key of Object.keys(localStorage)) {
    const id = key.slice(prefix.length)
    if (!key.startsWith(prefix) || !/^[A-Za-z0-9_-]{6,64}$/.test(id)) continue
    try {
      const state = normalizeState(JSON.parse(localStorage.getItem(key)))
      if (!state) continue
      const meta = JSON.parse(localStorage.getItem(`${key}:meta`))
      const createdAt = state.nodes.root.createdAt
      const game = summarizeGame({ id, state, createdAt, updatedAt: meta?.changedAt || createdAt })
      if (game) games.push(game)
    } catch {
      // 一个坏掉的本机存档不会挡住其他对局。
    }
  }
  return games.sort((a, b) => b.updatedAt - a.updatedAt)
}
