import { RoundLesson } from './TeachingPanels.jsx'
import TeachingModelPicker from './TeachingModelPicker.jsx'
import { MODEL_LABELS } from '../lib/useTeachingModels.js'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

// 和 styles.css 里切成手机排版的宽度一致
const NARROW_QUERY = '(max-width: 760px)'

// 手机上输入框窄，长提示语会折行被截掉，所以换一句短的
function useNarrowScreen() {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW_QUERY).matches)
  useEffect(() => {
    const query = window.matchMedia(NARROW_QUERY)
    const onChange = (event) => setNarrow(event.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])
  return narrow
}

function MessageText({ text }) {
  const lines = String(text || '').split('\n')
  return (
    <>
      {lines.map((line, lineIndex) => (
        <span key={lineIndex}>
          {lineIndex > 0 && <br />}
          {line.split(/(\*\*[^*]+\*\*)/g).map((part, partIndex) =>
            part.startsWith('**') && part.endsWith('**') ? (
              <strong key={partIndex}>{part.slice(2, -2)}</strong>
            ) : (
              part
            )
          )}
        </span>
      ))}
    </>
  )
}

export default function ChatPanel({
  messages,
  nodes,
  withdrawnIds,
  canTeach,
  onRetryLesson,
  onSend,
  sending,
  models
}) {
  const [text, setText] = useState('')
  const narrow = useNarrowScreen()
  const inputRef = useRef(null)
  const messagesRef = useRef(null)
  const followTail = useRef(true)
  const justSent = useRef(false)

  // 跟随最新消息时才自动滚动，回看旧消息时保持阅读位置。
  function rememberScroll(event) {
    const box = event.currentTarget
    followTail.current = box.scrollHeight - box.scrollTop - box.clientHeight <= 48
  }

  useLayoutEffect(() => {
    const box = messagesRef.current
    if (!box) return
    if (justSent.current) {
      justSent.current = false
      const question = [...box.querySelectorAll('.message.user')].at(-1)
      if (question) box.scrollTop += question.getBoundingClientRect().top - box.getBoundingClientRect().top
      return
    }
    if (followTail.current) box.scrollTop = box.scrollHeight
  }, [messages])

  // 输入框初始一行，随文字增高，最多三行；超过后内部滚动
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    const style = window.getComputedStyle(el)
    const line = parseFloat(style.lineHeight) || 20
    const extra =
      parseFloat(style.paddingTop) +
      parseFloat(style.paddingBottom) +
      parseFloat(style.borderTopWidth) +
      parseFloat(style.borderBottomWidth)
    // scrollHeight 不含边框，而高度按含边框算（border-box），所以要把上下边框加回去，否则会多出滚动条
    const borders = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth)
    el.style.height = `${Math.min(el.scrollHeight + borders, line * 3 + extra)}px`
  }, [text])

  const submit = (event) => {
    event.preventDefault()
    const value = text.trim()
    if (!value || sending) return
    justSent.current = true
    onSend(value)
    setText('')
  }

  const handleKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submit(event)
    }
  }

  return (
    <div className="side-column">
      <section className="chat-panel">
        <div className="chat-title">
          <div>
            <h2>边下边聊</h2>
            <p>聊聊刚才的走法，或问下一步该看哪里。</p>
          </div>
          <div className="chat-tools">
            <TeachingModelPicker {...models} />
          </div>
        </div>

        <div className="messages" ref={messagesRef} onScroll={rememberScroll}>
          {messages.length === 0 && (
            <div className="empty-message">
              比如问：「刚才你为什么走那步？」「我下一步走什么好？」
            </div>
          )}
          {messages.map((message) => message.role === 'lesson' ? (
            <RoundLesson
              key={message.id}
              message={message}
              node={nodes[message.nodeId]}
              withdrawn={withdrawnIds.has(message.nodeId)}
              canTeach={canTeach}
              currentModel={models.model}
              onRetry={onRetryLesson}
            />
          ) : (
            <div key={message.id} className={`message ${message.role}`}>
              <div className="message-role">{message.role === 'user' ? '你（白方）' : message.source === 'program' ? '程序分析' : message.context ? 'AI 讲解' : '黑方'}</div>
              {message.context && <div className="message-source">{message.context}{message.model ? ` · ${MODEL_LABELS[message.model] || message.model}` : ''}</div>}
              <div className="message-bubble"><MessageText text={message.text} /></div>
              {message.source === 'mock' && message.role === 'ai' && (
                <div className="message-source">演示回答</div>
              )}
            </div>
          ))}
          {sending && <div className="message ai"><div className="message-bubble thinking">正在分析…</div></div>}
        </div>

        <form className="chat-input" onSubmit={submit}>
          <textarea
            ref={inputRef}
            rows={1}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={narrow ? '聊你想聊的' : '我想问的，我想讨论的，都可以写出来'}
            title="Enter 发送，Shift+Enter 换行"
            disabled={sending}
          />
          <button type="submit" disabled={sending || !text.trim()}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></svg>
            发送
          </button>
        </form>
      </section>
    </div>
  )
}
