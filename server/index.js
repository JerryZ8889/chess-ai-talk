import app from './app.js'

const PORT = Number(process.env.PORT || 8787)

app.listen(PORT, () => {
  console.log(`国际象棋服务已启动：http://localhost:${PORT}`)
})
