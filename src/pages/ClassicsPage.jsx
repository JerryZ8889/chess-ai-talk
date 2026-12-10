import { useEffect, useMemo, useRef, useState } from 'react'
import { BoardFrame } from '../components/BoardPanel.jsx'
import { AnalysisLine, PromotionChoice } from '../components/TeachingPanels.jsx'
import TeachingModelPicker from '../components/TeachingModelPicker.jsx'
import UserBar from '../components/UserBar.jsx'
import { CLASSICS, classicGameAt } from '../lib/classics.js'
import { compareLines, describeMove, formatLine, uciOf } from '../lib/chessAnalysis.js'
import { requestCoach } from '../lib/coach.js'
import { useTeachingModels } from '../lib/useTeachingModels.js'
import { analyzeChoices } from '../lib/stockfish.js'

function Practice({ entry, user, models }) {
  const { mode, model } = models
  const [selected, setSelected] = useState(null)
  const [drag, setDrag] = useState(null)
  const [promotion, setPromotion] = useState(null)
  const [hint, setHint] = useState(false)
  const [submission, setSubmission] = useState(null)
  const [replayPly, setReplayPly] = useState(null)
  const [comparison, setComparison] = useState(null)
  const [analysisRetry, setAnalysisRetry] = useState(0)
  const [coach, setCoach] = useState(null)
  const coachRun = useRef(null)
  const activePly = replayPly ?? entry.startPly
  const game = useMemo(() => classicGameAt(entry, activePly), [entry, activePly])
  const activeColor = entry.answer.color
  const disabled = Boolean(promotion || submission || replayPly !== null)
  const legalTargets = !disabled && (drag || selected) ? [...new Set(
    game.moves({ square: drag || selected, verbose: true }).map((move) => move.to)
  )] : []
  const actualUci = uciOf(entry.answer)
  const previousMove = entry.moves[activePly - 1]
  const before = entry.answer.before
  const best = comparison?.lines?.find((line) => line.pv[0] === comparison.best)
  const actual = comparison?.lines?.find((line) => line.pv[0] === actualUci)
  const played = comparison?.lines?.find((line) => line.pv[0] === submission?.uci)
  const verdict = compareLines(best, played)

  useEffect(() => {
    if (!submission) return
    const run = new AbortController()
    setComparison({ status: 'pending' })
    analyzeChoices(classicGameAt(entry, entry.startPly), [actualUci, submission.uci].filter(Boolean), run.signal)
      .then((result) => {
        if (!run.signal.aborted) setComparison({ status: 'ready', ...result })
      })
      .catch(() => {
        if (!run.signal.aborted) setComparison({ status: 'failed' })
      })
    return () => run.abort()
  }, [entry, submission, analysisRetry, actualUci])

  useEffect(() => () => coachRun.current?.abort(), [])

  function submitMove(from, to, piece) {
    if (submission || (promotion && !piece)) return false
    const legal = game.moves({ square: from, verbose: true }).filter((move) => move.to === to)
    if (!legal.length) return false
    if (!piece && legal.some((move) => move.promotion)) {
      setPromotion({ from, to, options: legal.map((move) => move.promotion) })
      return true
    }
    const move = legal.find((item) => item.promotion === piece)
    if (!move) return false
    setSubmission({ uci: uciOf(move), text: describeMove(move) })
    setSelected(null)
    setDrag(null)
    return true
  }

  function selectSquare({ square, piece }) {
    if (selected && selected !== square && submitMove(selected, square)) return
    setSelected(selected !== square && piece?.pieceType.startsWith(activeColor) ? square : null)
  }

  function reset() {
    coachRun.current?.abort()
    coachRun.current = null
    setCoach(null)
    setReplayPly(null)
    setSubmission(null)
    setComparison(null)
    setHint(false)
    setSelected(null)
    setDrag(null)
  }

  async function explain() {
    if (coachRun.current) return
    const run = new AbortController()
    coachRun.current = run
    setCoach({ status: 'pending' })
    try {
      const response = await requestCoach(user, {
        intent: 'exercise',
        question: '请解释历史着法的教学要点，并在有依据时比较练习者的选择。',
        moves: entry.ucis.slice(0, entry.startPly + 7),
        focus: entry.startPly + 1,
        hypothesis: submission.uci,
        lines: [
          { pv: entry.ucis.slice(entry.startPly, entry.startPly + 6) },
          ...(comparison?.lines || [])
        ],
        comparison: { best: comparison?.best, played: submission.uci }
      }, model, run.signal)
      if (!run.signal.aborted) setCoach({ status: 'done', model, text: response.answer })
    } catch (error) {
      if (!run.signal.aborted) setCoach({ status: 'failed', error: error.message })
    } finally {
      if (coachRun.current === run) coachRun.current = null
    }
  }

  return (
    <div className="layout">
      <section className="board-panel">
        <div className="board-status">
          <strong role="status">{replayPly !== null
            ? replayPly === 0 ? '实战复盘 · 开局' : `实战复盘 · 第 ${Math.ceil(replayPly / 2)} 回合${previousMove.color === 'w' ? '白方' : '黑方'} ${previousMove.san}`
            : `第 ${Math.floor(entry.startPly / 2) + 1} 回合 · ${activeColor === 'w' ? '白方' : '黑方'}${submission ? ' · 题目局面' : '走'}`}</strong>
        </div>
        <BoardFrame
          fen={game.fen()}
          orientation={activeColor === 'w' ? 'white' : 'black'}
          lastMove={previousMove}
          selectedSquare={disabled ? null : selected}
          legalTargets={legalTargets}
          onSquareClick={selectSquare}
          onPieceDrop={({ sourceSquare, targetSquare }) => submitMove(sourceSquare, targetSquare)}
          onDragStart={setDrag}
          onDragCancel={() => setDrag(null)}
          canDrag={(piece) => piece?.pieceType.startsWith(activeColor)}
          disabled={disabled}
        />
        {replayPly !== null && (
          <div className="classic-actions replay-actions">
            <button type="button" onClick={() => setReplayPly(0)} disabled={!replayPly}>开局</button>
            <button type="button" onClick={() => setReplayPly(replayPly - 1)} disabled={!replayPly}>上一手</button>
            <button type="button" onClick={() => setReplayPly(replayPly + 1)} disabled={replayPly === entry.moves.length}>下一手</button>
            <button type="button" onClick={() => setReplayPly(null)}>回到题目局面</button>
          </div>
        )}
      </section>
      <section className="classic-panel">
        <h2>{submission ? '走法对照' : '找下一步'}</h2>
        <div className="chat-tools classic-model"><TeachingModelPicker {...models} /></div>
        {!submission ? (
          <>
            <p>{entry.question}</p>
            <div className="classic-actions">
              <button type="button" onClick={() => setHint(!hint)} aria-expanded={hint}>{hint ? '收起线索' : '给我线索'}</button>
              <button type="button" onClick={() => setSubmission({})}>看实战走法</button>
            </div>
            {hint && <p className="teaching-note">{entry.hint}</p>}
          </>
        ) : (
          <>
            <dl className="classic-answers">
              {submission.uci && <div><dt>你的走法</dt><dd>{submission.text}{submission.uci === actualUci && '（和实战相同）'}</dd></div>}
              <div><dt>实战走法</dt><dd>{describeMove(entry.answer)}</dd></div>
              {best && (
                <div>
                  <dt>引擎候选</dt>
                  <dd>{formatLine(before, best.pv.slice(0, 1))}
                    {best.pv[0] === actualUci && '（和实战相同）'}
                  </dd>
                </div>
              )}
            </dl>
            {comparison?.status === 'pending' && <p className="muted" role="status">正在比较候选走法…</p>}
            {comparison?.status === 'failed' && <button type="button" onClick={() => setAnalysisRetry((value) => value + 1)}>重试引擎比较</button>}
            {submission.uci && submission.uci !== actualUci && verdict === 'close' && <p>你的走法也是合理候选，引擎评价接近。</p>}
            <p>{entry.lesson}</p>
            <AnalysisLine text={formatLine(before, entry.ucis.slice(entry.startPly, entry.startPly + 6))} label="看实战后续" />
            {best?.pv.length > 1 && <AnalysisLine text={formatLine(before, best.pv)} label="看引擎候选的变化" />}
            {actual?.pv.length > 1 && best?.pv[0] !== actualUci &&
              <AnalysisLine text={formatLine(before, actual.pv)} label="看引擎对实战走法的一种变化" />}
            {played?.pv.length > 1 && submission.uci !== actualUci && best?.pv[0] !== submission.uci &&
              <AnalysisLine text={formatLine(before, played.pv)} label="看你所选走法的一种变化" />}
            {coach?.status === 'done' && <p className="teaching-note">{coach.text}</p>}
            {coach?.status === 'failed' && <p className="muted" role="status">{coach.error || 'AI 讲解暂时不可用'}</p>}
            <div className="classic-actions">
              {replayPly === null && <button type="button" className="primary" onClick={() => setReplayPly(entry.startPly)}>从这里复盘</button>}
              <button type="button" onClick={reset}>再练一次</button>
              {mode === 'llm' && (coach?.status !== 'done' || coach.model !== model) && (
                <button type="button" onClick={explain} disabled={coach?.status === 'pending'}>
                  {coach?.status === 'pending' ? '正在讲解…' : coach?.status === 'failed' ? '重试 AI 讲解' : '请 AI 讲解'}
                </button>
              )}
            </div>
          </>
        )}
        <a href={entry.source} target="_blank" rel="noreferrer">查看历史棋谱来源</a>
      </section>
      <PromotionChoice choice={promotion} color={activeColor} onCancel={() => {
        setPromotion(null)
        setSelected(null)
        setDrag(null)
      }}
        onChoose={(piece) => {
          setPromotion(null)
          submitMove(promotion.from, promotion.to, piece)
        }} />
    </div>
  )
}

export default function ClassicsPage({ id, user, onOpen, onBack, onLogout }) {
  const entry = CLASSICS.find((item) => item.id === id)
  const models = useTeachingModels()

  return (
    <main className="app-shell">
      <header className="topbar">
        <div>
          <button type="button" className="back-link" onClick={entry ? () => onOpen('list') : onBack}>
            ← {entry ? '经典棋谱' : '我的对局'}
          </button>
          <h1>{entry?.title || '经典棋谱'}</h1>
          {entry && <p>{entry.players} · {entry.year} 年 · {entry.theme}</p>}
        </div>
        <div className="top-actions"><UserBar user={user} onLogout={onLogout} /></div>
      </header>
      {entry ? <Practice key={entry.id} entry={entry} user={user} models={models} /> : (
        <div className="classic-grid">
          {CLASSICS.map((item) => (
            <button key={item.id} type="button" className="classic-card" onClick={() => onOpen(item.id)}>
              <strong>{item.title}</strong>
              <span>{item.players}</span>
              <span>{item.year} 年 · {item.theme}</span>
            </button>
          ))}
        </div>
      )}
    </main>
  )
}
