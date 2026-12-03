# 国际象棋 · 边下边聊

你执白、AI 执黑，一边下一边聊。为什么这样设计、否掉过什么，见 [DESIGN.md](DESIGN.md)；每次改了什么、怎么验的，见 [LOG.md](LOG.md)。这份只讲怎么跑起来。

## 本机运行

需要 Node.js 20 或更新。

```bash
npm install
```

```bash
cp .env.example .env
```

打开 `.env` 填密钥，每一项是干什么的，文件里都写了。一个模型的密钥都不填，AI 走棋和回答就用本地规则凑出来（演示模式），页面上会标出「演示模式」。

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

然后打开 http://localhost:8787，后台会把构建好的网页一起送出来。

## 配置项

都写在 `.env`（本机）或 Vercel 的环境变量（线上）。密钥只放这两处，不进代码库。

| 名字 | 填什么 | 不填会怎样 |
|---|---|---|
| `BAILIAN_API_KEY`、`BAILIAN_BASE_URL` | 阿里云百炼的密钥，和控制台 API Key 页给的专属地址 | 列表里没有 DeepSeek |
| `LLM_API_KEY`、`LLM_BASE_URL` | Groq 的密钥；地址默认就是 Groq | 列表里没有 GPT-OSS |
| `LLM_MODEL` | 下拉框默认选哪个模型 | 用列表第一个 |
| `GEMINI_API_KEY` | Google AI Studio 项目 chess-ai-talk 的密钥 | 列表里没有 Gemini |
| `NVIDIA_API_KEY` | build.nvidia.com 的密钥（6 个月有效） | 列表里没有三个试用模型 |
| `SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY` | Supabase 项目地址和 service_role 密钥 | 对局只存在浏览器本机，「我的对局」列表打不开 |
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
