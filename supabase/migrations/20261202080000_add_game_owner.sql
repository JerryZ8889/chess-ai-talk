-- 对局按人分开：每局记上归属人（用户编号：jerry / huajuan，见 server/users.js）。
-- 加登录之前的对局都是 Jerry 下的，统一补成 jerry。
-- 先不加「不能为空」：新版本上线前，线上旧版本还会建没有归属人的新局；
-- 上线时再跑一次下面这句补齐（可重复执行）。
alter table public.games add column if not exists owner text;

update public.games set owner = 'jerry' where owner is null;

create index if not exists games_owner_updated_at_idx on public.games (owner, updated_at desc);
