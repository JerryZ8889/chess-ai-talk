-- 保存整局棋和围绕每一步的对话。
-- 每局一行，state 里放完整的棋局树、当前位置、焦点和消息列表。
create table if not exists public.games (
  id text primary key,
  state jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists games_updated_at_idx on public.games (updated_at desc);

alter table public.games enable row level security;

-- 服务端使用 service_role 密钥读写，绕过 RLS；这里不开放匿名策略。
