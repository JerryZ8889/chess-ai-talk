// 当前登录的人：记在这台设备上，下次打开不用再输名字；点「退出」清掉。
const USER_STORAGE_KEY = 'chess-ai-talk-user'

export function loadUser() {
  try {
    const user = JSON.parse(localStorage.getItem(USER_STORAGE_KEY) || 'null')
    return user && typeof user.id === 'string' && typeof user.name === 'string' ? user : null
  } catch {
    return null
  }
}

export function saveUser(user) {
  localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(user))
}

export function clearUser() {
  localStorage.removeItem(USER_STORAGE_KEY)
}

// 读写对局的请求都带上用户编号，后台据此只给你看、只让你改自己的对局
export function userHeaders(user, extra = {}) {
  return { ...extra, 'X-Chess-User': user.id }
}
