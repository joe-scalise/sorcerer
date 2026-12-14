import { settingsShortcut } from '../utils/sidebarShortcuts'
import { useState, useEffect, useMemo } from 'react'
import { getApi, isElectron } from '../api/client'
import { SettingsIcon } from './icons'
import { useSessionStore } from '../stores/useSessionStore'
import { useUIStore } from '../stores/useUIStore'
import { SidebarUpdate } from './Updates'

/** MD5 hash for Gravatar URLs (pure JS, no dependencies) */
function md5(input: string): string {
  function safeAdd(x: number, y: number) {
    const lsw = (x & 0xffff) + (y & 0xffff)
    return (((x >> 16) + (y >> 16) + (lsw >> 16)) << 16) | (lsw & 0xffff)
  }
  function cmn(q: number, a: number, b: number, x: number, s: number, t: number) {
    const r = safeAdd(safeAdd(a, q), safeAdd(x, t))
    return safeAdd((r << s) | (r >>> (32 - s)), b)
  }
  function ff(a: number, b: number, c: number, d: number, x: number, s: number, t: number) { return cmn((b & c) | (~b & d), a, b, x, s, t) }
  function gg(a: number, b: number, c: number, d: number, x: number, s: number, t: number) { return cmn((b & d) | (c & ~d), a, b, x, s, t) }
  function hh(a: number, b: number, c: number, d: number, x: number, s: number, t: number) { return cmn(b ^ c ^ d, a, b, x, s, t) }
  function ii(a: number, b: number, c: number, d: number, x: number, s: number, t: number) { return cmn(c ^ (b | ~d), a, b, x, s, t) }

  const bytes: number[] = []
  for (let i = 0; i < input.length; i++) bytes.push(input.charCodeAt(i))
  bytes.push(0x80)
  while (bytes.length % 64 !== 56) bytes.push(0)
  const bitLen = input.length * 8
  bytes.push(bitLen & 0xff, (bitLen >> 8) & 0xff, (bitLen >> 16) & 0xff, (bitLen >> 24) & 0xff, 0, 0, 0, 0)

  let a = 0x67452301, b = 0xefcdab89, c = 0x98badcfe, d = 0x10325476
  for (let i = 0; i < bytes.length; i += 64) {
    const m: number[] = []
    for (let j = 0; j < 16; j++) m.push(bytes[i + j * 4] | (bytes[i + j * 4 + 1] << 8) | (bytes[i + j * 4 + 2] << 16) | (bytes[i + j * 4 + 3] << 24))
    let aa = a, bb = b, cc = c, dd = d
    a = ff(a,b,c,d,m[0],7,-680876936); d = ff(d,a,b,c,m[1],12,-389564586); c = ff(c,d,a,b,m[2],17,606105819); b = ff(b,c,d,a,m[3],22,-1044525330)
    a = ff(a,b,c,d,m[4],7,-176418897); d = ff(d,a,b,c,m[5],12,1200080426); c = ff(c,d,a,b,m[6],17,-1473231341); b = ff(b,c,d,a,m[7],22,-45705983)
    a = ff(a,b,c,d,m[8],7,1770035416); d = ff(d,a,b,c,m[9],12,-1958414417); c = ff(c,d,a,b,m[10],17,-42063); b = ff(b,c,d,a,m[11],22,-1990404162)
    a = ff(a,b,c,d,m[12],7,1804603682); d = ff(d,a,b,c,m[13],12,-40341101); c = ff(c,d,a,b,m[14],17,-1502002290); b = ff(b,c,d,a,m[15],22,1236535329)
    a = gg(a,b,c,d,m[1],5,-165796510); d = gg(d,a,b,c,m[6],9,-1069501632); c = gg(c,d,a,b,m[11],14,643717713); b = gg(b,c,d,a,m[0],20,-373897302)
    a = gg(a,b,c,d,m[5],5,-701558691); d = gg(d,a,b,c,m[10],9,38016083); c = gg(c,d,a,b,m[15],14,-660478335); b = gg(b,c,d,a,m[4],20,-405537848)
    a = gg(a,b,c,d,m[9],5,568446438); d = gg(d,a,b,c,m[14],9,-1019803690); c = gg(c,d,a,b,m[3],14,-187363961); b = gg(b,c,d,a,m[8],20,1163531501)
    a = gg(a,b,c,d,m[13],5,-1444681467); d = gg(d,a,b,c,m[2],9,-51403784); c = gg(c,d,a,b,m[7],14,1735328473); b = gg(b,c,d,a,m[12],20,-1926607734)
    a = hh(a,b,c,d,m[5],4,-378558); d = hh(d,a,b,c,m[8],11,-2022574463); c = hh(c,d,a,b,m[11],16,1839030562); b = hh(b,c,d,a,m[14],23,-35309556)
    a = hh(a,b,c,d,m[1],4,-1530992060); d = hh(d,a,b,c,m[4],11,1272893353); c = hh(c,d,a,b,m[7],16,-155497632); b = hh(b,c,d,a,m[10],23,-1094730640)
    a = hh(a,b,c,d,m[13],4,681279174); d = hh(d,a,b,c,m[0],11,-358537222); c = hh(c,d,a,b,m[3],16,-722521979); b = hh(b,c,d,a,m[6],23,76029189)
    a = hh(a,b,c,d,m[9],4,-640364487); d = hh(d,a,b,c,m[12],11,-421815835); c = hh(c,d,a,b,m[15],16,530742520); b = hh(b,c,d,a,m[2],23,-995338651)
    a = ii(a,b,c,d,m[0],6,-198630844); d = ii(d,a,b,c,m[7],10,1126891415); c = ii(c,d,a,b,m[14],15,-1416354905); b = ii(b,c,d,a,m[5],21,-57434055)
    a = ii(a,b,c,d,m[12],6,1700485571); d = ii(d,a,b,c,m[3],10,-1894986606); c = ii(c,d,a,b,m[10],15,-1051523); b = ii(b,c,d,a,m[1],21,-2054922799)
    a = ii(a,b,c,d,m[8],6,1873313359); d = ii(d,a,b,c,m[15],10,-30611744); c = ii(c,d,a,b,m[6],15,-1560198380); b = ii(b,c,d,a,m[13],21,1309151649)
    a = ii(a,b,c,d,m[4],6,-145523070); d = ii(d,a,b,c,m[11],10,-1120210379); c = ii(c,d,a,b,m[2],15,718787259); b = ii(b,c,d,a,m[9],21,-343485551)
    a = safeAdd(a, aa); b = safeAdd(b, bb); c = safeAdd(c, cc); d = safeAdd(d, dd)
  }
  const hex = (n: number) => { let s = ''; for (let i = 0; i < 4; i++) s += ((n >> (i * 8 + 4)) & 0xf).toString(16) + ((n >> (i * 8)) & 0xf).toString(16); return s }
  return hex(a) + hex(b) + hex(c) + hex(d)
}

export function gravatarUrl(email: string, size = 64): string {
  const hash = md5(email.trim().toLowerCase())
  return `https://www.gravatar.com/avatar/${hash}?s=${size}&d=404`
}

export function useUserProfile() {
  const [displayName, setDisplayName] = useState('')
  const [initial, setInitial] = useState('')
  const [avatarSrc, setAvatarSrc] = useState<string | null>(null)

  useEffect(() => {
    async function load() {
      setAvatarSrc(null)
      const custom = isElectron && await getApi().settings.get('display_name')
      if (custom) {
        setDisplayName(custom)
        setInitial(custom.charAt(0).toUpperCase())
      } else {
        const info = await getApi().system.userInfo()
        const formatted = info.username.charAt(0).toUpperCase() + info.username.slice(1)
        setDisplayName(formatted)
        setInitial(formatted.charAt(0))
      }

      if (!isElectron) return
      const email = await getApi().settings.get('gravatar_email')
      if (email) {
        const url = gravatarUrl(email, 96)
        const img = new Image()
        img.onload = () => setAvatarSrc(url)
        img.onerror = async () => {
          const sysPic = await getApi().system.accountPicture()
          setAvatarSrc(sysPic || null)
        }
        img.src = url
      } else {
        const sysPic = await getApi().system.accountPicture()
        setAvatarSrc(sysPic || null)
      }
    }
    const handler = () => { void load().catch(() => {
      setDisplayName('User')
      setInitial('U')
    }) }
    handler()
    window.addEventListener('sorcerer:profile-updated', handler)
    return () => window.removeEventListener('sorcerer:profile-updated', handler)
  }, [])

  return { displayName, initial, avatarSrc }
}

function formatUptime(seconds: number): string {
  if (seconds < 60) return '<1m'
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`
}

function ProfileDetails({ name, width }: { name: string; width: number }) {
  const sessions = useSessionStore(s => s.sessions)
  const { running, since } = useMemo(() => {
    let running = 0
    let since = Infinity
    for (const session of sessions) {
      if (session.status !== 'active' || session.agentId) continue
      running++
      // Project terminals can have only a creation time. Resumes reset started_at.
      const start = session.started_at ?? session.created_at
      if (start && start > 0 && start < since) since = start
    }
    return { running, since: Number.isFinite(since) ? since : null }
  }, [sessions])
  const showClock = width >= 280
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    if (!showClock && !since) return
    let timer: ReturnType<typeof setTimeout>
    const tick = () => {
      clearTimeout(timer)
      const date = new Date()
      setNow(date)
      if (!document.hidden) timer = setTimeout(tick, 60_000 - date.getTime() % 60_000)
    }
    tick()
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [showClock, since])

  const start = since ? new Date(since * 1000) : null
  const timeOptions = { hour: 'numeric', minute: '2-digit' } as const
  const startLabel = start?.toDateString() === now.toDateString()
    ? start.toLocaleTimeString([], timeOptions)
    : start?.toLocaleDateString([], { month: 'short', day: 'numeric' })
  const elapsed = since ? formatUptime(now.getTime() / 1000 - since) : null
  const summary = `${running} running ${running === 1 ? 'session' : 'sessions'}`
  const details = start ? `${summary}. Active since ${start.toLocaleString()} (${elapsed})` : summary

  return <>
    <div className="user-info">
      <div className="user-name" title={name}>{name}</div>
      {running > 0 && (
        <div className="user-status" title={details} role="group" aria-label={details}>
          {start ? <>
            <span className="user-status-start">Active since {startLabel}</span>
            <span className="user-status-elapsed">{elapsed}</span>
          </> : summary}
        </div>
      )}
    </div>
    {showClock && (
      <div className="footer-clock">
        <span className="footer-clock-time">{now.toLocaleTimeString([], timeOptions)}</span>
        {width >= 320 && <span className="footer-clock-date">{now.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}</span>}
      </div>
    )}
  </>
}

export function SidebarFooter({ collapsed, width }: { collapsed: boolean; width: number }) {
  const openDialog = useUIStore(s => s.openDialog)
  const { displayName, initial, avatarSrc } = useUserProfile()
  const mode = collapsed ? ' sidebar-footer--collapsed' : width < 220 ? ' sidebar-footer--compact' : ''

  return (
    <div className={`sidebar-footer stagger-10${mode}`}>
      {!collapsed && <>
        {avatarSrc
          ? <img className="user-avatar user-avatar--img" src={avatarSrc} alt="" />
          : <div className="user-avatar" aria-hidden="true">{initial}</div>}
        <ProfileDetails name={displayName} width={width} />
      </>}
      <SidebarUpdate />
      <button className="footer-settings-btn" onClick={() => openDialog('settings')} aria-label="Settings" title={`Settings (${settingsShortcut})`}>
        <SettingsIcon />
      </button>
    </div>
  )
}
