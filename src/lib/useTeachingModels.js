import { useEffect, useState } from 'react'

const STORAGE_KEY = 'chess-ai-talk-model'
export const MODEL_LABELS = {
  'deepseek-v4.1-flash': 'DeepSeek V4.1 Flash',
  'openai/gpt-oss-120b': 'GPT-OSS 120B',
  'z-ai/glm-5.3-flash': 'GLM 5.3 Flash',
  'minimaxai/minimax-m3.1-flash': 'MiniMax M3.1 Flash',
  'nvidia/nemotron-3-ultra-550b-a55b': 'Nemotron 3 Ultra',
  'gemini-3-flash-preview': 'Gemini 3 Flash'
}
const KNOWN_MODELS = Object.keys(MODEL_LABELS)

export function useTeachingModels() {
  const [health, setHealth] = useState({ mode: 'unknown' })
  const [preference, setPreference] = useState(() => localStorage.getItem(STORAGE_KEY))

  useEffect(() => {
    const run = new AbortController()
    let active = true
    const timer = setTimeout(() => run.abort(), 5_000)
    fetch('/api/health', { signal: run.signal })
      .then((response) => {
        if (!response.ok) throw new Error('讲解服务未连接')
        return response.json()
      })
      .then((data) => { if (active) setHealth(data) })
      .catch(() => { if (active) setHealth({ mode: 'offline' }) })
      .finally(() => clearTimeout(timer))
    return () => {
      active = false
      clearTimeout(timer)
      run.abort()
    }
  }, [])

  const availableModels = health.models?.length ? health.models : KNOWN_MODELS
  const model = availableModels.includes(preference) ? preference : health.model || availableModels[0]
  const fallbackModels = availableModels.filter((id) => id !== model && !health.trial?.includes(id))
  function setModel(id) {
    setPreference(id)
    localStorage.setItem(STORAGE_KEY, id)
  }
  return { mode: health.mode, model, availableModels, fallbackModels, setModel }
}
