// 顶栏右边：当前用户 + 退出。退出后回到登录页，换个名字就是换人。
export default function UserBar({ user, onLogout }) {
  return (
    <>
      <span className="user-chip">
        <span className="user-avatar" aria-hidden="true">{user.name.slice(0, 1).toUpperCase()}</span>
        {user.name}
      </span>
      <button type="button" onClick={onLogout}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" /><path d="M10 16l-4-4 4-4" /><path d="M6 12h10" /></svg>
        退出
      </button>
    </>
  )
}
