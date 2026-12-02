import { stepLabel } from '../lib/gameTree.js'

// 逐步记录：棋盘和对话区下面单独一整行，左边和棋盘卡对齐。棋步只读，不能点（见 DESIGN.md 分支四）。

function WithdrawnChip({ node }) {
  return (
    <div className="move-chip withdrawn" title={stepLabel(node)}>
      <span className="move-index">{node.moveNumber}.</span>
      <span className="move-san">{node.san}</span>
      <span className="withdrawn-mark">已撤回</span>
    </div>
  )
}

// 主线按回合排成一行一回合：回合号 + 白方一步 + 黑方一步
function groupByTurn(nodes) {
  const turns = []
  for (const node of nodes) {
    let turn = turns[turns.length - 1]
    if (!turn || turn.moveNumber !== node.moveNumber || (node.color === 'w' && turn.w)) {
      turn = { moveNumber: node.moveNumber, w: null, b: null }
      turns.push(turn)
    }
    turn[node.color === 'b' ? 'b' : 'w'] = node
  }
  return turns
}

function TurnChip({ node }) {
  if (!node) return <span className="move-chip empty" aria-hidden="true" />
  return (
    <span className="move-chip" title={stepLabel(node)}>
      {node.san}
    </span>
  )
}

export default function MoveRecord({ activeNodes, withdrawnNodes }) {
  return (
    <section className="move-section">
      <h3>逐步记录</h3>
      {activeNodes.length === 0 && <span className="muted">还没走棋</span>}
      {activeNodes.length > 0 && (
        <div className="move-list">
          {groupByTurn(activeNodes).map((turn, index) => (
            <div className="move-turn" key={`${turn.moveNumber}-${index}`}>
              <span className="move-index">{turn.moveNumber}.</span>
              <TurnChip node={turn.w} />
              <TurnChip node={turn.b} />
            </div>
          ))}
        </div>
      )}

      {withdrawnNodes.length > 0 && (
        <div className="withdrawn-section">
          <h4>已撤回的变化</h4>
          <div className="move-list">
            {withdrawnNodes.map((node) => (
              <WithdrawnChip key={node.id} node={node} />
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
