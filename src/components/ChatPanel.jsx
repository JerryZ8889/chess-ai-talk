import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { stepLabel } from '../lib/gameTree.js'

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

function MoveButton({ node, active, withdrawn }) {
  return (
    <div
      className={`move-chip ${active ? '' : 'withdrawn'}`}
      title={stepLabel(node)}
    >
      <span className="move-index">{node.moveNumber}.</span>
      <span className="move-san">{node.san}</span>
      {!active && <span className="withdrawn-mark">已撤回</span>}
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

export default function ChatPanel({
  messages,
  activeNodes,
  withdrawnNodes,
  onSend,
  sending,
  mode,
  model,
  availableModels,
  onModelChange
}) {
  const [text, setText] = useState('')
  const narrow = useNarrowScreen()
  const inputRef = useRef(null)
  const messagesRef = useRef(null)
  const messageElsRef = useRef({})
  const lastUserMessageIdRef = useRef(
    [...messages].reverse().find((message) => message.role === 'user')?.id || null
  )

  // 发送新问题后，把这条用户消息滚到对话区最上方；AI 回答追加时不再滚动
  useLayoutEffect(() => {
    const lastUser = [...messages].reverse().find((message) => message.role === 'user')
    if (!lastUser || lastUser.id === lastUserMessageIdRef.current) return
    lastUserMessageIdRef.current = lastUser.id
    const container = messagesRef.current
    const el = messageElsRef.current[lastUser.id]
    if (container && el) {
      const offset = el.getBoundingClientRect().top - container.getBoundingClientRect().top
      container.scrollTop += offset
    }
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
            <p>你问，我才答。整盘棋的来龙去脉我都记着。</p>
          </div>
          <div className="chat-tools">
            <label className="model-switch" title="走棋和对话都使用这个模型">
              <span>模型</span>
              <select
                value={model}
                onChange={(event) => onModelChange(event.target.value)}
                disabled={sending}
              >
                {availableModels.map((id) => (
                  <option key={id} value={id} title={id}>
                    {id === 'openai/gpt-oss-120b'
                      ? 'GPT-OSS 120B'
                      : id === 'qwen/qwen3.8-27b'
                        ? 'Qwen 3.8 27B'
                        : id}
                  </option>
                ))}
              </select>
            </label>
            {mode === 'mock' && <span className="demo-badge">演示模式</span>}
          </div>
        </div>

        <div className="messages" ref={messagesRef}>
          {messages.length === 0 && (
            <div className="empty-message">
              比如问：「刚才你为什么走那步？」「我下一步走什么好？」
            </div>
          )}
          {messages.map((message) => (
            <div
              key={message.id}
              ref={(el) => {
                if (el) messageElsRef.current[message.id] = el
                else delete messageElsRef.current[message.id]
              }}
              className={`message ${message.role}`}
            >
              <div className="message-role">{message.role === 'user' ? '你（白方）' : '黑方'}</div>
              <div className="message-bubble"><MessageText text={message.text} /></div>
              {message.source === 'mock' && message.role === 'ai' && (
                <div className="message-source">演示回答</div>
              )}
            </div>
          ))}
          {sending && <div className="message ai"><div className="message-bubble thinking">黑方在想…</div></div>}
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
                <MoveButton key={node.id} node={node} active={false} withdrawn />
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
