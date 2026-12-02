import { useLayoutEffect, useRef, useState } from 'react'
import { stepLabel } from '../lib/gameTree.js'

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

function MoveButton({ node, active, isFocus, withdrawn, onClick }) {
  return (
    <button
      type="button"
      className={`move-chip ${active ? '' : 'withdrawn'} ${isFocus ? 'focus' : ''}`}
      onClick={() => onClick(node.id)}
      title={`点击后讨论：${stepLabel(node)}`}
    >
      <span className="move-index">{node.moveNumber}.</span>
      <span className="move-san">{node.san}</span>
      {!active && <span className="withdrawn-mark">已撤回</span>}
    </button>
  )
}

export default function ChatPanel({
  messages,
  focusStep,
  activeNodes,
  withdrawnNodes,
  onFocus,
  onSend,
  sending,
  mode,
  model,
  availableModels,
  onModelChange
}) {
  const [text, setText] = useState('')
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
    el.style.height = `${Math.min(el.scrollHeight, line * 3 + extra)}px`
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
    <section className="chat-panel">
      <div className="chat-title">
        <div>
          <h2>边下边聊</h2>
          <p>你问，我才答。想细聊哪一手，点棋步记录里那一步。</p>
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

      <div className="context-bar">
        {focusStep ? (
          <>
            <span>正在讨论</span>
            <strong>{stepLabel(focusStep)}</strong>
            {focusStep.status === 'withdrawn' && (
              <span className="withdrawn-tag">已撤回的变化</span>
            )}
          </>
        ) : (
          <span>还没有选定要讨论的着法</span>
        )}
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
          placeholder="问我刚才那步，或问我下一步怎么走…"
          title="Enter 发送，Shift+Enter 换行"
          disabled={sending}
        />
        <button type="submit" disabled={sending || !text.trim()}>发送</button>
      </form>

      <div className="move-section">
        <h3>逐步记录</h3>
        <div className="move-list">
          {activeNodes.length === 0 && <span className="muted">还没走棋</span>}
          {activeNodes.map((node) => (
            <MoveButton
              key={node.id}
              node={node}
              active
              isFocus={focusStep?.id === node.id}
              onClick={onFocus}
            />
          ))}
        </div>

        {withdrawnNodes.length > 0 && (
          <div className="withdrawn-section">
            <h4>已撤回的变化（仍可讨论）</h4>
            <div className="move-list">
              {withdrawnNodes.map((node) => (
                <MoveButton
                  key={node.id}
                  node={node}
                  active={false}
                  isFocus={focusStep?.id === node.id}
                  withdrawn
                  onClick={onFocus}
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
