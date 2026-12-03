export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
export const ROOT_ID = 'root'

export function createInitialState() {
  return {
    nodes: {
      [ROOT_ID]: {
        id: ROOT_ID,
        parentId: null,
        children: [],
        ply: 0,
        moveNumber: 0,
        color: null,
        from: null,
        to: null,
        promotion: null,
        san: null,
        uci: null,
        fenBefore: null,
        fenAfter: START_FEN,
        privateNote: null,
        legalMoves: [],
        qa: [],
        createdAt: Date.now()
      }
    },
    currentId: ROOT_ID,
    focusId: null,
    messages: []
  }
}

export function getPathToRoot(nodes, id) {
  const path = []
  let cursor = id
  while (cursor && nodes[cursor]) {
    path.unshift(nodes[cursor])
    cursor = nodes[cursor].parentId
  }
  return path
}

export function getActivePath(state) {
  return getPathToRoot(state.nodes, state.currentId)
}

export function getActiveNodes(state) {
  return getActivePath(state).filter((node) => node.id !== ROOT_ID)
}

export function getAllNodesInOrder(nodes) {
  const result = []
  const walk = (id) => {
    const node = nodes[id]
    if (!node) return
    for (const childId of node.children || []) {
      const child = nodes[childId]
      if (!child) continue
      result.push(child)
      walk(childId)
    }
  }
  walk(ROOT_ID)
  return result
}

export function getWithdrawnNodes(state) {
  const activeIds = new Set(getActivePath(state).map((node) => node.id))
  return getAllNodesInOrder(state.nodes).filter((node) => !activeIds.has(node.id))
}

export function isNodeActive(state, id) {
  return getActivePath(state).some((node) => node.id === id)
}

export function addNode(state, node) {
  const parent = state.nodes[node.parentId]
  if (!parent) return state
  return {
    ...state,
    nodes: {
      ...state.nodes,
      [parent.id]: { ...parent, children: [...(parent.children || []), node.id] },
      [node.id]: node
    },
    currentId: node.id,
    focusId: node.id
  }
}

export function getUndoTargetId(state) {
  const activeNodes = getActiveNodes(state)
  if (activeNodes.length === 0) return null
  const last = activeNodes[activeNodes.length - 1]
  if (last.color === 'b' && activeNodes.length >= 2) {
    return activeNodes[activeNodes.length - 2].parentId
  }
  return last.parentId
}

export function makeNodeId() {
  return `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

export function stepLabel(node) {
  if (!node || node.id === ROOT_ID) return '开局'
  const side = node.color === 'w' ? '白方' : '黑方'
  return `第 ${node.moveNumber} 回合 ${side} ${node.san}`
}

// 从开局把走到 id 这一步的棋重走一遍，得到带完整历史的对局。
// 判「三次重复」必须这样：只拿眼前一个局面建出来的对局，不知道之前出现过哪些局面，永远判不出重复。
// 记录万一对不上（重走到某步走不通），退回只看眼前局面，至少不让页面崩掉。
export function buildGameAt(Chess, nodes, id) {
  const path = getPathToRoot(nodes, id).filter((node) => node.id !== ROOT_ID)
  const game = new Chess()
  try {
    for (const node of path) {
      game.move({ from: node.from, to: node.to, promotion: node.promotion || undefined })
    }
    return game
  } catch {
    return new Chess(nodes[id]?.fenAfter || START_FEN)
  }
}

export function buildActiveGame(Chess, state) {
  return buildGameAt(Chess, state.nodes, state.currentId)
}

export function normalizeState(parsed) {
  if (!parsed?.nodes?.[ROOT_ID] || !parsed.nodes[parsed.currentId]) return null
  return {
    nodes: parsed.nodes,
    currentId: parsed.currentId,
    focusId: parsed.nodes[parsed.focusId] ? parsed.focusId : parsed.currentId,
    messages: Array.isArray(parsed.messages) ? parsed.messages : []
  }
}

export function loadState(storageKey) {
  try {
    const raw = localStorage.getItem(storageKey)
    if (!raw) return createInitialState()
    return normalizeState(JSON.parse(raw)) || createInitialState()
  } catch {
    return createInitialState()
  }
}
