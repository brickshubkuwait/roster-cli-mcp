// Shared core for the Roster CLI + MCP. Holds NO database key — it only sends your
// key to the roster-query gateway, which resolves what you can see.
import { homedir } from 'node:os'
import { readFileSync, writeFileSync, mkdirSync, rmSync, chmodSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { VERSION } from './changelog.mjs'

const ROSTER_URL = process.env.ROSTER_URL || 'https://sfmdwoxlyvajiutdmqok.supabase.co/functions/v1/roster-query'
// Public publishable key (already shipped in the web app; RLS-protected) — only the
// gateway needs it. The real access control is your key.
const APIKEY = process.env.ROSTER_APIKEY || 'sb_publishable_GLPRkt0_28FOmSuLPqqTHw_6SxNletR'

const KEYS_URL_FN = process.env.ROSTER_KEYS_URL || ROSTER_URL.replace(/\/roster-query$/, '/roster-keys')
export const CONNECT_PAGE = process.env.ROSTER_CONNECT_PAGE || 'https://roster.bricks.com.kw/connect'

export const CONNECT_URL = 'roster.bricks.com.kw/connect'
const ROSTER_DIR = join(homedir(), '.roster')
const TOKEN_FILE = join(ROSTER_DIR, 'token')

export function ensureRosterDir({ create = true } = {}) {
  try {
    if (create) mkdirSync(ROSTER_DIR, { recursive: true, mode: 0o700 })
    const st = statSync(ROSTER_DIR)
    if (st.isDirectory() && (st.mode & 0o077)) chmodSync(ROSTER_DIR, 0o700)
  } catch { /* missing dir on read, or a filesystem without modes */ }
}

// Key resolution: env wins, else the file brello auth saved.
export function getToken() {
  const env = process.env.BRELLO_TOKEN || process.env.ROSTER_TOKEN
  if (env) return env.trim()
  ensureRosterDir({ create: false })
  try {
    const st = statSync(TOKEN_FILE)
    if (st.mode & 0o077) chmodSync(TOKEN_FILE, 0o600)
  } catch { /* no saved key yet */ }
  try { return readFileSync(TOKEN_FILE, 'utf8').trim() } catch { return '' }
}
export function saveToken(t) {
  ensureRosterDir()
  writeFileSync(TOKEN_FILE, String(t).trim() + '\n', { mode: 0o600 })
  try { chmodSync(TOKEN_FILE, 0o600) } catch {}
}
export function clearToken() { try { rmSync(TOKEN_FILE) } catch {} }

export const isLegacyKey = (t) => String(t || '').trim().split('.').length === 3
export const LEGACY_HINT = `This key type is retired. Run  brello auth  to sign in with Google`

const clean = (s, max = 500) => String(s ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
const sentence = (s) => (/[.!?]$/.test(s) ? s : s + '.')

let pendingNotice = null
export const noticeOf = (r) => (r && typeof r.notice === 'string' && clean(r.notice)) || null
export function takeNotice() { const n = pendingNotice; pendingNotice = null; return n }
export function queueNotice(s) { const n = typeof s === 'string' ? clean(s) : ''; if (n) pendingNotice = n }

export async function callRoster(query, params = {}, tokenOverride) {
  const token = tokenOverride || getToken()
  if (!token) throw new Error('NO_TOKEN')
  let res
  try {
    res = await fetch(ROSTER_URL, {
      method: 'POST',
      // The version lets the server say when a newer brello is out (it arrives as `notice`).
      headers: { 'Content-Type': 'application/json', apikey: APIKEY, Authorization: `Bearer ${APIKEY}`, 'x-brello-version': VERSION },
      body: JSON.stringify({ token, query, params }),
    })
  } catch (e) {
    throw new Error(`Network error reaching roster-query: ${e.message}`)
  }
  let j
  try { j = await res.json() } catch { j = null }
  if (!res.ok || !j || j.error) {
    const server = j && typeof j.error === 'string' ? clean(j.error) : ''
    const code = /^[A-Z][A-Z_]{2,40}$/.test(server) ? server : null
    const detail = code && typeof j.message === 'string' ? clean(j.message) : ''
    const err = new Error(detail || server || `HTTP ${res.status}${j ? '' : ' (non-JSON response)'}`)
    err.status = res.status
    err.serverMessage = detail || server
    err.code = code
    err.hint = code && typeof j.hint === 'string' ? clean(j.hint) : ''
    err.retryAfter = res.headers?.get?.('retry-after') || null
    throw err
  }
  const n = noticeOf(j)
  if (n) pendingNotice = n
  return j
}

// Terminal sign-in calls on the roster-keys function. No key and no session:
// the code is public, the secret stays on this computer.
export async function callKeys(action, body = {}) {
  let res
  try {
    res = await fetch(KEYS_URL_FN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: APIKEY, Authorization: `Bearer ${APIKEY}` },
      body: JSON.stringify({ action, ...body }),
      signal: AbortSignal.timeout(20000),
    })
  } catch (e) {
    const err = new Error(`Network error reaching Roster: ${e.message}`)
    err.network = true
    throw err
  }
  let j
  try { j = await res.json() } catch { j = null }
  if (!res.ok || !j || j.error) {
    const err = new Error(clean(j?.message || j?.error || `HTTP ${res.status}`))
    err.status = res.status
    err.code = typeof j?.error === 'string' ? clean(j.error, 60) : null
    throw err
  }
  return j
}

export function describeError(e, { hints = {} } = {}) {
  try {
    const status = e?.status
    const msg = clean(e?.serverMessage || e?.message || e || 'unknown error')
    if (e?.code && status !== 401 && status !== 429) {
      const hint = clean(hints[e.code] || e.hint || '')
      return `${sentence(msg)}${hint ? ' ' + sentence(hint) : ''} (${e.code})`
    }
    const connect = msg.includes(CONNECT_URL) ? '' : ` Manage your keys at ${CONNECT_URL}.`
    if (msg === 'NO_TOKEN') return `No key yet. Run  brello auth  to sign in with Google`
    if (status === 401 || (!status && /invalid or expired/i.test(msg))) {
      if (/retired/i.test(msg)) return `${sentence(msg)} Then run  brello auth`
      return `Your key was refused (${msg}). It may be revoked or expired. Run  brello auth  to reconnect`
    }
    if (status === 429 || /rate limit|too many requests/i.test(msg)) {
      const wait = /^\d+$/.test(String(e?.retryAfter || '')) ? ` Try again in ${e.retryAfter}s.` : ' Wait a moment and try again.'
      const server = clean(e?.serverMessage || (status ? '' : msg))
      return `Too many requests${server ? ': ' + sentence(server) : '.'}${wait}`
    }
    if (/admin-scope only|admin only/i.test(msg)) return 'That one is admin only. Your key does not have access.'
    if (status === 403) {
      if (/paused/i.test(msg)) return `${sentence(msg)}${connect}`
      return `Access refused: ${sentence(msg)}${connect}`
    }
    if (/no scope|token has no scope/i.test(msg)) return `Your key has no department set. Run  brello auth  to request access again.`
    if (/Network error|fetch failed|ENOTFOUND|ETIMEDOUT|ECONNREFUSED/i.test(msg)) return 'Could not reach the roster. Check your internet and try again.'
    if (/not configured/i.test(msg)) return 'That feature is not set up yet on the server.'
    return msg
  } catch {
    return 'Something went wrong.'
  }
}

export const QUERIES = {
  stats:     { desc: 'Team dashboard: team size, open/done/overdue cards, who is active now', params: ['department', 'scope'] },
  team:      { desc: 'Your team members' },
  time_off:  { desc: 'Who is away and the day each person is back at work', params: ['person', 'period', 'from', 'to', 'department', 'scope'] },
  availability: { desc: 'Who is in on a day: available, away, on a shoot', params: ['date', 'period', 'from', 'to', 'department', 'scope'] },
  holidays:  { desc: 'Public holidays on the company calendar', params: ['period', 'from', 'to'] },
  insights:  { desc: 'How the work is going per person, client or department (admin keys)', params: ['by', 'days', 'department', 'scope', 'limit'] },
  history:   { desc: 'One person\'s cards with every comment and move in a date range (admin keys)', params: ['who', 'from', 'to', 'limit', 'offset'] },
  overdue:   { desc: 'Overdue cards for your team (past due, not done)', params: ['department', 'scope'] },
  workload:  { desc: 'Open + overdue card counts per person', params: ['department', 'scope'] },
  active:      { desc: 'Who is tracking time right now (live Hubstaff timers)' },
  comments:    { desc: 'Recent comments on your team’s cards', params: ['department', 'scope', 'limit'] },
  reactions:   { desc: 'Recent emoji reactions on your team’s cards' },
  activity:    { desc: 'Recent activity on your team’s cards — moves, comments, edits', params: ['department', 'scope', 'limit'] },
  card_activity: { desc: 'One card’s comments and activity trail in one feed, newest first', params: ['id', 'include', 'limit', 'offset'] },
  search:      { desc: 'Search cards by title/client — team scope by default, --board for the whole board', params: ['q', 'scope', 'department'] },
  user:        { desc: 'Everything for one person: every card, live AND archived, with their open/done/archived totals', params: ['who', 'limit', 'offset'] },
  scope:       { desc: 'One client in one month: contracted vs shot vs delivered vs approved, per contract', params: ['client', 'month'] },
  client:      { desc: 'Everything for one client — every in-scope card (live + done), who is on it, with open/done/overdue totals', params: ['client', 'department'] },
  due:         { desc: 'Cards due soon — the next N days (default 7), soonest first', params: ['days', 'department'] },
  done:        { desc: 'Recently completed cards — the last N days (default 14)', params: ['days', 'department'] },
  blocked:     { desc: 'Blocked or stuck cards — explicit blockers, or overdue by 3+ days', params: ['department'] },
  recent:      { desc: 'Recently touched cards across your team (default 20)', params: ['n', 'department'] },
  now:         { desc: 'Live pulse — who is tracking now, what is due today, and the latest card moves', params: ['department'] },
  card:        { desc: 'Full card detail — workflow, Studio, Salesforce, send/view receipt, Slack thread, sizes and approved copy', params: ['id'] },
  stages:      { desc: 'Board stages with open card counts — team scope by default, --board for board totals', params: ['department', 'scope'] },
  cards:       { desc: 'Every card in a stage or matching filters: brello cards "Ready for Sprint" --board [--unassigned] [--history]', params: ['stage', 'scope', 'assignee', 'client', 'done', 'history', 'department', 'created_after', 'created_before', 'completed_after', 'completed_before', 'archived', 'limit', 'offset'] },
  stage_stats: { desc: 'Stage usage over the board\'s whole history: cards entered, median/p90 dwell hours and skip rate per stage, by department or client', params: ['department', 'client'] },
  departments: { desc: 'The roster’s departments and headcount' },
  shoots:      { desc: 'The whole shoot schedule, company-wide: by date range, client, type and status', params: ['from', 'to', 'client', 'type', 'status', 'include_removed'] },
  clients:     { desc: 'Client directory: logo, Instagram handle, industry, account people and open cards', params: ['q', 'active', 'scope', 'department'] },
  meetings:    { desc: 'Meetings with owner, attendees and minutes status, by date range, client and owner', params: ['from', 'to', 'client', 'owner', 'limit', 'scope'] },
  meeting:     { desc: 'One meeting with the minutes as they were written, and its action items', params: ['id', 'scope'] },
  readiness:   { desc: 'Upcoming shoots in the next N days (default 7) and what is missing: plan, budget, models, props, call time', params: ['days'] },
  studio:      { desc: 'Bricks Studio review feed — submissions, status/version, comments, client views and links', params: ['q', 'scope', 'department'] },
  ps_issues: { desc: 'Open Product Support issues (admin only)' },
  audit:     { desc: 'Access log — who queried what, when (admin only)' },
}
