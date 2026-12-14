#!/usr/bin/env node
// Brello CLI — query your team's work.
//   brello auth   (one time, or  pbpaste | brello login)   then:
//   brello stats | team | overdue | workload | active
//   brello comments | reactions | search "<text>" | card <id> | shoots | readiness | help
//   brello meetings | meeting <id>   (the minutes and the action items)
//   Add --json to any command for machine output (raw JSON, no banner, no colour).
import { callRoster, QUERIES, clearToken, getToken, ensureRosterDir, describeError, isLegacyKey, CONNECT_URL } from './lib/client.mjs'
import { printNotice, printLegacyHint } from './lib/auth.mjs'
import { CHANGELOG, VERSION } from './lib/changelog.mjs'
import { DOCS_URL, KEYS_URL, KEY_GUIDE } from './lib/docs.mjs'
import { parseScopeArgs, deliverableRows, extraRows, entryHeading } from './lib/scope.mjs'
import { STUDIO_SUBS, parseStudioArgs, runStudioRequest } from './lib/studio.mjs'
import { downloadTo, ensureDir, pickAttachments, planDownloads } from './lib/download.mjs'
import { homedir } from 'node:os'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// --json anywhere on the line: machine output. The raw JSON response goes to
// stdout, with no banner, spinner, colour or notice line (the notice stays in
// the JSON). Errors print as {"ok":false,"error":...} with exit code 1.
const ARGV = process.argv.slice(2)
const JSON_OUT = ARGV.includes('--json')
const [cmd, ...rest] = ARGV.filter(a => a !== '--json')
// Pipes are async in Node, and the many process.exit() calls below would cut
// piped output at 64 KB (brello clients --json | jq). Blocking writes flush first.
for (const s of [process.stdout, process.stderr]) s._handle?.setBlocking?.(true)
const emit = (o) => process.stdout.write(JSON.stringify(o, null, 2) + '\n')
function emitError(e, extra = {}) {
  emit({ ok: false, error: describeError(e, extra), code: e?.code || null, status: e?.status || null })
  process.exit(1)
}

// ── terminal style kit: ANSI palette + box-drawing (no-ops when piped) ──
const TTY = process.stdout.isTTY && !JSON_OUT
const wrap = (code) => (s) => TTY ? `\x1b[${code}m${s}\x1b[0m` : String(s)
const c = {
  bold: wrap(1), dim: wrap(2), cyan: wrap(36), green: wrap(32),
  amber: wrap(33), red: wrap(31), magenta: wrap(35), grey: wrap(90),
}
const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '')

// ── braille fetch shimmer: spins on stderr while we wait on the gateway, so
// piped/redirected stdout stays clean. No-op unless stderr is a real TTY. ──
const SPIN = process.stderr.isTTY && !JSON_OUT
const BRAILLE = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
function startSpinner(label = 'querying roster') {
  if (!SPIN) return () => {}
  process.stderr.write('\x1b[?25l') // hide cursor
  let i = 0
  const tick = () => process.stderr.write('\r  ' + c.cyan(BRAILLE[i = (i + 1) % BRAILLE.length]) + ' ' + c.dim(label) + ' …')
  tick()
  const id = setInterval(tick, 80)
  return () => { clearInterval(id); process.stderr.write('\r\x1b[2K\x1b[?25h') } // erase line + show cursor
}
async function withSpinner(label, fn) {
  const stop = startSpinner(label)
  try { return await fn() } finally { stop() }
}
const vlen = (s) => stripAnsi(s).length
const padEndV = (s, w) => s + ' '.repeat(Math.max(0, w - vlen(s)))
const trunc = (s, w) => { s = String(s ?? ''); return s.length > w ? s.slice(0, Math.max(1, w - 1)) + '…' : s }
// Auto-detect a Google Maps link in a location string (or build a maps SEARCH
// url for a plain address), and render it as an OSC-8 terminal hyperlink so the
// location is clickable in the terminal — same idea as SmartLocation on the web.
const MAPS_RE = /maps\.google\.|google\.[a-z.]+\/maps|maps\.app\.goo\.gl|goo\.gl\/maps/i
function mapsUrl(text) {
  const t = String(text || '').trim()
  const m = t.match(/(https?:\/\/\S+)/i)
  if (m) return m[1].replace(/[),.;]+$/, '')
  return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(t)
}
const osc8 = (url, label) => `\x1b]8;;${url}\x1b\\${label}\x1b]8;;\x1b\\`
const MAXW = 46
// Semantic cell colour: status / thread-count / booleans light up.
function paint(col, val) {
  const s = String(val ?? '')
  if (!s) return c.dim('·')
  if (col === 'status') return s === 'live' ? c.green(s) : s === 'done' ? c.cyan(s) : s === 'archived' ? c.grey(s) : s === 'away now' ? c.amber(s) : s === 'upcoming' ? c.cyan(s) : s === 'back' ? c.grey(s) : s
  if (col === 'back') return c.green(s)
  if (col === 'open_threads' || col === 'overdue') return (+s > 0) ? c.amber(s) : c.dim(s)
  if (col === 'done') return s === 'true' ? c.green('✓') : s === 'false' ? c.dim('·') : s
  if (col === 'archived') return s === 'true' ? c.grey('archived') : s
  if (col === 'missing') return s === 'ready' ? c.green('✓ ready') : c.amber(s)
  return s
}

// ── first-run welcome theatre: guaranteed even when npm hides the postinstall
// output. Plays once (marker in ~/.roster/.welcomed), only in a real terminal,
// and not for `auth`/`login` (those have their own animation). ──
const MARK = join(homedir(), '.roster', '.welcomed')
if (TTY && !existsSync(MARK)) {
  try { ensureRosterDir(); writeFileSync(MARK, new Date().toISOString()) } catch { /* */ }
  if (cmd !== 'auth' && cmd !== 'login') {
    try { const { playBoot } = await import('./lib/banner.mjs'); await playBoot() } catch { /* */ }
  }
}

// ── new-version notice: real terminal only (TTY is already false under --json),
// at most one registry check a day, done by a detached child so no command ever
// waits on it or fails because of it. The MCP server never loads this. ──
if (TTY && !process.env.BRELLO_NO_UPDATE_CHECK) {
  try {
    const { versionNotice, refreshInBackground } = await import('./lib/update-check.mjs')
    const { line, stale } = versionNotice({ current: VERSION })
    if (line) process.stderr.write(c.dim('  ' + line) + '\n')
    if (stale) refreshInBackground()
  } catch { /* silent */ }
}

// ── auth: interactive, prompts for the token + a little terminal theatre ──
if (cmd === 'docs') {
  if (JSON_OUT) { emit({ ok: true, docs: DOCS_URL, keys: KEYS_URL, key_help: KEY_GUIDE }); process.exit(0) }
  console.log(`Developer hub: ${DOCS_URL}\nMy keys: ${KEYS_URL}\nKey help: brello help keys`)
  process.exit(0)
}
if (cmd === 'auth') { const { runAuth } = await import('./lib/auth.mjs'); await runAuth(); process.exit(0) }

if (cmd === 'logout') { clearToken(); JSON_OUT ? emit({ ok: true, key_removed: true }) : console.log(c.green('✓') + ' key removed'); process.exit(0) }
if (cmd === 'whoami') {
  const t = getToken()
  if (JSON_OUT) { emit({ ok: true, key_set: !!t, legacy_key: !!t && isLegacyKey(t) }); process.exit(0) }
  console.log(t ? c.green('✓') + ' a key is set' : c.red('✗') + ' no key  ' + c.dim('· run:  ') + c.cyan('brello auth'))
  if (t) printLegacyHint(t)
  process.exit(0)
}
if (cmd === 'changelog' || cmd === 'whatsnew') {
  if (JSON_OUT) { emit({ ok: true, installed: VERSION, releases: CHANGELOG }); process.exit(0) }
  console.log('\n' + c.bold('brello changelog') + c.dim('  ·  current  ') + c.cyan('v' + VERSION) + '\n')
  for (const r of CHANGELOG) {
    console.log(c.bold(c.cyan('v' + r.version)) + c.dim('  ·  ' + r.date + '  ·  ') + c.bold(r.title))
    for (const it of r.items) console.log(c.dim('   • ') + it)
    console.log('')
  }
  console.log(c.dim('  update:  ') + c.cyan('npm i -g brello') + '\n')
  process.exit(0)
}

// command -> { q: query name, arg: hint, admin: bool }
const COMMANDS = {
  stats:       { q: 'stats' },
  team:        { q: 'team' },
  out:         { q: 'time_off', arg: '[name] [--today|--week|--next-week|--month] [--from YYYY-MM-DD --to YYYY-MM-DD]' },
  back:        { q: 'time_off', arg: '<name>' },
  leaves:      { q: 'time_off', arg: '[name] [flags]' },
  available:   { q: 'availability', arg: '[YYYY-MM-DD] [--tomorrow|--week|--next-week] [--from YYYY-MM-DD --to YYYY-MM-DD]' },
  holidays:    { q: 'holidays', arg: '[--from YYYY-MM-DD --to YYYY-MM-DD]' },
  insights:    { q: 'insights', arg: '[person|client|department] [--days N] [--board] [--department "<name>"]' },
  history:     { q: 'history', arg: '<name> --from YYYY-MM-DD --to YYYY-MM-DD [--limit n] [--offset n] [--json]' },
  overdue:     { q: 'overdue' },
  workload:    { q: 'workload' },
  active:      { q: 'active' },
  comments:    { q: 'comments' },
  reactions:   { q: 'reactions' },
  activity:    { q: 'activity' },
  'card-activity': { q: 'card_activity', arg: '<card> [--include comments|activity] [--limit n] [--offset n]' },
  search:      { q: 'search', arg: '"<text>"' },
  user:        { q: 'user', arg: '<name> [--limit n] [--offset n]' },
  card:        { q: 'card', arg: '<id> [--download <folder>] [--file <name>]' },
  client:      { q: 'client', arg: '"<name>"' },
  scope:       { q: 'scope', arg: '"<client>" --month YYYY-MM [--json]' },
  due:         { q: 'due', arg: '[days]' },
  done:        { q: 'done', arg: '[days]' },
  blocked:     { q: 'blocked' },
  recent:      { q: 'recent', arg: '[n]' },
  now:         { q: 'now' },
  stages:      { q: 'stages' },
  cards:       { q: 'cards', arg: '["<stage>"] [flags]' },
  'stage-stats': { q: 'stage_stats', arg: '[--department "<name>"] [--client "<name>"]' },
  departments: { q: 'departments' },
  shoots:      { q: 'shoots', arg: '[--from YYYY-MM-DD --to YYYY-MM-DD] [flags]' },
  meetings:    { q: 'meetings', arg: '[--from YYYY-MM-DD --to YYYY-MM-DD] [flags]' },
  meeting:     { q: 'meeting', arg: '<id>' },
  clients:     { q: 'clients', arg: '["<name>"] [--all]' },
  readiness:   { q: 'readiness', arg: '[--days 7] [--json]' },
  studio:      { q: 'studio', arg: '[filter]' },
  'ps-issues': { q: 'ps_issues', admin: true },
  audit:       { q: 'audit', admin: true },
}

// write commands — act on a single card. <card> is a card id OR an exact,
// unique card name. `q` is the server action; `arg` is the usage hint.
const WRITES = {
  comment:  { q: 'comment',      arg: '<card> <text…>' },
  move:     { q: 'move',         arg: '<card> <list…> [--reason "<why>"]' },
  due:      { q: 'set_due',      arg: '<card> <date|clear> [--reason "<why>"]' },
  done:     { q: 'mark_done',    arg: '<card> [--undo]' },
  priority: { q: 'set_priority', arg: '<card> <top|high|medium|low|none>' },
  assign:   { q: 'assign',       arg: '<card> <name…|none> [--reason "<why>"]' },
  rename:   { q: 'rename',       arg: '<card> <new name…>' },
  describe: { q: 'describe',     arg: '<card> <text…>' },
  archive:  { q: 'archive',      arg: '<card> [--restore]' },
}
const isNumericArg = (s) => /^\d+$/.test(String(s || '').trim())
// due / done are ALSO read commands. Route to the write path only when it clearly
// means "act on a card": a first argument that isn't a bare number of days.
function wantsWrite(name, args) {
  if (!WRITES[name]) return false
  if (!COMMANDS[name]) return true
  return args.length > 0 && !isNumericArg(args[0])
}
const REASON_WRITES = new Set(['move', 'due', 'assign'])
// One sentence about --department, reused by every read the gateway takes it on.
const DEPT_HELP = ' --department "<name>" narrows it to one department ("Video Edit") or a whole family ("Video Post Production" = Video Edit + Reel Video Edit + Motion).'
const CLI_HINTS = {
  DUE_REQUIRED: 'Set one first with  brello due <card> YYYY-MM-DD, then move it again',
  REASON_REQUIRED: 'Run it again with  --reason "<why>"',
}
async function runWrite(name, args, flags, reason = null) {
  const card = (args[0] || '').trim()
  if (!card) { console.error(`Add a card id or name, e.g.   brello ${name} 1c11685c …`); process.exit(1) }
  const tail = args.slice(1)
  const params = { card }
  if (name === 'comment') {
    params.body = tail.join(' ').trim()
    if (!params.body) { console.error('Add the comment text, e.g.   brello comment 1c11685c "final cut is up"'); process.exit(1) }
  } else if (name === 'move') {
    params.to = tail.join(' ').trim()
    if (!params.to) { console.error('Add the list to move it to, e.g.   brello move 1c11685c In Progress'); process.exit(1) }
  } else if (name === 'due') {
    const v = tail.join(' ').trim()
    params.due = (v === '' || /^(clear|none)$/i.test(v)) ? null : v
  } else if (name === 'done') {
    params.done = !flags.has('--undo')
  } else if (name === 'priority') {
    const v = (tail[0] || '').trim().toLowerCase()
    params.priority = /^(none|clear)$/.test(v) ? '' : v
  } else if (name === 'assign') {
    const v = tail.join(' ').trim()
    params.to = /^(none|unassign|unassigned)$/i.test(v) ? '' : v
  } else if (name === 'rename') {
    params.name = tail.join(' ').trim()
    if (!params.name) { console.error('Add the new name, e.g.   brello rename 1c11685c New title'); process.exit(1) }
  } else if (name === 'describe') {
    params.description = tail.join(' ').trim()
    if (!params.description) { console.error('Add the description text, e.g.   brello describe 1c11685c "the full brief"'); process.exit(1) }
  } else if (name === 'archive') {
    if (flags.has('--restore')) params.restore = true
  }
  if (reason !== null) {
    if (!REASON_WRITES.has(name)) { console.error('--reason works with move, due and assign.'); process.exit(1) }
    if (!reason.trim()) { console.error('Add the reason text, e.g.   brello due 1c11685c 2026-10-20 --reason "client moved the shoot"'); process.exit(1) }
    params.reason = reason.trim()
  }
  try {
    const r = await withSpinner(`${name} · ${card}`, () => callRoster(WRITES[name].q, params))
    if (JSON_OUT) { emit(r); return }
    const detail = r.detail || (r.comment_id ? 'comment added' : 'done')
    console.log('  ' + c.green('✓') + ' ' + detail)
    printNotice()
  } catch (e) {
    if (JSON_OUT) emitError(e, { hints: CLI_HINTS })
    console.error('  ' + c.red('✗') + ' ' + describeError(e, { hints: CLI_HINTS }))
    process.exit(1)
  }
}

// create — mint a NEW card. The title is everything not behind a flag; the rest
// come as value flags:  brello create "Spirit Felice Bahrain artwork"
//   --assignee Abrar --due 2026-07-22 --client "Spirit Felice" --dept Design
//   --priority high --list "Ready for Sprint" --desc "the brief"
async function runCreate(rest) {
  const opts = {}
  const words = []
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]
    if (a.startsWith('--')) {
      const key = a.slice(2)
      const next = rest[i + 1]
      opts[key] = (next && !next.startsWith('--')) ? rest[++i] : ''
    } else words.push(a)
  }
  const name = (opts.name || words.join(' ')).trim()
  if (!name) { console.error('Add a card title, e.g.   brello create "Spirit Felice Bahrain artwork" --assignee Abrar --due 2026-07-22'); process.exit(1) }
  const params = { name }
  const list = opts.list || opts.stage
  const who = opts.assignee || opts.assign || opts.to
  const dept = opts.dept || opts.department
  const desc = opts.desc || opts.description
  if (list) params.list = list
  if (who) params.assignee = who
  if (opts.due) params.due = opts.due
  if (opts.client) params.client = opts.client
  if (dept) params.department = dept
  if (opts.priority) params.priority = opts.priority
  if (desc) params.description = desc
  try {
    const r = await withSpinner(`create · ${name}`, () => callRoster('create', params))
    if (JSON_OUT) { emit(r); return }
    const bits = [
      r.list && `in ${r.list}`, r.assignee && `→ ${r.assignee}`,
      r.due && `due ${r.due}`, r.priority && `${r.priority} priority`,
    ].filter(Boolean).join(c.dim(' · '))
    console.log('  ' + c.green('✓') + ' created ' + c.bold(r.card) + (bits ? '  ' + c.dim(bits) : '') + (r.id ? c.dim('  ·  ' + String(r.id).slice(0, 8)) : ''))
    printNotice()
  } catch (e) {
    if (JSON_OUT) emitError(e)
    console.error('  ' + c.red('✗') + ' ' + describeError(e))
    process.exit(1)
  }
}

// scope: contracted vs shot vs delivered for one client and month. --json
// prints the gateway response untouched; otherwise one table per contract.
async function runScope(rest) {
  const a = parseScopeArgs(rest)
  if (a.error) { console.error(a.error); process.exit(1) }
  const params = { client: a.client, ...(a.month ? { month: a.month } : {}) }
  let r
  try {
    r = await withSpinner(`scope · ${a.client}`, () => callRoster('scope', params))
  } catch (e) {
    if (JSON_OUT) emitError(e)
    console.error('✖ ' + describeError(e))
    process.exit(1)
  }
  // The global --json is taken off argv before commands see it, so honour JSON_OUT too.
  if (a.json || JSON_OUT) { emit(r); printNotice(); return }
  if (!r.client) {
    console.log('\n' + c.dim('  · ') + c.amber(r.note || 'no client matching that name in your scope') + '\n')
    printNotice()
    return
  }
  console.log(`\n${c.cyan('❯')} ${c.bold(r.client)}${c.dim('  scope · ' + r.month)}`)
  if (!r.data?.length) console.log(c.dim('  · no contract is live in that month'))
  for (const entry of r.data || []) {
    const h = entryHeading(entry)
    console.log(`\n  ${c.bold(h.title)}${h.sub ? c.dim('  ' + h.sub) : ''}`)
    table(deliverableRows(entry), 'scope')
    const extras = extraRows(entry.extras)
    if (extras.length) { console.log(c.dim('  extras')); table(extras, 'scope') }
    for (const n of entry.notes || []) console.log('  ' + c.dim('▸ ') + c.amber(n))
  }
  const loose = extraRows(r.extras_unlinked)
  if (loose.length) { console.log('\n' + c.dim('  extras with no matching contract')); table(loose, 'scope') }
  for (const n of r.notes || []) console.log('  ' + c.dim('▸ ' + n))
  console.log('  ' + c.dim('legend:  ' + LEGENDS.scope))
  console.log(c.dim(`\n  ↳ brello help scope  ·  what each column means\n`))
  printNotice('\n\n')
}

// studio <command>: Bricks Studio with the same key. --json prints Studio's
// response untouched; comments --csv prints the CSV body and nothing else.
const id8 = (v) => (v ? String(v).slice(0, 8) : '')
const day = (v) => (v ? String(v).slice(0, 10) : '')
const link = (url, label) => (url ? (TTY ? osc8(url, c.cyan(label)) : url) : '')
function scalars(o, skip = []) {
  const out = {}
  for (const [k, v] of Object.entries(o || {})) {
    if (skip.includes(k) || v === null || v === undefined || v === '' || typeof v === 'object') continue
    out[k] = typeof v === 'string' ? trunc(v.replace(/\s+/g, ' '), 120) : v
  }
  return out
}
function pageLine(r, sub) {
  if (typeof r.count !== 'number') return
  const shown = Array.isArray(r.data) ? r.data.length : 0
  const more = r.next_offset != null ? `  ·  next page:  brello studio ${sub} --offset ${r.next_offset}` : ''
  console.log('  ' + c.dim(`${shown} of ${r.count}${more}`))
}
function studioRender(sub, r) {
  const d = r.data
  if (sub === 'whoami') {
    const u = r.user || {}, k = r.key || {}
    printObject({ name: u.name, email: u.email, org: u.orgSlug, role: u.orgRole, access: u.access, view_only: u.readOnly ? 'yes' : 'no', key: k.label, expires: k.expiresAt, studio_permissions: (k.studio || []).length ? k.studio.join(', ') : 'none yet, ask an admin' })
    return
  }
  if (sub === 'submissions') {
    table((d || []).map(s => ({ id: id8(s.id), title: s.title, client: s.client, type: s.type, status: s.status, internal: s.internalStatus, version: s.latest?.label || s.latest?.number || '', comments: s.comments, updated: day(s.updatedAt) })))
    pageLine(r, sub)
    return
  }
  if (sub === 'submission') {
    console.log(`\n${c.cyan('❯')} ${c.bold(d.title || id8(d.id))}${c.dim('  ' + [d.client, d.type].filter(Boolean).join(' · '))}`)
    printObject({ id: d.id, status: d.status, internal: d.internalStatus, owner: d.owner, plan: d.plan?.name, comments: d.comments, shared: d.shared ? 'yes' : 'no', updated: day(d.updatedAt) })
    const versions = d.versions || []
    console.log('')
    table(versions.map(v => ({ version: v.label || v.number, id: id8(v.id), status: v.status, internal: v.internalStatus, client_sees: v.hiddenFromClient ? 'hidden' : 'yes', files: (v.files || []).length, by: v.uploadedBy, at: day(v.createdAt) })))
    for (const v of versions) {
      if (!(v.files || []).length) continue
      console.log('\n  ' + c.bold(String(v.label || 'v' + v.number)) + c.dim('  files'))
      for (const f of v.files) {
        const links = [link(f.preview, 'preview'), link(f.download, 'download')].filter(Boolean)
        console.log('  ' + c.dim('▸ ') + f.fileName + c.dim('  ' + id8(f.id)) + (TTY ? '  ' + links.join(c.dim(' · ')) : ''))
        if (!TTY) for (const [label, url] of [['preview', f.preview], ['download', f.download]]) if (url) console.log('      ' + label + ': ' + url)
      }
    }
    if (d.url) console.log('\n  ' + c.dim('open: ') + d.url)
    return
  }
  if (sub === 'comments') {
    table((d || []).map(x => ({ at: String(x.createdAt || '').slice(0, 16).replace('T', ' '), version: x.versionLabel || x.version, by: x.author, type: x.type, timecode: x.timecode || '', file: x.file || '', comment: x.body, resolved: x.resolved ? 'yes' : '' })))
    if (r.url) console.log('\n  ' + c.dim('open: ') + r.url)
    return
  }
  if (sub === 'comment') {
    console.log('  ' + c.green('✓') + ' team comment added' + c.dim(`  ·  ${d?.versionLabel || 'v' + (d?.version ?? '?')}${d?.timecode ? ' at ' + d.timecode : ''}`))
    if (r.url) console.log('  ' + c.dim('open: ') + r.url)
    return
  }
  if (sub === 'upload') {
    console.log('  ' + c.green('✓') + ` uploaded ${d?.label || 'version ' + (d?.number ?? '')}` + c.dim(`  ·  ${(d?.files || []).length} file${(d?.files || []).length === 1 ? '' : 's'}  ·  hidden from the client until it is sent from Studio`))
    if (r.url) console.log('  ' + c.dim('open: ') + r.url)
    return
  }
  if (sub === 'status') {
    console.log('  ' + c.green('✓') + ` internal status ${d?.internalStatus || 'updated'}` + c.dim(d?.versionNumber ? `  ·  v${d.versionNumber}` : ''))
    if (r.url) console.log('  ' + c.dim('open: ') + r.url)
    return
  }
  if (sub === 'plans') {
    table((d || []).map(p => ({ id: id8(p.id), name: p.name, client: p.client, status: p.status, shoot: day(p.shootDate || p.shoot?.date), owner: p.owner, submissions: p.submissions, updated: day(p.updatedAt) })))
    pageLine(r, sub)
    return
  }
  if (sub === 'plan') {
    printObject(scalars(d, ['shareToken', 'isPublic']))
    if (r.editable) console.log('\n  ' + c.dim('editable: ' + r.editable.join(', ') + '   e.g.  brello studio plan ' + id8(d?.id) + ' --set status=READY'))
    if (r.url) console.log('  ' + c.dim('open: ') + r.url)
    return
  }
  if (sub === 'clients') {
    table((d || []).map(x => ({ id: id8(x.id), name: x.name, ...(x.active !== undefined ? { active: x.active ? 'yes' : 'no', submissions: x.submissions, plans: x.plans, items: x.items } : {}) })))
    return
  }
  if (sub === 'items') {
    console.log(`\n${c.cyan('❯')} ${c.bold(r.client || '')}${c.dim(`  items · ${r.count ?? 0}${r.catalogCount !== undefined ? ' (' + r.catalogCount + ' in the catalog)' : ''}`)}`)
    table((d || []).map(x => ({ name: x.name, category: x.category || '', source: x.source || '', catalog: x.inCatalog ? 'yes' : 'plan only' })))
    return
  }
  if (Array.isArray(d)) table(d)
  else printObject(d)
}
async function runStudio(rest) {
  const p = parseStudioArgs(rest)
  if (p.error) {
    if (JSON_OUT) emitError(new Error(p.error))
    console.error(p.error)
    process.exit(1)
  }
  let r
  try {
    r = await withSpinner(`studio · ${p.sub}`, () => runStudioRequest(p))
  } catch (e) {
    if (JSON_OUT && !p.csv) emitError(e)
    console.error('✖ ' + describeError(e))
    process.exit(1)
  }
  if (p.csv) { process.stdout.write(typeof r === 'string' ? r : JSON.stringify(r)); printNotice(); return }
  if (JSON_OUT) { emit(r); return }
  if (!['submission', 'comment', 'upload', 'status', 'items'].includes(p.sub)) {
    console.log(`\n${c.cyan('❯')} ${c.bold('studio ' + p.sub)}${typeof r.count === 'number' ? c.dim(` · ${r.count} result${r.count === 1 ? '' : 's'}`) : ''}`)
  }
  studioRender(p.sub, r)
  if (!['comment', 'upload', 'status'].includes(p.sub)) console.log(c.dim(`\n  ↳ brello help studio  ·  every Studio command\n`))
  printNotice('\n\n')
}

function table(rows, ctx) {
  if (!rows || !rows.length) { console.log(emptyLine(ctx)); return }
  if (typeof rows[0] !== 'object') { rows.forEach(r => console.log('  ' + c.cyan('›') + ' ' + r)); return }
  const cols = [...new Set(rows.flatMap(r => Object.keys(r)))]
  const w = Object.fromEntries(cols.map(col => [col, Math.min(MAXW, Math.max(col.length, ...rows.map(r => String(r[col] ?? '').length)))]))
  const bar = (l, m, rt) => c.dim('  ' + l + cols.map(col => '─'.repeat(w[col] + 2)).join(m) + rt)
  const row = (cells, fn) => '  ' + c.dim('│') + cols.map(col => ' ' + padEndV(fn(col, cells[col]), w[col]) + ' ').join(c.dim('│')) + c.dim('│')
  console.log(bar('┌', '┬', '┐'))
  console.log(row(Object.fromEntries(cols.map(col => [col, col])), (col) => c.bold(c.cyan(trunc(col.toUpperCase().replace(/_/g, ' '), w[col])))))
  console.log(bar('├', '┼', '┤'))
  rows.forEach(r => console.log(row(r, (col, v) => paint(col, trunc(v, w[col])))))
  console.log(bar('└', '┴', '┘'))
}

// Some reads return nested detail that does not fit a terminal table. Keep
// the table to the columns people scan; --json still has everything.
function displayRows(q, rows) {
  if (!Array.isArray(rows)) return rows
  if (q === 'shoots') return rows.map(({ checklist, ...row }) => row)
  if (q === 'readiness') {
    return rows.map(r => ({
      date: r.date,
      in: r.in_days === 0 ? 'today' : r.in_days === 1 ? '1 day' : `${r.in_days} days`,
      time: r.time || '',
      client: r.client || '',
      account: r.account || '',
      missing: r.ready ? 'ready' : r.missing,
    }))
  }
  return rows
}

// One meeting reads as a page, not a key/value list: the minutes are prose and
// the action items are a table. --json still returns the response untouched.
function renderMeeting(r) {
  const m = r.data
  if (!m) { console.log(emptyLine('meeting')); if (r.note) console.log(c.dim('  ' + r.note)); return }
  const when = String(m.start || '').slice(0, 16).replace('T', ' ')
  const sub = [m.client, when, m.owner, m.online ? 'online' : m.location || m.location_mode].filter(Boolean).join(' · ')
  console.log(`  ${c.dim('┃ ')}${c.bold(m.title || 'Meeting')}${c.dim('  ' + String(m.id).slice(0, 8))}`)
  if (sub) console.log(`  ${c.dim('┃ ')}${c.dim(sub)}`)
  const guests = (m.attendees || []).map(a => a.name).filter(Boolean)
  if (guests.length) console.log(`  ${c.dim('┃ ')}${c.dim('with ' + guests.join(', '))}`)
  if (m.agenda) console.log(`  ${c.dim('┃ ')}${c.dim('agenda: ')}${m.agenda}`)
  console.log('')
  const by = m.minutes_by ? ' by ' + m.minutes_by : ''
  if (m.minutes) {
    console.log('  ' + c.bold(c.cyan('MINUTES')) + c.dim(`  ${m.minutes_status}${by}`))
    for (const line of String(m.minutes).split('\n')) console.log('    ' + line)
  } else {
    console.log('  ' + c.bold(c.cyan('MINUTES')) + c.dim('  none written yet'))
  }
  console.log('')
  console.log('  ' + c.bold(c.cyan('ACTION ITEMS')) + c.dim(`  ${m.action_items_open ?? 0} still open`))
  table((m.action_items || []).map(a => ({
    item: a.text, owner: a.owner || '', due: a.due || '', done: a.done ? '✓' : '', card: a.card || '',
  })), 'meeting')
  if (m.link) console.log('\n  ' + c.dim('↗ ') + link(m.link, 'open in the Roster'))
  if (m.gemini_notes_url) console.log('  ' + c.dim('↗ ') + link(m.gemini_notes_url, 'the calendar event'))
}

function printObject(o) {
  // Left-bar key/value list (used for stats + a single card) instead of raw JSON.
  if (o == null) { console.log(c.dim('  · nothing here right now')); return }
  const w = Math.max(...Object.keys(o).map(k => k.length))
  // numeric values get a tiny sparkbar scaled to the largest number in this object.
  const nums = Object.values(o).map(Number).filter(n => Number.isFinite(n))
  const peak = nums.length ? Math.max(...nums, 1) : 0
  const BLK = ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉', '█'] // 0..8 eighths
  const sparkbar = (n) => {
    if (!peak || !Number.isFinite(n) || n <= 0) return ''
    const eighths = Math.max(1, Math.round((n / peak) * 64)) // up to 8 full blocks
    return '█'.repeat(Math.floor(eighths / 8)) + BLK[eighths % 8]
  }
  for (const [k, v] of Object.entries(o)) {
    const n = Number(v)
    const isNum = v !== '' && v != null && Number.isFinite(n)
    let val = v == null ? c.dim('—') : (typeof v === 'object' ? JSON.stringify(v) : String(v))
    if (k === 'location' && v && TTY) val = osc8(mapsUrl(String(v)), c.cyan(String(v))) + c.dim(' ↗')
    const bar = isNum ? '  ' + c.cyan(sparkbar(n)) : ''
    console.log('  ' + c.dim('┃ ') + c.cyan((k.replace(/_/g, ' ')).padEnd(w)) + '  ' + val + bar)
  }
}

// ── per-command clarity: a focused detail panel ( brello help <command> ),
// a shared one-line column legend, and friendlier empty-state copy. One source
// of truth keyed by command NAME (aliases resolved below). ──
const DETAIL = {
  docs: { sum: 'Developer hub, setup guides, commands and troubleshooting.', extra: DOCS_URL },
  keys: { sum: 'Sign in, use and renew your Brello key.', extra: KEY_GUIDE.join('\n\n') + '\n\nMy keys: ' + KEYS_URL },
  auth:        { sum: 'Sign in. Press Enter, sign in with your Bricks Google account and request access. An admin approves, your terminal is connected.', extra: `Need a key? Run brello auth and sign in with your Bricks Google account. The browser opens ${CONNECT_URL}; once an admin approves, this terminal saves the key to ~/.roster by itself. Approved once: after that your terminal reconnects on its own. Closed the terminal? Run brello auth again within 24 hours of the approval. Have a key from an admin? Type it at the same prompt.` },
  login:       { sum: 'Sign in from a pipe with a key from an admin, with no prompt.', extra: 'Reads the key from stdin, checks it, then saves it.  e.g.  pbpaste | brello login   Passing the key as an argument is not supported, so it never lands in your shell history. Everyone else runs brello auth.' },
  stats:       { sum: 'A live dashboard for your whole team in one glance.', extra: 'No argument. Shows team size, open / done / overdue counts, what is due this week, cards with no due date, and how many people are tracking time right now.' + DEPT_HELP },
  team:        { sum: 'Your team members — names, departments and roles.', extra: 'No argument. A ● now marker means that person has a live Hubstaff timer. AWAY shows the day someone on time off is back.' },
  out:         { sum: 'Who is away, and the day each person is back at work.', extra: 'With no argument: your team, from today for 30 days. Add a name for one person, anywhere in the company:  brello out Sara. Windows: --today, --tomorrow, --week, --next-week, --month, --next-month, or --from YYYY-MM-DD --to YYYY-MM-DD (weeks run Saturday to Friday). --department "<name>" picks a department, --company covers everyone. BACK is the first working day after the time off: Friday, that person\u2019s own Saturday and public holidays are skipped. People in for part of the day or working remotely are listed under the table.  e.g.  brello out --next-week --company' },
  back:        { sum: 'When one person is back at work.', extra: 'Argument: a name, full or partial. The same answer as brello out <name>.  e.g.  brello back Sara' },
  leaves:      { sum: 'The old name for brello out.', extra: 'Works the same way.  e.g.  brello out --week' },
  available:   { sum: 'Who is in on a day: available, away, on a shoot.', extra: 'With no argument: your team, today. Add a date (brello available 2026-12-14) or a window: --tomorrow, --week, --next-week, or --from YYYY-MM-DD --to YYYY-MM-DD (up to 31 days). --department "<name>" picks a department, --company covers everyone. AVAILABLE means expected at work and not on a shoot that day.  e.g.  brello available --tomorrow --department "Photography"' },
  holidays:    { sum: 'Public holidays on the company calendar.', extra: 'With no flags: the next 12 months. --from YYYY-MM-DD --to YYYY-MM-DD sets a range. Dates marked tentative follow the moon sighting and can move by a day.' },
  insights:    { sum: 'How the work is going, per person, client or department.', extra: 'With no argument: one row per person on your team, over the last 30 days. Add client or department for a row per client or per department:  brello insights client. --days N looks back 1 to 90 days, --board covers the whole board, --limit N shows more rows. Everything is credited to whoever holds the card now. Needs admin access on your key.' + DEPT_HELP },
  history:     { sum: 'One person\u2019s cards, with every comment and move in a date range.', extra: 'Argument: a name (full or partial), then --from YYYY-MM-DD --to YYYY-MM-DD, both required, up to 100 days. Covers the cards the person holds now, live, done and archived, newest activity first. Each card shows its client, status, the day it was finished in the range, and its comments and moves, oldest first. 25 cards a page: --limit up to 100, and --offset N for the next page. A card with more than 300 rows in the range says so; brello card-activity <card> reads the rest. --json prints the raw response. Use it for a person\u2019s review instead of reading each card on its own. Needs admin access on your key. Ask an admin if you need it.  e.g.  brello history Sara --from 2026-11-01 --to 2026-11-30' },
  overdue:     { sum: 'Cards that are past their due date and not yet done.', extra: 'No argument. Sorted oldest-first; the LATE column shows how many days each one has slipped.' + DEPT_HELP },
  workload:    { sum: 'How loaded each person is — open, overdue and done counts.', extra: 'No argument. Sorted by who has the most open cards; NEXT DUE is their soonest upcoming deadline.' + DEPT_HELP },
  active:      { sum: 'Who is tracking time right this second (live Hubstaff timers).', extra: 'No argument. FOR is how long the timer has been running; SINCE is when it started.' },
  comments:    { sum: 'The latest comments left on your team’s cards.', extra: 'No argument. Newest first. Mentions of hidden people are redacted to [hidden]. --limit takes up to 200.' + DEPT_HELP },
  reactions:   { sum: 'Recent emoji reactions on your team’s cards.', extra: 'No argument. Newest first; only reactions left by your own team are shown.' },
  activity:    { sum: 'A feed of everything that happened on your team’s cards.', extra: 'No argument. Moves between stages, comments, reassignments, splits and edits — newest first. --limit takes up to 300.' + DEPT_HELP },
  'card-activity': { sum: 'One card’s comments and activity trail in one feed.', extra: 'Argument: a card id (the first 8 characters are enough). Newest first, comments and the trail together. --include comments or --include activity keeps one kind; --limit takes up to 400 (default 80), and --offset N reads the next page (the response says which offset is next). On an admin key this also opens an archived card. Mentions of hidden people are redacted to [hidden].  e.g.  brello card-activity 1c11685c --include comments   ·   brello card-activity 1c11685c --offset 80' },
  search:      { sum: 'Find cards by title or client name.', extra: 'Argument: the text to look for (quote it if it has spaces).' + DEPT_HELP + '  e.g.  brello search "reel"' },
  user:        { sum: 'A full dossier for one person, every card they own.', extra: 'Argument: a name (full or partial). Shows live AND archived cards, their totals, and what they are tracking now. 500 cards a page: --limit up to 1000, and --offset N for the next page (the response says which offset is next).  e.g.  brello user Samer   ·   brello user Samer --offset 500' },
  card:        { sum: 'Everything about a single card, with its brief and attachments.', extra: 'Argument: a card id (the first 8 characters are enough). Shows workflow, tracked effort, Studio submissions, review context, Slack thread, deliverable sizes and approved EN/AR copy, then the whole description, the shot brief (idea, fields, scenes and shot lines, references, notes from the shoot) and the attachments with type, size, who added them and when. --full shows everything even on a very long card. --download <folder> saves every file on the card into that folder (made if missing); --file "<name>" saves just one. A file already in the folder is kept unless you add --overwrite, and two files with the same name are saved side by side. Links (Slack, Drive, Studio) are listed, not downloaded.  e.g.  brello card 1c11685c --download ./1c11685c Self-service keys omit share/open URLs, invoices and delivery recipients. On an admin key this also opens an archived card, marked archived with the day it was archived. e.g. brello card 1c11685c' },
  stages:      { sum: 'The board’s workflow stages and how full each one is.', extra: 'No argument. CARDS = your team’s open cards in that stage; OVERDUE = how many of those are late.' + DEPT_HELP },
  departments: { sum: 'The roster’s departments and their headcount.', extra: 'No argument. ACTIVE NOW = how many people in each department are tracking time.' },
  shoots:      { sum: 'The shoot schedule, recent and upcoming (company-wide).', extra: 'With no flags: the last 7 days onward. --from YYYY-MM-DD --to YYYY-MM-DD (both together) sets a range. Filters: --client "<name>" (partial), --type "<shoot type>", --status <Confirmed|Pending|Canceled...>. --include-removed adds removed shoots with when and why. --json returns every field: id, code, client_id, account, contract_month, extended, session (2 of 4), scope, outputs (what the session is for, with quantities), models and models_arranged, prep (props, casting, wardrobe, setup, permit), drone_pilot, production_assistant, end_time, reel times, completed, feedback_session, jida_project_id, created_at, updated_at, removed_at, removed_reason. Money and HR fields are never returned. Each shoot also carries a readiness line (what is still missing).  e.g.  brello shoots --from 2026-10-01 --to 2026-10-31 --client Foodhall' },
  meetings:    { sum: 'Meetings with owner, attendees and minutes status.', extra: 'With no flags: 7 days back to 60 days ahead. --from YYYY-MM-DD --to YYYY-MM-DD (or --since and --until), --client "<name>", --owner "<name>", --limit up to 500. Shows meetings your team organises or attends; --board shows the whole board. MINUTES is none, draft or submitted; brello meeting <id> reads the minutes themselves. The notes link opens the calendar event, where Gemini notes attach; the Roster does not store Gemini notes.  e.g.  brello meetings --from 2026-10-01 --to 2026-10-31 --owner Melani' },
  meeting:     { sum: 'One meeting with the minutes as they were written.', extra: 'Argument: a meeting id (the first 8 characters are enough; brello meetings lists them). Shows the agenda, the minutes in full, and the action items with their owner, due date and the card each one became. People you cannot see are taken out of the notes the same way they are on brello comments.  e.g.  brello meeting 844acd8c' },
  clients:     { sum: 'The client directory: logo, Instagram handle and open cards.', extra: 'Optional argument: part of a client name. Active clients only unless you add --all. OPEN CARDS counts cards in your team (--board for the whole board). --json adds the logo URL, industry, account people and ids.  e.g.  brello clients food --json' },
  cards:       { sum: 'Every card in a stage, or matching your filters.', extra: 'Optional argument: a stage name. --board for the whole board, --unassigned for cards with no assignee, --client "<name>" to narrow by client, --history to add each card’s stage history (stage, entered and exited), --created-after / --created-before YYYY-MM-DD for cards made in a date range (Kuwait days), --completed-after / --completed-before YYYY-MM-DD for cards finished in a date range (the Kuwait day the card was last marked done; each row then carries COMPLETED). Cards imported from Trello before June 2026 have no finish date. --archived adds archived cards and needs --completed-after; it works on admin keys only. Ask an admin if you need it. Returns 200 cards a page by default: --limit up to 1000, and --offset N for the next page (the response says which offset is next).  e.g.  brello cards "Ready for Sprint" --board --history   ·   brello cards --board --completed-after 2026-11-01 --completed-before 2026-11-30 --archived' },
  'stage-stats': { sum: 'How each stage is used over the board’s history.', extra: 'No argument needed. --department "<name>" and --client "<name>" narrow it to matching cards; a family such as Design covers its departments.  e.g.  brello stage-stats --department "Video Edit"' },
  readiness:   { sum: 'Upcoming shoots and what is still missing before the day.', extra: 'Optional: --days N (default 7, up to 31). Lists every shoot in the next N days with what is not settled yet: plan, budget, models, props and call time. A 9:00 AM start counts as missing until someone confirms it. Add --json for the full detail, including each item\'s status and the plan and approval links.  e.g.  brello readiness --days 5' },
  studio:      { sum: 'Bricks Studio with the same key: submissions, comments, versions, plans and clients.', extra: [
    'brello studio [filter] on its own is the Roster review feed: status, version, comments and client views for your team. e.g. brello studio reel',
    'Bricks Studio commands:',
    '  brello studio submissions ["<filter>"] [--client "<name>"] [--status <s>] [--type <t>] [--mine] [--limit n] [--offset n]',
    '  brello studio submission <id>                       versions, files, preview and download links',
    '  brello studio comments <id> [--csv] [--version n]   --csv prints a spreadsheet, e.g. > comments.csv',
    '  brello studio comment <id> "<text>" [--at 0:42] [--version n] [--file <fileId>]',
    '  brello studio upload <id> <file...> [--label "<option label>"] [--option-of <versionId>]',
    '  brello studio status <id> <approve|changes|clear> [--note "<text>"] [--version-id <id>]',
    '  brello studio plans ["<filter>"] [--client "<name>"] [--status DRAFT|READY] [--mine] [--limit n]',
    '  brello studio plan <id> [--include activity,history|all|none] [--limit n]   the edit trail and version history are left out by default',
    '  brello studio plan <id> --set field=value ...        fields: name, status, shootDate, shootLocation, shootDuration, clientBrief',
    '  brello studio clients ["<filter>"] [--all]',
    '  brello studio items <client id or name> ["<filter>"] [--plans]',
    '  brello studio whoami                                 your Studio account and the Studio permissions on your key',
    'Ids can be the first 8 characters. Reads work on every key. Comment, upload, status and plan changes need the matching Studio permission on your key, granted by an admin when approving your brello auth request. Comments are team comments and the client never sees them; uploads start hidden from the client; status is the internal review only. Sending to a client, share links, client approval and delete stay in Studio.',
  ].join('\n  ') },
  scope:       { sum: 'One client in one month: what the contract sold vs what was shot, delivered and approved.', extra: 'Argument: a client name (full or partial), then --month YYYY-MM (default: this month). One block per contract live in that month. CONTRACTED comes from the Salesforce quote, SHOT from completed shoot days, DELIVERED from cards sent to the client or completed, APPROVED from client approvals in Bricks Studio. ? means the number is unknown, and the notes under the table say why. Add --json for the raw response.  e.g.  brello scope "Sedra" --month 2026-10' },
  client:      { sum: 'All of your team’s cards for one client.', extra: 'Argument: a client name (full or partial).' + DEPT_HELP + '  e.g.  brello client Foodhall' },
  due:         { sum: 'Cards coming due soon — or set one card’s due date.', extra: 'With a number (or nothing): your team’s cards due in the next N days (default 7).  With a card id/name + a date: sets that card’s due date; pass "clear" to remove it. Moving a missed due date later needs  --reason "<why>"  (REASON_REQUIRED).  e.g.  brello due 3   ·   brello due 1c11685c 2026-07-20 --reason "client moved the shoot"' },
  done:        { sum: 'Cards your team finished recently — or mark one done.', extra: 'With a number (or nothing): cards completed in the last N days (default 14).  With a card id/name: marks that card done; add --undo to reopen it.  e.g.  brello done 14   ·   brello done 1c11685c' },
  create:      { sum: 'Create a new card on the board.', extra: 'Argument: the card title in quotes. Everything else is an optional value flag: --list "<stage>" (default: the board’s first list), --assignee <name|id>, --due YYYY-MM-DD, --client "<tag>", --dept <department>, --priority <top|high|medium|low>, --desc "<brief>".  e.g.  brello create "Spirit Felice Bahrain artwork" --assignee Abrar --due 2026-07-22 --dept Design' },
  comment:     { sum: 'Add a comment to a card.', extra: 'Arguments: a card (id or exact name) then the comment text.  e.g.  brello comment 1c11685c "final cut is up"' },
  move:        { sum: 'Move a card to another list.', extra: 'Arguments: a card (id or exact name) then the list name. Leaving Backlog needs a due date first (DUE_REQUIRED). Optional  --reason "<why>"  is recorded on the card.  e.g.  brello move 1c11685c In Progress' },
  priority:    { sum: 'Set or clear a card’s priority.', extra: 'Arguments: a card (id or exact name) then top / high / medium / low — or "none" to clear it.  e.g.  brello priority 1c11685c high' },
  assign:      { sum: 'Assign a card to someone — or unassign it.', extra: 'Arguments: a card (id or exact name) then a name (or Uxxxx slack id) — or "none" to unassign. Optional  --reason "<why>"  is recorded on the card.  e.g.  brello assign 1c11685c Samer' },
  rename:      { sum: 'Rename a card.', extra: 'Arguments: a card (id or exact name) then the new title.  e.g.  brello rename 1c11685c New title' },
  describe:    { sum: 'Set a card’s description.', extra: 'Arguments: a card (id or exact name) then the description text.  e.g.  brello describe 1c11685c "the full brief"' },
  archive:     { sum: 'Archive a card — or restore it.', extra: 'Unavailable to self-service keys. Requires an administrator-issued key with archive access. Argument: a card (id or exact name). Add --restore to bring it back.  e.g.  brello archive 1c11685c' },
  blocked:     { sum: 'Cards that are stuck waiting on something else.', extra: 'No argument. Shows what each card is blocked by.' + DEPT_HELP },
  recent:      { sum: 'The newest cards and changes across your team.', extra: 'No argument. A quick "what’s new" since you last looked.' + DEPT_HELP },
  now:         { sum: 'A live snapshot of who is working on what right now.', extra: 'No argument. Like active, focused on the current moment.' + DEPT_HELP },
  'ps-issues': { sum: 'Open Product Support issues (admin only).', extra: 'No argument. Requires an admin-scope token.' },
  audit:       { sum: 'The access log — who queried what, and when (admin only).', extra: 'No argument. Requires an admin-scope token.' },
}
// One-line legend of the columns each command returns (shown under wide tables
// and inside  brello help <command>  ). Keep these short.
const LEGENDS = {
  overdue:     'LATE = days past due',
  workload:    'OPEN = not done · OVERDUE = late · NEXT DUE = soonest deadline · TRACKING = live timer',
  active:      'FOR = timer running time · SINCE = when it started',
  comments:    'BY = author · AT = when it was posted',
  reactions:   'BY = who reacted · AT = when',
  activity:    'DID = what happened · WHO = who did it · WHEN = timestamp',
  'card-activity': 'TYPE = comment or activity · BY = who · WHAT = the comment or the change · AT = when',
  search:      'STAGE = board list · DUE = due date · DONE = ✓ complete',
  user:        'STATUS = live / done / archived · STARTED→ENDED→DONE = work timeline',
  stages:      'CARDS = open cards here · OVERDUE = how many are late',
  departments: 'PEOPLE = headcount · ACTIVE NOW = tracking time',
  insights:    'OVERDUE = late today · OLDEST = days the oldest one is late · DONE and LATE = finished in the window, and how many after the due date · SLIPS = a missed due date pushed later · BACK = sent back a stage · Studio: WITH CLIENT = sent and pending · UNOPENED = client has not opened it · WAITING = days since the oldest was sent · NOT SENT = pending, not sent yet · CHANGES = client or internal review asked for changes',
  out:         'TO = last day away · DAYS = working days off · BACK = first working day back · IN = how soon',
  back:        'TO = last day away · DAYS = working days off · BACK = first working day back · IN = how soon',
  leaves:      'TO = last day away · DAYS = working days off · BACK = first working day back · IN = how soon',
  holidays:    'IN = how soon · WORKDAY = no when it lands on the weekend',
  shoots:      'TIME = start time · CREW = who’s on it · ACCOUNT = account owner · MONTH = contract month · MODELS = models needed (✓ = arranged) · READINESS = what is still missing',
  meetings:    'START = Kuwait time · OWNER = organiser · MINUTES = none / draft / submitted',
  meeting:     'DUE = when the action item is due · OWNER = who holds it · CARD = the Brello card it became',
  clients:     'HANDLE = Instagram handle · OPEN CARDS = in your card scope · LOGO = has a logo',
  cards:       'STAGE = board list · HISTORY = stages it passed through, oldest first · COMPLETED = the day it was last marked done · ARCHIVED = an archived card',
  history:     'AT = when (Kuwait time) · TYPE = comment or activity · BY = who · WHAT = the comment or the change',
  readiness:   'IN = days until the shoot · MISSING = plan, budget, models, props or call time not settled yet',
  studio:      'VERSION = latest Studio version · COMMENTS = review comments · CLIENT VIEWED = qualifying client share open',
  client:      'STAGE = board list · ASSIGNEE = owner · DUE = due date',
  scope:       'CONTRACTED = sold on the quote · SHOT = completed shoot days · DELIVERED = sent or completed · APPROVED = client approved in Studio · ? = unknown',
  due:         'DUE = due date · IN = days until due',
  done:        'DONE = when it was completed',
  blocked:     'BLOCKED BY = what it’s waiting on',
  recent:      'WHEN = when it changed · WHAT = the change',
  'ps-issues': 'STATUS = support stage · TYPE = report type · REPORTED = when',
  audit:       'WHO = token label · SCOPE = departments · WHEN = timestamp',
}
// Context-aware empty-state lines (the generic fallback is kept for anything not listed).
const EMPTY_HINTS = {
  overdue:  'no overdue cards — your team is all caught up',
  active:   'no one is tracking time right now',
  now:      'no one is tracking time right now',
  comments: 'no comments yet on your team’s cards',
  reactions:'no reactions yet',
  activity: 'no recent activity',
  'card-activity': 'nothing on that card yet — no comments and no activity',
  blocked:  'nothing is blocked right now',
  due:      'nothing due in that window',
  done:     'nothing completed in that window',
  search:   'nothing matched — try a shorter or different word',
  client:   'no cards for that client in your scope',
  studio:   'nothing in the Studio review feed',
  shoots:   'no shoots scheduled in that range',
  out:      'nobody is away in that window',
  back:     'no time off ahead',
  leaves:   'nobody is away in that window',
  holidays: 'no public holidays in that range',
  insights: 'no cards in that scope',
  history:  'no comments or moves on this person\u2019s cards in that range',
  meetings: 'no meetings in that range',
  meeting:  'no action items were written for this meeting',
  clients:  'no clients matched that name',
  readiness:'no shoots in that window',
}
const aliasName = (name) => name === 'ps_issues' ? 'ps-issues' : name
function emptyLine(ctx) {
  const hint = ctx && EMPTY_HINTS[aliasName(ctx)]
  return c.dim('  · ' + (hint || 'nothing here right now'))
}
function legendFor(ctx) { return ctx ? LEGENDS[aliasName(ctx)] : null }
// Focused panel for a single command — what it does, its argument, the columns.
function helpFor(name) {
  const key = aliasName(name)
  const def = COMMANDS[key] || COMMANDS[name] || WRITES[key]
  const d = DETAIL[key]
  if (!def && !d) { console.error(`I don't have a help page for "${name}".`); help(); return }
  const usage = 'brello ' + (key === 'keys' ? 'help keys' : key) + (def?.arg ? ' ' + def.arg : '')
  if (JSON_OUT) { emit({ ok: true, command: key, usage, admin: !!def?.admin, summary: d?.sum || null, detail: d?.extra || null, columns: LEGENDS[key] || null }); return }
  console.log(`\n${c.cyan('❯')} ${c.bold(usage)}${def?.admin ? '  ' + c.amber('· admin only') : ''}`)
  if (d?.sum) console.log('  ' + d.sum)
  if (d?.extra) console.log('\n  ' + c.dim(d.extra))
  const leg = LEGENDS[key]
  if (leg) console.log('\n  ' + c.dim('columns:  ') + c.dim(leg))
  console.log(c.dim(`\n  ↳ brello help  ·  to see every command\n`))
}


// Short forms for the command list; brello help <command> has the full flags.
const HELP_ARG = { out: '[name] [flags]', available: '[YYYY-MM-DD] [flags]', holidays: '', insights: '[client|department] [flags]', history: '<name> --from --to [flags]', 'card-activity': '<card> [flags]', user: '<name> [flags]' }
const HELP_DESC = { back: 'When one person is back at work' }
function help() {
  const tty = process.stdout.isTTY
  const B = tty ? '\x1b[1m' : '', D = tty ? '\x1b[2m' : '', C = tty ? '\x1b[36m' : '', R = tty ? '\x1b[0m' : ''
  const SECTIONS = [
    { title: 'Get started', rows: [
      ['docs', '', 'Developer hub, setup and command reference'],
      ['help keys', '', 'Key permissions, limits, renewal and recovery'],
      ['auth', '', 'Sign in with your Bricks Google account'],
      ['login', '< key', 'Sign in from a pipe with a key from an admin'],
      ['whoami', '', 'Check whether a key is set'],
      ['logout', '', 'Remove your saved key'],
      ['changelog', '', "What's new — every release"],
    ] },
    { title: 'Your team',        cmds: ['stats', 'team', 'now', 'workload', 'overdue', 'active', 'departments'] },
    { title: 'Who is in · admin keys (holidays: every key)', cmds: ['out', 'back', 'available', 'holidays'] },
    { title: 'Insights · admin keys', cmds: ['insights', 'history'] },
    { title: 'Cards & people',   cmds: ['search', 'user', 'client', 'clients', 'scope', 'card', 'due', 'done', 'blocked', 'recent', 'activity', 'card-activity', 'comments', 'reactions'] },
    { title: 'Board & production', cmds: ['stages', 'cards', 'stage-stats', 'shoots', 'meetings', 'meeting', 'readiness', 'studio'] },
    { title: 'Act on cards', rows: [
      ['create', '"<title>" [flags]', 'Create a new card (--assignee --due --client --dept --priority --list)'],
      ['comment', '<card> <text>', 'Add a comment to a card'],
      ['move', '<card> <list>', 'Move a card to another list (--reason)'],
      ['due', '<card> <date>', 'Set or clear a card’s due date (--reason)'],
      ['done', '<card>', 'Mark a card done (--undo reopens)'],
      ['priority', '<card> <level>', 'Set or clear a card’s priority'],
      ['assign', '<card> <who>', 'Assign a card, none unassigns (--reason)'],
      ['rename', '<card> <name>', 'Rename a card'],
      ['describe', '<card> <text>', 'Set a card’s description'],
      ['archive', '<card>', 'Archive a card (--restore brings it back)'],
    ] },
    { title: 'Studio', rows: [
      ['studio submissions', '["<filter>"] [flags]', 'Studio submissions (--client --status --type --mine --limit --offset)'],
      ['studio submission', '<id>', 'Versions and files with preview and download links'],
      ['studio comments', '<id> [--csv]', 'Review comments, or a CSV for a spreadsheet (--version)'],
      ['studio comment', '<id> "<text>"', 'Add a team comment (--at 0:42 --version --file)'],
      ['studio upload', '<id> <file...>', 'Upload a new version (--label --option-of)'],
      ['studio status', '<id> <approve|changes|clear>', 'Set the internal review status (--note --version-id)'],
      ['studio plans', '["<filter>"] [flags]', 'Creative Plans (--client --status --mine --limit)'],
      ['studio plan', '<id> [--include all]', 'Read a plan (--include activity,history --limit n), or --set to change it'],
      ['studio clients', '["<filter>"] [--all]', 'Studio clients with submission, plan and item counts'],
      ['studio items', '<client> ["<filter>"]', "A client's items catalog (--plans adds items from plans)"],
      ['studio whoami', '', 'Your Studio account and the Studio permissions on your key'],
    ] },
    { title: 'Admin',            cmds: ['ps-issues', 'audit'] },
  ]
  const groups = SECTIONS.map(s => ({
    title: s.title,
    items: s.rows || s.cmds.map(k => [k, HELP_ARG[k] ?? COMMANDS[k]?.arg ?? '', HELP_DESC[k] || QUERIES[COMMANDS[k]?.q]?.desc || '']),
  }))
  if (JSON_OUT) {
    emit({ ok: true, version: VERSION, docs: DOCS_URL, groups: groups.map(g => ({ title: g.title, commands: g.items.map(([command, arg, desc]) => ({ command, arg: arg || null, desc })) })) })
    return
  }
  const w = Math.max(...groups.flatMap(g => g.items.map(([n, a]) => (n + (a ? ' ' + a : '')).length)))
  console.log(`\n${B}brello${R} ${D}— your team's work, from the terminal${R}\n`)
  for (const g of groups) {
    console.log(`${B}${g.title}${R}`)
    for (const [n, a, desc] of g.items) {
      console.log(`  ${C}${(n + (a ? ' ' + a : '')).padEnd(w)}${R}  ${D}${desc}${R}`)
    }
    console.log('')
  }
  console.log(`${D}  docs: ${DOCS_URL}${R}`)
  console.log(`${D}  keys: your team or the whole board, approved actions, 60/min + 5,000/day. Run brello help keys.${R}`)
  console.log(`${D}  examples:  brello back Sara   ·   brello out --next-week   ·   brello user Samer   ·   brello card 1c11685c${R}`)
  console.log(`${D}  scripts:   add --json to any command for raw JSON (no banner, no colour)${R}`)
  console.log(`${D}  new here?  run  ${R}${C}brello auth${R}${D}  first, then  ${R}${C}brello stats${R}\n`)
}

if (!cmd || cmd === '--help' || cmd === '-h' || (cmd === 'help' && !rest.length)) { help(); process.exit(0) }
if (cmd === 'help') { helpFor((rest[0] || '').trim()); process.exit(0) }
// also support  brello <command> --help / -h  → the focused panel for that command
if (rest.includes('--help') || rest.includes('-h')) { helpFor(cmd); process.exit(0) }

if (cmd === 'login') {
  if (rest.some(a => !a.startsWith('--'))) {
    console.error(c.red('✖') + ' brello login no longer takes the key as an argument, so it stays out of your shell history.')
    console.error('  run  ' + c.cyan('brello auth') + '  (sign in with Google)  or  ' + c.cyan('pbpaste | brello login'))
    process.exit(1)
  }
  if (process.stdin.isTTY) { const { runAuth } = await import('./lib/auth.mjs'); await runAuth(); process.exit(0) }
  const { runLoginFromStdin } = await import('./lib/auth.mjs')
  await runLoginFromStdin()
  process.exit(0)
}

// studio <command> is Bricks Studio; plain  brello studio [filter]  stays the
// Roster review feed below.
if (cmd === 'studio' && STUDIO_SUBS.has(rest[0])) {
  const t = getToken()
  if (t && isLegacyKey(t)) printLegacyHint(t)
  await runStudio(rest)
  process.exit(0)
}

// global flags: --board widens card queries to the whole board; --unassigned filters
// to no-assignee; --undo / --restore feed the write commands.
let reason = null
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === '--reason') { reason = rest[i + 1] ?? ''; rest.splice(i, 2); break }
  if (rest[i].startsWith('--reason=')) { reason = rest[i].slice('--reason='.length); rest.splice(i, 1); break }
}
// --days takes a value (brello readiness --days 5); pull it out before the
// generic flag split so the number is not read as an argument.
let daysFlag = null
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === '--days') { daysFlag = rest[i + 1] ?? ''; rest.splice(i, 2); break }
  if (rest[i].startsWith('--days=')) { daysFlag = rest[i].slice('--days='.length); rest.splice(i, 1); break }
}
// Value flags for the filtered reads (--from 2026-10-01 or --from=2026-10-01).
// Taken out of `rest` first so their values never read as positional args.
const VALUE_FLAGS = {
  shoots: ['from', 'to', 'client', 'type', 'status'],
  meetings: ['from', 'to', 'since', 'until', 'client', 'owner', 'limit'],
  'stage-stats': ['department', 'dept', 'client'],
  cards: ['client', 'offset', 'limit', 'created-after', 'created-before', 'completed-after', 'completed-before'],
  'card-activity': ['include', 'limit', 'offset'],
  card: ['download', 'file'],
  user: ['limit', 'offset'],
  history: ['from', 'to', 'limit', 'offset'],
  out: ['from', 'to', 'department', 'dept'],
  back: ['from', 'to'],
  leaves: ['from', 'to', 'department', 'dept'],
  available: ['from', 'to', 'department', 'dept'],
  holidays: ['from', 'to'],
  insights: ['by', 'limit', 'department', 'dept'],
}
// Reads the gateway narrows by department — one department ("Video Edit") or a
// whole family ("Video Post Production"). stage-stats has its own pair above.
const DEPT_READS = new Set(['stats', 'overdue', 'workload', 'comments', 'activity', 'card-activity',
  'search', 'cards', 'stages', 'due', 'done', 'blocked', 'recent', 'now', 'client', 'clients', 'studio'])
// Server page caps for --limit. cards keeps its own --limit/--offset pair below.
const LIMIT_CAPS = { comments: 200, activity: 300, 'card-activity': 400, meetings: 500 }
for (const name of DEPT_READS) {
  const list = (VALUE_FLAGS[name] ||= [])
  for (const f of ['department', 'dept']) if (!list.includes(f)) list.push(f)
}
for (const name of Object.keys(LIMIT_CAPS)) {
  const list = (VALUE_FLAGS[name] ||= [])
  if (!list.includes('limit')) list.push('limit')
}
const opts = {}
for (const name of VALUE_FLAGS[cmd] || []) {
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]
    if (a === '--' + name) {
      const v = rest[i + 1]
      const has = v !== undefined && !v.startsWith('--')
      opts[name] = has ? v : ''
      rest.splice(i, has ? 2 : 1)
      break
    }
    if (a.startsWith('--' + name + '=')) { opts[name] = a.slice(name.length + 3); rest.splice(i, 1); break }
  }
}
const flags = new Set(rest.filter(a => a.startsWith('--')))
const args = rest.filter(a => !a.startsWith('--'))

if (COMMANDS[cmd] || WRITES[cmd] || cmd === 'create' || cmd === 'new') {
  const t = getToken()
  if (t && isLegacyKey(t)) printLegacyHint(t)
}

// create mints a NEW card (title + value flags), so it parses `rest` itself
// rather than going through the card-ref write path.
if (cmd === 'create' || cmd === 'new') { await runCreate(rest); process.exit(0) }

// scope parses its own --month value and --json, so it skips the generic path.
if (cmd === 'scope') { await runScope(rest); process.exit(0) }

// write commands act on one card (comment/move/due/done/priority/assign/rename/
// describe/archive). due & done double as read commands: a non-numeric first arg
// ("brello due 1c11685c 2026-07-20") acts on that card; a number or nothing reads.
if (wantsWrite(cmd, args)) { await runWrite(cmd, args, flags, reason); process.exit(0) }
if (reason !== null) { console.error('--reason works with move, due and assign.'); process.exit(1) }

const def = COMMANDS[cmd]
if (!def) { console.error(`I don't know "${cmd}".`); help(); process.exit(1) }

const params = {}
if (flags.has('--board')) params.scope = 'board'
// --offset / --limit as whole numbers, refused here before anything is sent.
function wholeFlag(k, { min = 0, max = Infinity, eg }) {
  if (opts[k] === undefined) return
  const n = String(opts[k]).trim() === '' ? NaN : Number(opts[k])
  if (!Number.isInteger(n) || n < min || n > max) {
    console.error(`--${k} takes a whole number${max < Infinity ? ` from ${min} to ${max}` : ''}, e.g.   ${eg}`)
    process.exit(1)
  }
  params[k] = n
}
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '').trim())
// --department "<name>" (or --dept): a department or a whole family. The gateway
// resolves the name and answers with the list of names it knows if it cannot.
if (DEPT_READS.has(cmd)) {
  const d = opts.department ?? opts.dept
  if (d !== undefined) {
    if (!String(d).trim()) { console.error(`--department takes a department or a family, e.g.   brello ${cmd} --department "Video Post Production"`); process.exit(1) }
    params.department = String(d).trim()
  }
}
if (LIMIT_CAPS[cmd] !== undefined && opts.limit !== undefined) {
  const n = Number(opts.limit)
  if (!Number.isInteger(n) || n < 1 || n > LIMIT_CAPS[cmd]) { console.error(`--limit takes a whole number from 1 to ${LIMIT_CAPS[cmd]}, e.g.   brello ${cmd} --limit ${LIMIT_CAPS[cmd]}`); process.exit(1) }
  params.limit = n
}
if (def.q === 'card_activity') {
  params.id = (args[0] || '').trim()
  if (!params.id) { console.error('Add a card id (first 8 chars are fine), e.g.   brello card-activity 1c11685c'); process.exit(1) }
  if (opts.include !== undefined) {
    const v = String(opts.include).trim().toLowerCase()
    if (!/^(comments?|activity)$/.test(v)) { console.error('--include takes comments or activity. Leave it off for both, e.g.   brello card-activity 1c11685c --include comments'); process.exit(1) }
    params.include = v
  }
  wholeFlag('offset', { eg: `brello card-activity ${params.id} --offset 80` })
}
if (def.q === 'cards') {
  if (args.length) params.stage = args.join(' ').trim()
  if (flags.has('--unassigned')) params.assignee = 'none'
  if (flags.has('--history')) params.history = true
  if (opts.client) params.client = opts.client
  for (const [flag, key] of [['created-after', 'created_after'], ['created-before', 'created_before'], ['completed-after', 'completed_after'], ['completed-before', 'completed_before']]) {
    if (opts[flag] === undefined) continue
    if (!/^\d{4}-\d{2}-\d{2}$/.test(opts[flag].trim())) { console.error(`--${flag} takes a date, e.g.   brello cards --board --${flag} 2026-10-01`); process.exit(1) }
    params[key] = opts[flag].trim()
  }
  if (flags.has('--archived')) {
    if (!params.completed_after) { console.error('--archived needs --completed-after, e.g.   brello cards --board --completed-after 2026-11-01 --archived'); process.exit(1) }
    params.archived = true
  }
  for (const k of ['offset', 'limit']) {
    if (opts[k] === undefined) continue
    const n = Number(opts[k])
    if (!Number.isInteger(n) || n < (k === 'limit' ? 1 : 0)) { console.error(`--${k} takes a whole number, e.g.   brello cards --board --limit 1000 --offset 1000`); process.exit(1) }
    params[k] = n
  }
}
// out / back / available / holidays: a name or a day, one named window, or a range.
if (def.q === 'time_off' || def.q === 'availability' || def.q === 'holidays') {
  const PERIOD_FLAGS = { '--today': 'today', '--tomorrow': 'tomorrow', '--week': 'this_week', '--this-week': 'this_week', '--next-week': 'next_week', '--month': 'this_month', '--this-month': 'this_month', '--next-month': 'next_month' }
  const picked = Object.keys(PERIOD_FLAGS).filter(f => flags.has(f))
  if (picked.length > 1) { console.error(`Pick one window, e.g.   brello ${cmd} --next-week`); process.exit(1) }
  if (picked.length) params.period = PERIOD_FLAGS[picked[0]]
  for (const k of ['from', 'to']) if (opts[k]) params[k] = opts[k].trim()
  if ((params.from && !params.to) || (params.to && !params.from)) { console.error(`Give both dates, e.g.   brello ${cmd} --from 2026-12-01 --to 2026-12-31`); process.exit(1) }
  if (params.period && params.from) { console.error(`Use a named window or --from and --to, not both, e.g.   brello ${cmd} --next-week`); process.exit(1) }
  const d = opts.department ?? opts.dept
  if (d !== undefined && def.q !== 'holidays') {
    if (!String(d).trim()) { console.error(`--department takes a department or a family, e.g.   brello ${cmd} --department "Video Edit"`); process.exit(1) }
    params.department = String(d).trim()
  }
  if (flags.has('--company') && def.q !== 'holidays') params.scope = 'company'
  const word = args.join(' ').trim()
  if (def.q === 'time_off') {
    if (word) params.person = word
    else if (cmd === 'back') { console.error('Add a name, e.g.   brello back Sara'); process.exit(1) }
  }
  if (def.q === 'availability' && word) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(word)) { console.error('Add the day as YYYY-MM-DD, e.g.   brello available 2026-12-14   ·   or  brello available --tomorrow'); process.exit(1) }
    if (params.period || params.from) { console.error('Give one day or one window, not both, e.g.   brello available 2026-12-14'); process.exit(1) }
    params.date = word
  }
}
if (def.q === 'meeting') {
  params.id = (args[0] || '').trim()
  if (!params.id) { console.error('Add a meeting id (first 8 chars are fine), e.g.   brello meeting 844acd8c   ·   brello meetings lists them'); process.exit(1) }
}
if (def.q === 'shoots' || def.q === 'meetings') {
  // --since / --until read better out loud; the gateway takes either pair.
  for (const [plain, dated] of [['since', 'from'], ['until', 'to']]) if (opts[plain] && !opts[dated]) opts[dated] = opts[plain]
  for (const k of ['from', 'to', 'client', 'type', 'status', 'owner']) if (opts[k]) params[k] = opts[k].trim()
  if ((params.from && !params.to) || (params.to && !params.from)) {
    console.error(`Give both dates, e.g.   brello ${cmd} --from 2026-10-01 --to 2026-10-31`)
    process.exit(1)
  }
  if (def.q === 'shoots' && flags.has('--include-removed')) params.include_removed = true
}
if (def.q === 'clients') {
  const n = args.join(' ').trim()
  if (n) params.q = n
  if (flags.has('--all')) params.active = false
}
if (def.q === 'stage_stats') {
  const d = opts.department || opts.dept
  if (d) params.department = d.trim()
  if (opts.client) params.client = opts.client.trim()
}
if (def.q === 'search') {
  params.q = args.join(' ').trim()
  if (!params.q) { console.error('Add what to search for, e.g.   brello search "reel"'); process.exit(1) }
}
if (def.q === 'card') {
  params.id = (args[0] || '').trim()
  if (!params.id) { console.error('Add a card id (first 8 chars are fine), e.g.   brello card 1c11685c'); process.exit(1) }
  if (opts.download !== undefined && !String(opts.download).trim()) { console.error(`Add a folder after --download, e.g.   brello card ${params.id} --download ./${params.id}`); process.exit(1) }
  if (opts.file !== undefined && opts.download === undefined) { console.error(`--file works with --download, e.g.   brello card ${params.id} --download ./${params.id} --file "1.mp4"`); process.exit(1) }
  if (flags.has('--overwrite') && opts.download === undefined) { console.error(`--overwrite works with --download, e.g.   brello card ${params.id} --download ./${params.id} --overwrite`); process.exit(1) }
  // Every attachment and the whole description, not the first page of them.
  if (flags.has('--full') || opts.download !== undefined) params.full = true
}
if (def.q === 'user') {
  params.who = args.join(' ').trim()
  if (!params.who) { console.error('Add a name, e.g.   brello user Samer'); process.exit(1) }
  wholeFlag('limit', { min: 1, max: 1000, eg: 'brello user Samer --limit 1000' })
  wholeFlag('offset', { eg: 'brello user Samer --offset 500' })
}
// history: one person's cards with every comment and move in a date range.
if (def.q === 'history') {
  params.who = args.join(' ').trim()
  if (!params.who) { console.error('Add a name, e.g.   brello history Sara --from 2026-11-01 --to 2026-11-30'); process.exit(1) }
  for (const k of ['from', 'to']) {
    if (opts[k] === undefined || !String(opts[k]).trim()) { console.error(`Give both dates, e.g.   brello history ${params.who} --from 2026-11-01 --to 2026-11-30`); process.exit(1) }
    if (!isDay(opts[k])) { console.error(`--${k} takes a date, e.g.   brello history ${params.who} --from 2026-11-01 --to 2026-11-30`); process.exit(1) }
    params[k] = opts[k].trim()
  }
  if (params.from > params.to) { console.error(`--from comes before --to, e.g.   brello history ${params.who} --from 2026-11-01 --to 2026-11-30`); process.exit(1) }
  wholeFlag('limit', { min: 1, max: 100, eg: `brello history ${params.who} --from ${params.from} --to ${params.to} --limit 100` })
  wholeFlag('offset', { eg: `brello history ${params.who} --from ${params.from} --to ${params.to} --offset 25` })
}
if (def.q === 'studio') {
  const f = args.join(' ').trim()
  if (f) params.q = f   // optional name filter, e.g. brello studio reel
}
if (def.q === 'client') {
  params.client = args.join(' ').trim()
  if (!params.client) { console.error('Add a client name, e.g.   brello client "Foodhall"'); process.exit(1) }
}
if (def.q === 'due')    { const n = parseInt(args[0], 10); if (Number.isFinite(n)) params.days = n; }
if (def.q === 'done')   { const n = parseInt(args[0], 10); if (Number.isFinite(n)) params.days = n; }
if (def.q === 'recent') { const n = parseInt(args[0], 10); if (Number.isFinite(n)) params.n = n; }
// insights: a row per person (default), client or department, over the last N days.
if (def.q === 'insights') {
  const BY = { person: 'person', people: 'person', client: 'client', clients: 'client', department: 'department', departments: 'department', dept: 'department', depts: 'department' }
  const word = (opts.by ?? args.join(' ')).trim().toLowerCase()
  if (word) {
    if (!BY[word]) { console.error('Pick person, client or department, e.g.   brello insights client'); process.exit(1) }
    params.by = BY[word]
  }
  if (daysFlag !== null) {
    const n = Number(daysFlag)
    if (!Number.isInteger(n) || n < 1 || n > 90) { console.error('--days takes a whole number from 1 to 90, e.g.   brello insights --days 7'); process.exit(1) }
    params.days = n
  }
  if (opts.limit !== undefined) {
    const n = Number(opts.limit)
    if (!Number.isInteger(n) || n < 1 || n > 300) { console.error('--limit takes a whole number from 1 to 300, e.g.   brello insights client --limit 100'); process.exit(1) }
    params.limit = n
  }
  const d = opts.department ?? opts.dept
  if (d !== undefined) {
    if (!String(d).trim()) { console.error('--department takes a department or a family, e.g.   brello insights --department "Video Post Production"'); process.exit(1) }
    params.department = String(d).trim()
  }
}
if (def.q === 'readiness') {
  const raw = daysFlag ?? args[0]
  if (raw !== undefined) {
    const n = parseInt(raw, 10)
    if (!Number.isFinite(n) || n < 1) { console.error('--days takes a number of days, e.g.   brello readiness --days 5'); process.exit(1) }
    params.days = n
  }
}
if (daysFlag !== null && def.q !== 'readiness' && def.q !== 'insights') { console.error('--days works with readiness and insights. For due and done, pass the number, e.g.   brello due 3'); process.exit(1) }

// Human view only: nested fields read as one line, and the widest rows keep
// their key columns. --json always returns every field untouched.
const when16 = (v) => (v ? String(v).slice(0, 16).replace('T', ' ') : '')
function humanRows(name, rows) {
  if (!Array.isArray(rows) || !rows.length || typeof rows[0] !== 'object') return rows
  if (name === 'shoots') {
    const removed = rows.some(s => s.removed_at)
    return rows.map(s => ({
      date: s.date, time: s.time, client: s.client, type: s.type, status: s.status, location: s.location,
      crew: s.crew, account: s.account, month: s.contract_month, extended: s.extended ? 'yes' : '',
      models: typeof s.models === 'number' ? (s.models ? `${s.models}${s.models_arranged ? ' ✓' : ''}` : '0') : '',
      ...(s.readiness !== undefined ? { readiness: s.readiness } : {}),
      ...(removed ? { removed: s.removed_at ? String(s.removed_at).slice(0, 10) : '', why: s.removed_reason || '' } : {}),
    }))
  }
  if (name === 'out' || name === 'back' || name === 'leaves') {
    return rows.map(t => ({
      person: t.person, department: t.department, status: t.status, from: t.from, to: t.to,
      days: t.days_off, back: t.back_day, in: t.back_in, ...(t.type ? { type: t.type } : {}),
    }))
  }
  if (name === 'insights') {
    const n = (v) => (v === null || v === undefined ? '' : v)
    const d = (v) => (v === null || v === undefined ? '' : v + 'd')
    return rows.map(r => {
      const key = 'person' in r ? 'person' : 'client' in r ? 'client' : 'department'
      return {
        [key]: r[key], open: n(r.open), overdue: n(r.overdue), oldest: d(r.oldest_overdue_days),
        done: n(r.completed), late: n(r.completed_late), slips: n(r.slips), back: n(r.sent_back),
        'with client': n(r.studio_waiting_on_client), unopened: n(r.studio_not_opened_by_client), waiting: d(r.studio_waiting_oldest_days),
        'not sent': n(r.studio_not_sent_yet), changes: (r.studio_revision_requested || 0) + (r.studio_internal_changes_requested || 0),
      }
    })
  }
  if (name === 'holidays') {
    return rows.map(h => ({ date: h.date, day: String(h.day || '').slice(0, 3), holiday: h.name, in: h.in, workday: h.working_day_lost ? 'yes' : 'no' }))
  }
  if (name === 'meetings') {
    return rows.map(m => ({
      start: when16(m.start), client: m.client, title: m.title, owner: m.owner,
      attendees: (m.attendees || []).map(a => a.name).join(', '), online: m.online ? 'yes' : '',
      minutes: m.minutes_status, by: m.minutes_by,
    }))
  }
  if (name === 'clients') {
    return rows.map(c => ({ name: c.name, handle: c.instagram_handle ? '@' + String(c.instagram_handle).replace(/^@/, '') : '', open_cards: c.open_cards, logo: c.logo_url ? 'yes' : 'no' }))
  }
  if (name === 'cards' && rows.some(r => Array.isArray(r.history))) {
    return rows.map(({ history, stage_entered_at, dwell_basis, ...r }) => ({ ...r, history: (history || []).map(h => h.stage).join(' > ') }))
  }
  return rows
}

// One block per day: who is in, who is away and back when, who is on a shoot.
function renderAvailability(r) {
  const list = (label, names, paintFn = (x) => x) => { if (names.length) console.log('    ' + c.dim(label.padEnd(11)) + paintFn(names.join(', '))) }
  for (const d of r.data || []) {
    const kind = d.holiday ? c.amber('holiday · ' + d.holiday) : d.working_day ? c.green(`${d.available_count} of ${d.people} available`) : c.grey('weekend')
    console.log('  ' + c.bold(d.day) + c.dim('  ·  ') + kind)
    list('available', d.available || [])
    list('away', (d.away || []).map(a => `${a.person} (back ${a.back_day})`), c.amber)
    list('on a shoot', (d.on_shoot || []).map(s => `${s.person} (${s.client}${s.time ? ' ' + s.time : ''})`), c.cyan)
    list('part day', d.part_day || [])
    list('remote', d.working_remotely || [])
    list('day off', d.day_off || [], c.grey)
    console.log('')
  }
}
// Under the time off table: people in for part of the day, people working
// remotely, and the public holidays inside the window.
function renderTimeOffExtras(r) {
  const days = (rows) => rows.map(x => `${x.person} (${String(x.day || x.date).replace(/ \d{4}$/, '')})`).join(', ')
  if (r.part_day?.length) console.log('\n  ' + c.dim('part of the day:  ') + days(r.part_day))
  if (r.working_remotely?.length) console.log('\n  ' + c.dim('working remotely:  ') + days(r.working_remotely))
  if (r.holidays?.length) console.log('\n  ' + c.dim('public holidays:  ') + r.holidays.map(h => `${h.name} (${String(h.day).replace(/ \d{4}$/, '')})`).join(', '))
}

// The next page of a paged read, as the command to run. Dim, under the table.
function nextPageLine(r, again) {
  if (r.next_offset == null) return
  const shown = Array.isArray(r.data) ? r.data.length : 0
  const of = typeof r.total === 'number' ? ` of ${r.total}` : ''
  const from = typeof r.offset === 'number' ? r.offset : 0
  console.log('  ' + c.dim(`${from + 1} to ${from + shown}${of}  ·  next page:  ${again} --offset ${r.next_offset}`))
}
const quoteArg = (v) => (/\s/.test(v) ? `"${v}"` : v)

// history: a totals line, then per card a header and its rows, oldest first.
function renderHistory(r) {
  const p = r.person
  if (!p) {
    console.log(`\n${c.cyan('❯')} ${c.bold('history')}${c.dim(' · no match')}`)
    if (r.note) console.log('\n  ' + c.dim('▸ ') + c.amber(r.note))
    return
  }
  const t = r.totals || {}
  const sub = [p.role ? String(p.role).replace(/_/g, ' ') : '', p.department].filter(Boolean).join(' · ')
  console.log(`\n${c.cyan('❯')} ${c.bold(p.name)}${sub ? '  ' + c.dim(sub) : ''}${c.dim(`  history · ${r.range?.from} to ${r.range?.to}`)}`)
  console.log(`  ${c.cyan((t.cards_with_history ?? 0) + ' cards with activity')}${c.dim(` of ${t.cards_held ?? 0} held · ${t.rows ?? 0} rows`)}`)
  if (!(r.data || []).length) { console.log('\n' + emptyLine('history')) }
  for (const k of r.data || []) {
    const bits = [k.client, paint('status', k.status), k.stage, k.completed_in_range ? 'completed ' + k.completed_in_range : ''].filter(Boolean)
    console.log(`\n  ${c.bold(k.card || k.id)}${c.dim('  ' + k.id)}${bits.length ? c.dim('  ·  ') + bits.join(c.dim(' · ')) : ''}`)
    table((k.rows || []).map(x => ({ at: x.at, type: x.type, by: x.by, what: x.what })), 'history')
    if (k.more) console.log('  ' + c.dim('▸ ' + k.more))
  }
  if ((r.data || []).length) console.log('  ' + c.dim('legend:  ' + LEGENDS.history))
  nextPageLine({ ...r, total: t.cards_with_history }, `brello history ${quoteArg(params.who)} --from ${params.from} --to ${params.to}${params.limit ? ' --limit ' + params.limit : ''}`)
  if (r.note) console.log('\n  ' + c.dim('▸ ' + r.note))
}

// card: the description, the shot brief and the attachments, after the fields.
function renderCardText(d) {
  const block = (title, text) => {
    console.log('\n  ' + c.bold(title))
    for (const line of String(text).split('\n')) console.log('  ' + c.dim('│ ') + line)
  }
  if (d.description) block('description', d.description + (d.description_truncated ? `\n… cut at ${d.description.length} of ${d.description_length} characters, add --full for all of it` : ''))
  const b = d.brief
  if (b) {
    const v = b.video || {}
    const lines = []
    const head = [v.number, v.name].filter(Boolean).join(' · ')
    if (head) lines.push(head + (b.skipped ? '  (not sent for editing)' : ''))
    if (b.plan?.name) lines.push(`plan: ${b.plan.name}${b.plan.shoot_date ? ', shoot ' + b.plan.shoot_date : ''}`)
    if (v.idea) lines.push(`idea: ${v.idea}`)
    for (const f of v.fields || []) lines.push(`${f.label}: ${f.value}`)
    for (const sc of v.scenes || []) {
      lines.push(sc.name)
      for (const l of sc.lines || []) lines.push(`  ${l.done ? '✓' : '•'} ${[l.shot_type, l.text].filter(Boolean).join(': ')}${l.transition ? ' → ' + l.transition : ''}${l.model ? ' · ' + l.model : ''}`)
    }
    if (v.locations?.length) lines.push(`locations: ${v.locations.join(', ')}`)
    if (v.elements?.length) lines.push(`items: ${v.elements.join(', ')}`)
    if (v.models?.length) lines.push(`models: ${v.models.join(', ')}`)
    if (v.reference_video?.url) lines.push(`reference video: ${v.reference_video.url}`)
    for (const ref of v.references || []) lines.push(`reference: ${ref.url || ref.preview_url}`)
    const os = b.on_set || {}
    if (os.shots) lines.push(`on set: ${os.shots}${os.minutes_on_set ? `, ${os.minutes_on_set} min` : ''}`)
    if (os.note_for_edit) lines.push(`note for the edit: ${os.note_for_edit}`)
    for (const n of os.notes || []) lines.push(`note${n.by ? ' from ' + n.by : ''}${n.at ? ' (' + n.at + ')' : ''}: ${n.body}`)
    if (lines.length) block('brief', lines.join('\n'))
  }
  const att = d.attachments || []
  if (att.length) {
    console.log('\n  ' + c.bold('attachments') + c.dim(`  ${att.length}${d.attachments_truncated ? ' of ' + d.attachments_total : ''}`))
    table(att.map((a) => ({ name: a.name || '', type: a.kind === 'file' ? (a.mime || 'file') : 'link', size: a.size || '', by: a.uploaded_by || '', added: a.uploaded_at || '' })), 'card')
    for (const a of att) {
      const url = a.url || a.share_url
      if (url && !TTY) console.log('    ' + (a.name || '') + ': ' + url)
    }
    if (att.some((a) => a.kind === 'file')) console.log('  ' + c.dim(`save them:  brello card ${params.id} --download <folder>   ·   one file:  --file "<name>"`))
  }
}

// card --download: save the card's files into a folder (lib/download.mjs).
async function runDownload(r) {
  const d = r?.data
  if (!d) { const msg = r?.note || 'not found in your scope'; if (JSON_OUT) emit({ ok: false, error: msg }); else console.error('✖ ' + msg); process.exitCode = 1; return }
  const picked = pickAttachments(d.attachments, opts.file)
  if (picked.error) { if (JSON_OUT) emit({ ok: false, error: picked.error }); else console.error('✖ ' + picked.error); process.exitCode = 1; return }
  if (!picked.files.length) {
    const msg = 'This card has no files to download.' + (picked.links.length ? ` It has ${picked.links.length} link${picked.links.length === 1 ? '' : 's'}; brello card ${params.id} lists them.` : '')
    if (JSON_OUT) emit({ ok: true, card: d.card, saved: [], skipped: [], failed: [], note: msg }); else console.log('\n  ' + c.amber(msg) + '\n')
    return
  }
  const dir = ensureDir(opts.download)
  const plan = planDownloads(dir, picked.files, { overwrite: flags.has('--overwrite') })
  if (!JSON_OUT) console.log(`\n${c.cyan('❯')} ${c.bold(d.card || params.id)}${c.dim(`  ${plan.length} file${plan.length === 1 ? '' : 's'} → ${dir}`)}`)
  const saved = [], skipped = [], failed = []
  for (const p of plan) {
    const size = p.attachment.size ? c.dim('  ' + p.attachment.size) : ''
    if (p.skip) {
      skipped.push({ name: p.name, path: p.path, reason: 'already there' })
      if (!JSON_OUT) console.log(`  ${c.amber('•')} ${p.name}${c.dim('  already there, kept (add --overwrite to replace it)')}`)
      continue
    }
    try {
      await withSpinner(`saving · ${p.name}`, () => downloadTo(p.attachment.url, p.path))
      saved.push({ name: p.name, path: p.path, size_bytes: p.attachment.size_bytes ?? null })
      if (!JSON_OUT) console.log(`  ${c.green('✓')} ${p.name}${size}`)
    } catch (e) {
      failed.push({ name: p.name, error: String(e?.message || e) })
      if (!JSON_OUT) console.log(`  ${c.red('✖')} ${p.name}${c.dim('  ' + String(e?.message || e))}`)
    }
  }
  if (JSON_OUT) emit({ ok: failed.length === 0, card: d.card, folder: dir, saved, skipped, failed })
  else {
    console.log('\n  ' + c.dim(`${saved.length} saved · ${skipped.length} kept · ${failed.length} failed`) + '\n')
    printNotice('\n\n')
  }
  if (failed.length) process.exitCode = 1
}

try {
  const r = await withSpinner(`querying · ${cmd}`, () => callRoster(def.q, params))
  if (def.q === 'card' && opts.download !== undefined) { await runDownload(r); process.exit(process.exitCode || 0) }
  if (JSON_OUT) { emit(r); process.exit(0) }
  if (def.q === 'history') {
    renderHistory(r)
    console.log(c.dim(`\n  ↳ brello help history  ·  ranges, pages and --json\n`))
    printNotice('\n\n')
    process.exit(0)
  }
  if (def.q === 'time_off' || def.q === 'availability' || def.q === 'holidays') {
    const what = def.q === 'availability' ? `${r.count} day${r.count === 1 ? '' : 's'}` : def.q === 'holidays' ? `${r.count} holiday${r.count === 1 ? '' : 's'}` : r.found === false ? 'not found' : `${r.count} time off`
    console.log(`\n${c.cyan('❯')} ${c.bold(cmd)}${c.dim(' · ' + what)}`)
    console.log('  ' + c.dim([r.scope, r.window?.label].filter(Boolean).join('  ·  ')) + '\n')
    if (def.q === 'availability') renderAvailability(r)
    else if (r.found !== false) {
      table(humanRows(cmd, r.data), cmd)
      const leg = legendFor(cmd)
      if (leg && r.data?.length) console.log('  ' + c.dim('legend:  ') + c.dim(leg))
      if (def.q === 'time_off') renderTimeOffExtras(r)
    }
    if (r.note && (def.q !== 'availability')) console.log('\n  ' + c.dim('▸ ') + c.amber(r.note))
    console.log(c.dim(`\n  ↳ brello help ${cmd}  ·  windows, departments and the whole company\n`))
    printNotice('\n\n')
    process.exit(0)
  }
  if (r.person) {
    const p = r.person, t = r.totals || {}
    const sub = [p.role ? p.role.replace(/_/g, ' ') : '', p.department].filter(Boolean).join(' · ')
    console.log(`\n${c.cyan('❯')} ${c.bold(p.name)}${sub ? '  ' + c.dim(sub) : ''}`)
    console.log(`  ${c.green((t.live ?? 0) + ' live')}${c.dim(' · ')}${c.cyan((t.done ?? 0) + ' done')}${c.dim(' · ')}${c.grey((t.archived ?? 0) + ' archived')}${c.dim('   (' + (t.cards ?? r.count) + ' total)')}`)
    if (r.active_on) console.log(`  ${c.amber('● tracking now')}${c.dim(' → ')}${r.active_on}`)
    console.log('  ' + c.dim('─'.repeat(Math.max(12, vlen(`❯ ${p.name}`) + 6))))
    console.log('')
  } else if (r.card && typeof r.card === 'object') {
    // card-activity: name the card the feed belongs to before the rows.
    const k = r.card
    const sub = [k.client, k.stage, k.assignee].filter(Boolean).join(' · ')
    console.log(`\n${c.cyan('❯')} ${c.bold(k.title || k.id)}${c.dim('  ' + k.id)}${k.archived ? '  ' + c.grey('archived') : ''}`)
    if (sub) console.log('  ' + c.dim(sub))
    const of = typeof r.total === 'number' && r.total !== r.count ? ` of ${r.total}` : ''
    console.log(c.dim(`  ${r.count}${of} entr${(r.total ?? r.count) === 1 ? 'y' : 'ies'} · newest first`) + '\n')
  } else if (def.q === 'insights') {
    const t = r.totals || {}
    console.log(`\n${c.cyan('❯')} ${c.bold(cmd)}${c.dim(` · by ${r.by} · last ${r.window?.days} days · ${r.scope}`)}`)
    console.log(`  ${c.green((t.open ?? 0) + ' open')}${c.dim(' · ')}${(t.overdue ?? 0) > 0 ? c.amber(t.overdue + ' overdue') : c.grey('0 overdue')}${c.dim(' · ')}${c.cyan((t.completed ?? 0) + ' done')}${c.dim(` (${t.completed_late ?? 0} late) · ${t.slips ?? 0} slips · ${t.sent_back ?? 0} sent back · ${t.studio_waiting_on_client ?? 0} with the client`)}`)
    if (r.note_rows) console.log('  ' + c.dim(r.note_rows))
    console.log('')
  } else if (r.client) {
    const t = r.totals || {}
    console.log(`\n${c.cyan('❯')} ${c.bold(r.client)}${c.dim('  client')}`)
    console.log(`  ${c.green((t.open ?? 0) + ' open')}${c.dim(' · ')}${c.cyan((t.done ?? 0) + ' done')}${c.dim(' · ')}${(t.overdue ?? 0) > 0 ? c.amber((t.overdue ?? 0) + ' overdue') : c.grey('0 overdue')}${c.dim('   (' + (t.cards ?? r.count) + ' total)')}`)
    if (r.people && r.people !== '—') console.log(`  ${c.dim('on it → ')}${r.people}`)
    console.log('')
  } else {
    const head = `❯ ${cmd} · ${r.count} result${r.count === 1 ? '' : 's'}`
    console.log(`\n${c.cyan('❯')} ${c.bold(cmd)}${c.dim(` · ${r.count} result${r.count === 1 ? '' : 's'}`)}`)
    console.log('  ' + c.dim('─'.repeat(vlen(head))) + '\n')
  }
  // card: an archived card (admin keys) says so before its fields.
  if (def.q === 'card' && r.data?.archived) console.log('  ' + c.grey('archived') + (r.data.archived_at ? c.dim('  since ' + r.data.archived_at) : '') + '\n')
  if (def.q === 'meeting') {
    renderMeeting(r)
  } else if (Array.isArray(r.data)) {
    table(humanRows(cmd, displayRows(def.q, r.data)), cmd)
    const leg = legendFor(cmd)
    if (leg && r.data.length && typeof r.data[0] === 'object' && Object.keys(r.data[0]).length >= 4) {
      console.log('  ' + c.dim('legend:  ') + c.dim(leg))
    }
  } else if (def.q === 'card' && r.data) {
    const { description, description_truncated, description_length, brief, attachments, attachments_total, attachments_truncated, ...rest } = r.data
    printObject(rest)
    renderCardText(r.data)
  } else printObject(r.data)
  if (def.q === 'card_activity') nextPageLine(r, `brello card-activity ${params.id}${params.limit ? ' --limit ' + params.limit : ''}${params.include ? ' --include ' + params.include : ''}`)
  if (def.q === 'user') nextPageLine({ ...r, total: r.totals?.cards }, `brello user ${quoteArg(params.who)}${params.limit ? ' --limit ' + params.limit : ''}`)
  if (r.note) console.log('\n  ' + c.dim('▸ ') + c.amber(r.note))
  console.log(c.dim(`\n  ↳ brello help  ·  for everything you can ask\n`))
  printNotice('\n\n')
} catch (e) {
  if (JSON_OUT) emitError(e)
  console.error('✖ ' + describeError(e))
  process.exit(1)
}
