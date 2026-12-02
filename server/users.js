// 目前只有两个用户。登录只认名字、不设密码（原因和风险见 DESIGN.md 分支十）。
// id 写进数据库 games.owner；name 是页面上显示的名字；aliases 是登录时认的写法（不分大小写）。
export const USERS = [
  { id: 'jerry', name: 'Jerry', aliases: ['jerry'] },
  { id: 'huajuan', name: '花卷', aliases: ['huajuan', '花卷'] }
]

export function findUserByName(input) {
  const key = String(input || '').trim().toLowerCase()
  if (!key) return null
  return USERS.find((user) => user.aliases.includes(key)) || null
}

export function findUserById(id) {
  return USERS.find((user) => user.id === id) || null
}

export function publicUser(user) {
  return { id: user.id, name: user.name }
}
