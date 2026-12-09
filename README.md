# 国际象棋 · 边下边聊

你执白，浏览器中的 Stockfish 执黑。可以看短讲解、按需拿提示，或在「经典棋谱」里练关键局面。详细设计和验证记录见 [DESIGN.md](DESIGN.md) 与 [LOG.md](LOG.md)。

## 本机运行

需要 Node.js 20 或更新。

```bash
npm install
```

```bash
cp .env.example .env
```

需要 AI 讲解或云端存档时，在本机 `.env` 中填对应配置。未配置讲解模型时，仍可用电脑对弈、本机存档、程序分析和经典棋谱练习。

```bash
npm run dev
```

这会同时起两个服务：网页 http://localhost:5173，后台 http://localhost:8787。网页发给 `/api` 的请求会转给后台。

想按上线的样子跑一遍：

```bash
npm run build
```

```bash
npm start
```

然后打开 http://localhost:8787。要用隔离配置预览，请运行 `DOTENV_CONFIG_PATH=/dev/null npm start`，并确认当前命令环境未注入外部密钥。

运行 `npm test` 检查棋规、旧档恢复、引擎证据、提示和经典棋谱。浏览器引擎随构建产物提供。源码、构建出处和授权信息见 [Stockfish 源码说明](public/stockfish/SOURCE.txt) 与 [GPL 文本](public/stockfish/COPYING)。

## 配置项

都写在 `.env`（本机）或 Vercel 的环境变量（线上）。密钥只放这两处，不进代码库。

| 名字 | 填什么 | 不填会怎样 |
|---|---|---|
| `BAILIAN_API_KEY`、`BAILIAN_BASE_URL` | 阿里云百炼的密钥，和控制台 API Key 页给的专属地址 | 列表里没有 DeepSeek |
| `LLM_API_KEY`、`LLM_BASE_URL` | Groq 的密钥；地址默认就是 Groq | 列表里没有 GPT-OSS |
| `LLM_MODEL` | 下拉框默认选哪个模型 | 用列表第一个 |
| `GEMINI_API_KEY` | Google AI Studio 项目 chess-ai-talk 的密钥 | 列表里没有 Gemini |
| `NVIDIA_API_KEY` | build.nvidia.com 的密钥（6 个月有效） | 列表里没有三个试用模型 |
| `SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY` | Supabase 项目地址和 service_role 密钥 | 「我的对局」显示当前浏览器的本机存档 |
| `PORT` | 后台端口 | 8787 |

能登录的人写在 `server/users.js`。

## 数据库

表结构在 `supabase/migrations/`，按文件名顺序执行。推到线上项目要用 Supabase 命令行，并且一定加 `--remote`（不加会推到本机 Docker）。先看一眼要跑什么：

```bash
supabase db push --remote --dry-run
```

确认目标是线上项目后去掉 `--dry-run` 再跑。

## 部署

代码在 GitHub 仓库 JerryZ8889/chess-ai-talk，已连 Vercel 项目 `chess-ai-talk`（组织 KISSHO K K）。推送到 `main` 就会自动部署，不用手动操作。

- 构建命令和超时时间写在 `vercel.json`：构建 `npm run build`，后台单次请求最长 300 秒
- 新加密钥要在 Vercel 项目的环境变量里加，加完重新部署一次才生效
- 网址：https://chess.kissho.school（DNS 在阿里云解析，一条 CNAME 指向 Vercel）
