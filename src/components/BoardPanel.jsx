import { Chessboard } from 'react-chessboard'

export default function BoardPanel({
  fen,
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
    squareStyles[lastMove.from] = { backgroundColor: 'rgba(246, 199, 73, 0.32)' }
    squareStyles[lastMove.to] = { backgroundColor: 'rgba(246, 199, 73, 0.42)' }
  }

  if (selectedSquare) {
    squareStyles[selectedSquare] = {
      ...(squareStyles[selectedSquare] || {}),
      backgroundColor: 'rgba(246, 199, 73, 0.65)'
    }
  }

  for (const square of legalTargets || []) {
    squareStyles[square] = {
      ...(squareStyles[square] || {}),
      background:
        'radial-gradient(circle, rgba(26, 122, 84, 0.55) 24%, rgba(26, 122, 84, 0) 26%)'
    }
  }

  const options = {
    position: fen,
    boardOrientation: 'white',
    squareStyles,
    showNotation: true,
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
