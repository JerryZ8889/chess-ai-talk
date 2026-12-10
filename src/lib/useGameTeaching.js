import { useEffect, useRef, useState } from 'react'
import { Chess } from 'chess.js'
import { analyzeChoices, calculateMove } from './stockfish.js'
import { compareLines, formatLine, hintFor } from './chessAnalysis.js'
import { answerCenterQuestion, lineToNode, localCoachAnswer, questionTarget, readCoachFacts, requestCoach, resolveCandidate } from './coach.js'
import { createRoundLesson, roundLessonId, updateRoundLesson } from './roundLessons.js'
import { buildGameAt, makeNodeId, ROOT_ID, stepLabel } from './gameTree.js'

const MAX_LESSON_REQUESTS = 2

export function useGameTeaching({ user, state, setState, activeNodes, withdrawnNodes, model, fallbackModels, mode, freshId, cloudChecked }) {
  const node = state.nodes[state.currentId]
  const [hint, setHint] = useState(null)
  const hintRun = useRef(null)
  const [sending, setSending] = useState(false)
  const chatRun = useRef(null)
  const lessonRuns = useRef(new Map())
  const canTeach = cloudChecked && mode === 'llm'

  useEffect(() => {
    const runs = lessonRuns.current
    return () => {
      for (const run of runs.values()) run.abort()
      runs.clear()
    }
  }, [])

  useEffect(() => {
    if (!canTeach) return
    const runs = lessonRuns.current
    for (const message of state.messages) {
      if (runs.size >= MAX_LESSON_REQUESTS) break
      if (message.role !== 'lesson' || message.status !== 'queued' || runs.has(message.id)) continue
      const target = state.nodes[message.nodeId]
      if (!target) continue
      const run = new AbortController()
      const chosen = message.model || model
      runs.set(message.id, run)

      function settle(result) {
        if (run.signal.aborted || runs.get(message.id) !== run) return
        runs.delete(message.id)
        setState((current) => updateRoundLesson(current, message.id, (lesson) =>
          lesson.status === 'queued' ? { ...lesson, ...result } : lesson
        ))
      }

      requestCoach(user, {
        intent: 'turn',
        moves: lineToNode(state, target.id),
        focus: target.ply,
        lines: target.engineLines
      }, chosen, run.signal).then(
        (data) => settle({ status: 'done', model: data.model || chosen, text: data.answer, error: null }),
        (error) => settle({ status: 'failed', model: chosen, error: error.message })
      )
    }
  }, [canTeach, model, setState, state, user])

  useEffect(() => {
    const black = state.nodes[freshId]
    const white = black && state.nodes[black.parentId]
    if (!white?.parentId) return
    const run = new AbortController()
    const before = buildGameAt(Chess, state.nodes, white.parentId)
    analyzeChoices(before, [white.uci], run.signal).then(({ best, lines }) => {
      if (run.signal.aborted || best === white.uci) return
      const bestLine = lines.find((line) => line.pv[0] === best)
      const played = lines.find((line) => line.pv[0] === white.uci)
      const verdict = compareLines(bestLine, played)
      if (verdict !== 'miss' && verdict !== 'mate') return
      const feedback = {
        text: verdict === 'mate' ? '你上一手给了对方强制将死的机会。先检查对方下一手的将军。'
          : '你上一手之后，白方局面明显变差。可以先看对方最直接的反击。',
        counter: formatLine(white.fenBefore, played.pv.slice(0, 3)),
        better: formatLine(white.fenBefore, bestLine.pv.slice(0, 3))
      }
      setState((current) => updateRoundLesson(current, roundLessonId(black.id), (lesson) => ({ ...lesson, feedback })))
    }).catch(() => {})
    return () => run.abort()
    // 随新生成的回合计算，追问、悔棋及聊天保存不重新计算。
  }, [freshId])

  function retryLesson(message) {
    const target = state.nodes[message.nodeId]
    if (!canTeach || !target) return
    const repeated = createRoundLesson(target, model, true)
    setState((current) => {
      if (!current.nodes[target.id] || current.messages.some((item) =>
        item.role === 'lesson' && item.nodeId === target.id && item.model === model && item.status === 'queued'
      )) return current
      if (message.status === 'failed' && message.model === model) {
        return updateRoundLesson(current, message.id, (lesson) => ({ ...lesson, status: 'queued', error: null }))
      }
      return { ...current, messages: [...current.messages, repeated] }
    })
  }

  useEffect(() => () => {
    hintRun.current?.abort()
    hintRun.current = null
  }, [node.id, node.fenAfter])
  useEffect(() => () => chatRun.current?.abort(), [])

  async function getHint() {
    if (hintRun.current) return
    const run = new AbortController()
    hintRun.current = run
    setHint({ position: node.id, status: 'pending' })
    const game = buildGameAt(Chess, state.nodes, node.id)
    try {
      const result = hintFor(game.fen(), await calculateMove(game, null, run.signal))
      if (!result) throw new Error('没有可用提示')
      if (!run.signal.aborted) setHint({ position: node.id, status: 'ready', ...result })
    } catch {
      if (!run.signal.aborted) setHint({ position: node.id, status: 'failed' })
    } finally {
      if (hintRun.current === run) hintRun.current = null
    }
  }

  function toggleHint() {
    if (hint?.position !== node.id || hint.status === 'failed') return getHint()
    setHint((current) => ({ ...current, reveal: !current.reveal }))
  }

  function clearHint() {
    hintRun.current?.abort()
    hintRun.current = null
    setHint(null)
  }

  async function send(question) {
    if (chatRun.current) return
    const run = new AbortController()
    chatRun.current = run
    const message = { id: makeNodeId(), role: 'user', text: question, time: Date.now() }
    const questions = state.messages.filter((item) => item.role === 'user').slice(-4).map((item) => item.text)
    setState((current) => ({ ...current, messages: [...current.messages, message] }))
    setSending(true)

    const asked = questionTarget(activeNodes, withdrawnNodes, question)
    const target = asked.node
    const tag = target
      ? `${stepLabel(target)}${asked.withdrawn ? '（已撤回）' : ''}`
      : node.id === ROOT_ID ? '开局' : `${stepLabel(node)}走后`
    const payload = {
      intent: 'question', question, questions,
      moves: lineToNode(state, asked.withdrawn && target ? target.id : node.id),
      focus: target?.ply,
      lines: target?.engineLines,
      withdrawn: asked.withdrawn
    }
    let answer = asked.clarify || ''
    let source = 'program'
    let answeredModel
    try {
      const before = buildGameAt(Chess, state.nodes, target?.parentId || node.id)
      if (!answer && asked.withdrawn && !target) answer = '这局还没有符合描述的撤回着法。'
      if (!answer && asked.candidate) {
        const candidate = resolveCandidate(before, question, target?.uci)
        if (candidate.illegal) {
          answer = `${asked.withdrawn ? '在这条已撤回的变化里，' : ''}${candidate.illegal}在${target ? '那步走之前的' : '当前'}局面里不合法。${candidate.reason || (before.inCheck() ? '当时正被将军，走法必须先解除将军。' : '')}`
        } else if (candidate.clarify) {
          answer = candidate.clarify
        } else {
          payload.hypothesis = candidate.move
          if (target && target.uci !== candidate.move) {
            try {
              const result = await analyzeChoices(before, [target.uci, candidate.move], run.signal, { identifyBest: false })
              payload.lines = result.lines
              payload.comparison = { best: target.uci, played: candidate.move }
            } catch {
              // 已验证的合法性依然可以回答。
            }
          }
        }
      }
      if (!answer && asked.advice) {
        if (before.isGameOver()) answer = '这局已结束，可以回看前面的某一步。'
        else if (before.turn() !== 'w') answer = '现在轮到电脑走，等白方回合再看你的下一步。'
        else {
          try {
            const result = await calculateMove(before, null, run.signal)
            payload.lines = result.lines
            payload.comparison = { best: result.move }
            if (!payload.lines.some((line) => line.pv[0] === result.move)) {
              payload.lines = [{ pv: [result.move] }]
            }
          } catch {
            answer = '这次没有算出建议。轮到你走时可以再点「给我提示」。'
          }
        }
      }
      if (!answer) {
        const facts = readCoachFacts(payload)
        const centerAnswer = answerCenterQuestion(facts, question)
        answer = centerAnswer || localCoachAnswer(facts)
        // 具体候选的合法性和对比由同一走棋前局面直接生成。
        if (mode === 'llm' && !payload.hypothesis && !asked.advice && !centerAnswer) {
          for (const chosen of [model, ...fallbackModels]) {
            if (run.signal.aborted) break
            try {
              const response = await requestCoach(user, payload, chosen, run.signal)
              answer = response.answer
              source = response.source
              answeredModel = response.model
              break
            } catch {
              // 所有模型失败时，保留程序已核对的结论。
            }
          }
        }
      }

      if (!run.signal.aborted && answer) {
        const reply = { id: makeNodeId(), role: 'ai', text: answer, source, model: answeredModel, context: tag, time: Date.now() }
        setState((current) => ({ ...current, messages: [...current.messages, reply] }))
      }
    } finally {
      if (chatRun.current === run) {
        chatRun.current = null
        if (!run.signal.aborted) setSending(false)
      }
    }
  }

  return {
    canTeach, retryLesson,
    hint: hint?.position === node.id ? hint : null,
    toggleHint, clearHint, sending, send
  }
}
