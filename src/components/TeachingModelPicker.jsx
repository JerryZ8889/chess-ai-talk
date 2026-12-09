import { MODEL_LABELS } from '../lib/useTeachingModels.js'

export default function TeachingModelPicker({ model, availableModels, mode, setModel }) {
  const unavailable = mode === 'mock' || mode === 'offline'
  return (
    <>
      <label className="model-switch" title={unavailable ? '选择会保存，连接讲解服务后生效' : '下次讲解或回答使用新选的模型'}>
        <span>讲解模型</span>
        <select value={model} onChange={(event) => setModel(event.target.value)}>
          {availableModels.map((id) => <option key={id} value={id}>{MODEL_LABELS[id] || id}</option>)}
        </select>
      </label>
      {unavailable && <span className="demo-badge" title="当前可用程序分析，模型选择已保存">程序分析</span>}
    </>
  )
}
