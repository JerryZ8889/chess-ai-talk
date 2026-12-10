import { MODEL_LABELS } from '../lib/useTeachingModels.js'
import { PIECE_IMAGES } from '../lib/pieces.js'

export function AnalysisLine({ text, label = '看一种可能的变化' }) {
  if (!text) return null
  return (
    <details className="analysis-line">
      <summary>{label}</summary>
      <p>{text}</p>
    </details>
  )
}

export function RoundLesson({ message, node, withdrawn, canTeach, currentModel, onRetry }) {
  if (!node) return null
  const { actual, effect, variation, feedback, repeated, status, model, text, error } = message
  const changedModel = model && model !== currentModel
  const modelLabel = model && (MODEL_LABELS[model] || model)
  const canRetry = canTeach && (!model || changedModel || status === 'failed')
  const retryLabel = changedModel ? '用新模型重讲' : model ? '重试讲解' : '请 AI 讲解'
  const title = `第 ${node.moveNumber} 回合 · ${repeated ? '重讲' : '电脑应手'} ${node.san}`

  return (
    <section className="message lesson">
      <div className="round-lesson-heading">
        <span className="message-role">{title}</span>
        {withdrawn && <span className="withdrawn-mark">已撤回</span>}
      </div>
      <div className="teaching-note">
        {!repeated && actual && actual !== node.san && <p>{actual}。</p>}
        {status === 'done' ? <p>{text}</p> : !repeated && effect && <p>{effect}</p>}
        {status === 'done' && <p className="message-source">{modelLabel}</p>}
        {status === 'queued' && (
          <p className="muted" role="status">{canTeach ? `等待 ${modelLabel || 'AI'} 讲解…` : '等待连接讲解服务'}</p>
        )}
        {status === 'failed' && <p className="muted" role="status">{modelLabel} · {error || '讲解暂时不可用'}</p>}
        {canRetry && <button type="button" onClick={() => onRetry(message)}>{retryLabel}</button>}
        {!repeated && status === 'done' && effect && effect !== text && <AnalysisLine text={effect} label="看程序讲解" />}
        {!repeated && <AnalysisLine text={variation} />}
        {feedback && (
          <div className="round-feedback">
            <p>{feedback.text}</p>
            <AnalysisLine text={feedback.counter} label="看可能的反击" />
            <AnalysisLine text={feedback.better} label="看另一个选择" />
          </div>
        )}
      </div>
    </section>
  )
}

export function MoveHint({ hint, disabled, onToggle }) {
  const pending = hint?.status === 'pending'
  const ready = hint?.status === 'ready'
  return (
    <section className="move-hint" aria-label="走棋提示">
      <button type="button" onClick={onToggle} disabled={disabled || pending}
        aria-expanded={ready ? Boolean(hint.reveal) : undefined}>
        {pending ? '正在计算提示…' : ready ? hint.reveal ? '收起走法' : '显示走法' : hint ? '重试提示' : '给我提示'}
      </button>
      {ready && <p role="status">{hint.text}</p>}
      {hint?.status === 'failed' && <p role="status">这次没算出提示，可以重试。</p>}
      {ready && hint.reveal && (
        <div>
          <p>{hint.move}。</p>
          <AnalysisLine text={hint.variation} />
        </div>
      )}
    </section>
  )
}

export function PromotionChoice({ choice, color, onChoose, onCancel }) {
  if (!choice) return null
  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="选择升变棋子"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => { if (event.key === 'Escape') onCancel() }}>
        <h3>升变</h3>
        <p>这个兵到底线了，想变成什么棋子？</p>
        <div className="promotion-options">
          {choice.options.map((piece, index) => (
            <button key={piece} type="button" autoFocus={index === 0} onClick={() => onChoose(piece)}>
              <img src={PIECE_IMAGES[`${color}${piece.toUpperCase()}`]} alt="" />
              {{ q: '后', r: '车', b: '象', n: '马' }[piece]}
            </button>
          ))}
        </div>
        <button type="button" onClick={onCancel}>取消升变</button>
      </div>
    </div>
  )
}
