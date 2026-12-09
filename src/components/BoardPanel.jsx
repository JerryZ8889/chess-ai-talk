import { Chessboard } from 'react-chessboard'
import { PIECE_IMAGES } from '../lib/pieces.js'

// 颜色见 DESIGN.md 分支九
const LIGHT_SQUARE = '#EEF6FD'
const DARK_SQUARE = '#9CC8EE'
const LAST_MOVE_LIGHT = '#FBEFA6'
const LAST_MOVE_DARK = '#EFD877'
const SELECTED = 'rgba(255, 196, 0, 0.55)'
const TARGET_DOT = 'radial-gradient(circle, rgba(20, 116, 208, 0.45) 21%, transparent 22%)'

// a1 是深格：列 a–h 记 0–7，(列 + 行号) 为奇数就是深格
function isDarkSquare(square) {
  return (square.charCodeAt(0) - 97 + Number(square[1])) % 2 === 1
}

const pieceImgStyle = {
  width: '100%',
  height: '100%',
  padding: '6%',
  boxSizing: 'border-box',
  display: 'block',
  pointerEvents: 'none',
  userSelect: 'none'
}

const pieces = Object.fromEntries(
  Object.entries(PIECE_IMAGES).map(([key, src]) => [
    key,
    () => <img src={src} alt="" draggable={false} style={pieceImgStyle} />
  ])
)

export default function BoardPanel({
  fen,
  orientation = 'white',
  lastMove,
  selectedSquare,
  legalTargets,
  onSquareClick,
  onPieceDrop,
  onDragStart,
  onDragCancel,
  canDrag,
  disabled
}) {
  const squareStyles = {}

  if (lastMove?.from) {
    for (const square of [lastMove.from, lastMove.to]) {
      squareStyles[square] = {
        backgroundColor: isDarkSquare(square) ? LAST_MOVE_DARK : LAST_MOVE_LIGHT
      }
    }
  }

  if (selectedSquare) {
    squareStyles[selectedSquare] = {
      ...(squareStyles[selectedSquare] || {}),
      backgroundColor: SELECTED
    }
  }

  for (const square of legalTargets || []) {
    squareStyles[square] = {
      ...(squareStyles[square] || {}),
      backgroundImage: TARGET_DOT
    }
  }

  const options = {
    position: fen,
    boardOrientation: orientation,
    squareStyles,
    lightSquareStyle: { backgroundColor: LIGHT_SQUARE },
    darkSquareStyle: { backgroundColor: DARK_SQUARE },
    pieces,
    showNotation: false,
    animationDurationInMs: 220,
    allowDragging: !disabled,
    canDragPiece: ({ piece }) => !disabled && canDrag(piece),
    onSquareClick: ({ square, piece }) => {
      if (!disabled) onSquareClick({ square, piece })
    },
    onPieceDrop: ({ sourceSquare, targetSquare }) => {
      if (disabled || !targetSquare) return false
      return onPieceDrop({ sourceSquare, targetSquare })
    },
    onPieceDrag: ({ piece, square }) => {
      if (!disabled && canDrag(piece) && square) onDragStart(square)
    },
    onPieceDragCancel: () => onDragCancel()
  }

  return <Chessboard options={options} />
}

export function BoardFrame({ orientation = 'white', ...props }) {
  const ranks = orientation === 'black' ? '12345678' : '87654321'
  const files = orientation === 'black' ? 'hgfedcba' : 'abcdefgh'
  return (
    <div className="board-coords">
      <div className="rank-labels" aria-hidden="true">
        {[...ranks].map((rank) => <span key={rank}>{rank}</span>)}
      </div>
      <div className="board-frame">
        <BoardPanel orientation={orientation} {...props} />
      </div>
      <div />
      <div className="file-labels" aria-hidden="true">
        {[...files].map((file) => <span key={file}>{file}</span>)}
      </div>
    </div>
  )
}
