import { PIECE_IMAGES } from '../lib/pieces.js'

const FILES = 'abcdefgh'

// 对局列表卡片上的小棋盘：只看不点，按 FEN 摆子，上一步两格标黄
export default function MiniBoard({ fen, lastMove }) {
  const rows = String(fen || '').split(' ')[0].split('/')
  const marked = new Set(lastMove ? [lastMove.from, lastMove.to] : [])
  const squares = []

  rows.forEach((row, r) => {
    let c = 0
    for (const ch of row) {
      if (/\d/.test(ch)) {
        for (let k = 0; k < Number(ch); k += 1) squares.push({ r, c: c++, piece: null })
      } else {
        squares.push({ r, c: c++, piece: (ch === ch.toUpperCase() ? 'w' : 'b') + ch.toUpperCase() })
      }
    }
  })

  return (
    // 外层用 span：卡片本身是个按钮，按钮里只能放 span 这类元素
    <span className="mini-board" aria-hidden="true">
      {squares.map(({ r, c, piece }) => {
        const name = FILES[c] + (8 - r)
        const light = (r + c) % 2 === 0
        const tone = marked.has(name) ? (light ? 'last-light' : 'last-dark') : light ? 'light' : 'dark'
        return (
          <span key={name} className={`mini-sq ${tone}`}>
            {piece && PIECE_IMAGES[piece] && <img src={PIECE_IMAGES[piece]} alt="" />}
          </span>
        )
      })}
    </span>
  )
}
