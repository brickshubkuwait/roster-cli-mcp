import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { developerGuide, DOCS_URL, KEY_GUIDE } from './lib/docs.mjs'
import { VERSION, CHANGELOG } from './lib/changelog.mjs'

const cli = (...args) => {
  // Deliberately unusable endpoint/key: these commands must remain local.
  const result = spawnSync(process.execPath, ['cli.mjs', ...args], {
    cwd: new URL('.', import.meta.url), encoding: 'utf8', timeout: 5000,
    env: { ...process.env, ROSTER_URL: 'http://127.0.0.1:1', BRELLO_TOKEN: 'not-a-key' },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stderr, '')
  return result.stdout
}
test('docs links work without credentials or a gateway connection', () => {
  assert.match(cli('docs'), /https:\/\/roster\.bricks\.com\.kw\/developers/)
  assert.match(cli('help'), /help keys/)
  assert.match(cli('help', 'docs'), /Developer hub/)
})
test('key help includes correct request, rotation, limits and local logout semantics', () => {
  const help = cli('help', 'keys')
  for (const copy of ['brello help keys', '24 hours', '10 minutes', '60 requests/minute', '5,000/rolling day', '90 days', 'revokes the old key', 'logout only removes', 'Archive is unavailable']) assert.ok(help.includes(copy), copy)
  assert.doesNotMatch(help, /read-only|scoped|audited|privacy fence|[—–]/i)
})
test('MCP serves the same local guide and reports the published package version', async () => {
  const client = new Client({ name: 'docs-test', version: '1.0.0' })
  const transport = new StdioClientTransport({command:process.execPath,args:[new URL('./mcp.mjs',import.meta.url).pathname],env:{...process.env,ROSTER_URL:'http://127.0.0.1:1',BRELLO_TOKEN:'not-a-key'}})
  try {
    await client.connect(transport)
    const listed = await client.listTools()
    assert.ok(listed.tools.some(t=>t.name==='roster_docs'))
    const docs = await client.callTool({name:'roster_docs',arguments:{}})
    assert.deepEqual(JSON.parse(docs.content[0].text),developerGuide())
    assert.equal(developerGuide().docs,DOCS_URL)
    assert.equal(developerGuide().key_help,KEY_GUIDE)
    const history = JSON.parse((await client.callTool({name:'roster_changelog',arguments:{}})).content[0].text)
    assert.equal(history.installed,VERSION)
    assert.equal(CHANGELOG[0].version,VERSION)
  } finally { await client.close() }
})

// ── --json and the new filters, against a local stand-in for roster-query ──
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ANSI = /\x1b\[/
async function withGateway(reply, fn) {
  const seen = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      const j = JSON.parse(body)
      seen.push(j)
      const [status, out] = reply(j)
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(out))
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}/roster-query`
  try { return await fn(url, seen) } finally { server.close() }
}
function run(url, ...args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['cli.mjs', ...args], {
      cwd: new URL('.', import.meta.url),
      env: { ...process.env, ROSTER_URL: url, BRELLO_TOKEN: 'brl_test_key', HOME: mkdtempSync(join(tmpdir(), 'brello-')) },
    })
    let stdout = '', stderr = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}
const SHOOT = { id: 's1', date: '2026-10-12', time: '10:00', client: 'Foodhall', client_id: 'c1', type: 'Photo', status: 'Confirmed', location: 'Studio', crew: 'Ali, Sara', account: 'Melani Martis', contract_month: "OCT 26'", extended: false, created_at: '2026-10-01T08:00:00Z', updated_at: '2026-10-02T08:00:00Z', removed_at: null, removed_reason: null }

test('--json prints the raw response with no banner or colour, and every filter reaches the server', async () => {
  await withGateway((j) => [200, { ok: true, scope: 'all shoots', filter: 'f', count: 1, data: [SHOOT], notice: 'Your key expires in 3 days' }], async (url, seen) => {
    const r = await run(url, 'shoots', '--from', '2026-10-01', '--to=2026-10-31', '--client', 'Foodhall', '--type', 'Photo', '--status', 'Confirmed', '--include-removed', '--json')
    assert.equal(r.code, 0, r.stderr)
    assert.doesNotMatch(r.stdout + r.stderr, ANSI)
    const out = JSON.parse(r.stdout)
    assert.deepEqual(out.data, [SHOOT])
    assert.equal(out.notice, 'Your key expires in 3 days')
    assert.equal(seen[0].query, 'shoots')
    assert.deepEqual(seen[0].params, { from: '2026-10-01', to: '2026-10-31', client: 'Foodhall', type: 'Photo', status: 'Confirmed', include_removed: true })
    const m = await run(url, '--json', 'meetings', '--from', '2026-10-01', '--to', '2026-10-31', '--owner', 'Melani', '--client', 'Foodhall', '--board')
    assert.equal(m.code, 0, m.stderr)
    assert.deepEqual(seen[1], { token: 'brl_test_key', query: 'meetings', params: { scope: 'board', from: '2026-10-01', to: '2026-10-31', client: 'Foodhall', owner: 'Melani' } })
    await run(url, 'cards', 'Sprint', '--history', '--client', 'Foodhall', '--json')
    assert.deepEqual(seen[2].params, { stage: 'Sprint', history: true, client: 'Foodhall' })
    await run(url, 'stage-stats', '--department', 'Video Edit', '--client', 'Foodhall', '--json')
    assert.deepEqual(seen[3], { token: 'brl_test_key', query: 'stage_stats', params: { department: 'Video Edit', client: 'Foodhall' } })
    const w = await run(url, 'comment', '1c11685c', 'final cut is up', '--json')
    assert.equal(w.code, 0, w.stderr)
    assert.equal(JSON.parse(w.stdout).ok, true)
    assert.deepEqual(seen[4].params, { card: '1c11685c', body: 'final cut is up' })
  })
})

test('--json errors are JSON with exit code 1; one date alone is refused before any request', async () => {
  await withGateway(() => [403, { error: 'that department is out of your scope' }], async (url, seen) => {
    const r = await run(url, 'meetings', '--json')
    assert.equal(r.code, 1)
    const out = JSON.parse(r.stdout)
    assert.equal(out.ok, false)
    assert.equal(out.status, 403)
    assert.match(out.error, /out of your scope/)
    const half = await run(url, 'shoots', '--from', '2026-10-01')
    assert.equal(half.code, 1)
    assert.match(half.stderr, /Give both dates/)
    assert.equal(seen.length, 1)
  })
})

test('local commands answer --json without a gateway', async () => {
  const r = await run('http://127.0.0.1:1', 'changelog', '--json')
  assert.equal(JSON.parse(r.stdout).installed, VERSION)
  assert.equal(JSON.parse((await run('http://127.0.0.1:1', 'whoami', '--json')).stdout).key_set, true)
  assert.equal(JSON.parse((await run('http://127.0.0.1:1', 'docs', '--json')).stdout).docs, DOCS_URL)
  const help = JSON.parse((await run('http://127.0.0.1:1', '--json')).stdout)
  assert.ok(help.groups.flatMap((g) => g.commands).some((c) => c.command === 'meetings'))
  assert.equal(JSON.parse((await run('http://127.0.0.1:1', 'help', 'meetings', '--json')).stdout).command, 'meetings')
})

test('human shoots and meetings tables keep the key columns and flatten nested fields', async () => {
  const meeting = { id: 'm1', client: 'Foodhall', title: 'Monthly review', start: '2026-10-12T10:00:00+03:00', end: '2026-10-12T11:00:00+03:00', owner: 'Melani Martis', attendees: [{ name: 'Client Contact', internal: false }], online: true, minutes_status: 'draft', minutes_by: 'Melani Martis', gemini_notes_url: null }
  await withGateway((j) => [200, { ok: true, count: 1, data: j.query === 'shoots' ? [SHOOT] : [meeting] }], async (url) => {
    const s = await run(url, 'shoots')
    assert.equal(s.code, 0, s.stderr)
    assert.match(s.stdout, /ACCOUNT/)
    assert.match(s.stdout, /Melani Martis/)
    assert.doesNotMatch(s.stdout, /CLIENT ID|\[object Object\]/)
    const m = await run(url, 'meetings')
    assert.match(m.stdout, /MINUTES/)
    assert.match(m.stdout, /Client Contact/)
    assert.match(m.stdout, /2026-10-12 10:00/)
  })
})

test('MCP exposes the new reads and forwards their filters', async () => {
  await withGateway((j) => [200, { ok: true, count: 0, data: [] }], async (url, seen) => {
    const client = new Client({ name: 'reads-test', version: '1.0.0' })
    const transport = new StdioClientTransport({ command: process.execPath, args: [new URL('./mcp.mjs', import.meta.url).pathname], env: { ...process.env, ROSTER_URL: url, BRELLO_TOKEN: 'brl_test_key' } })
    try {
      await client.connect(transport)
      const tools = Object.fromEntries((await client.listTools()).tools.map((t) => [t.name, t]))
      for (const k of ['from', 'to', 'client', 'owner', 'scope']) assert.ok(tools.roster_meetings.inputSchema.properties[k], `roster_meetings.${k}`)
      for (const k of ['from', 'to', 'client', 'type', 'status', 'include_removed']) assert.ok(tools.roster_shoots.inputSchema.properties[k], `roster_shoots.${k}`)
      assert.ok(tools.roster_cards.inputSchema.properties.history)
      assert.ok(tools.roster_stage_stats.inputSchema.properties.department)
      assert.match(tools.roster_meetings.description, /does not store Gemini notes/)
      await client.callTool({ name: 'roster_meetings', arguments: { from: '2026-10-01', to: '2026-10-31', owner: 'Melani' } })
      await client.callTool({ name: 'roster_shoots', arguments: { from: '2026-10-01', to: '2026-10-31', include_removed: true } })
      await client.callTool({ name: 'roster_cards', arguments: { stage: 'Sprint', history: true } })
      await client.callTool({ name: 'roster_stage_stats', arguments: { client: 'Foodhall' } })
      assert.deepEqual(seen.map((s) => [s.query, s.params]), [
        ['meetings', { from: '2026-10-01', to: '2026-10-31', owner: 'Melani' }],
        ['shoots', { from: '2026-10-01', to: '2026-10-31', include_removed: true }],
        ['cards', { stage: 'Sprint', history: true }],
        ['stage_stats', { client: 'Foodhall' }],
      ])
    } finally { await client.close() }
  })
})

test('new copy has no em or en dashes', () => {
  assert.doesNotMatch(JSON.stringify(CHANGELOG[0]), /[–—]/)
  const q = readFileSync(new URL('./QUERIES.md', import.meta.url), 'utf8')
  assert.doesNotMatch(q.slice(q.indexOf('## Shoots'), q.indexOf('## Card fields')), /[–—]/)
  const mcp = readFileSync(new URL('./mcp.mjs', import.meta.url), 'utf8')
  for (const tool of ['roster_meetings', 'roster_shoots', 'roster_stage_stats']) {
    const line = mcp.slice(mcp.indexOf(`server.tool('${tool}'`), mcp.indexOf('\n', mcp.indexOf(`server.tool('${tool}'`)))
    assert.doesNotMatch(line, /[–—]/, tool)
  }
})

test('clients: name filter and --all reach the server; the table shows handle, open cards and logo yes/no', async () => {
  const rows = [
    { id: 'c1', name: 'Foodhall', logo_url: 'https://cdn.test/fh.jpg', instagram_handle: 'foodhall', industry: 'fnb', is_active: true, accounts: ['Melani Martis'], open_cards: 4 },
    { id: 'c2', name: 'Fashion House', logo_url: null, instagram_handle: null, industry: null, is_active: true, accounts: [], open_cards: 0 },
  ]
  await withGateway(() => [200, { ok: true, count: 2, data: rows }], async (url, seen) => {
    const t = await run(url, 'clients', 'foo', 'hall', '--all')
    assert.equal(t.code, 0, t.stderr)
    assert.deepEqual(seen[0].params, { q: 'foo hall', active: false })
    assert.match(t.stdout, /HANDLE/)
    assert.match(t.stdout, /@foodhall/)
    assert.match(t.stdout, /OPEN CARDS/)
    assert.match(t.stdout, /yes/)
    assert.doesNotMatch(t.stdout, /cdn\.test/, 'the table leaves URLs to --json')
    const j = await run(url, 'clients', '--json')
    assert.deepEqual(JSON.parse(j.stdout).data, rows)
    assert.deepEqual(seen[1].params, {})
    const client = new Client({ name: 'clients-test', version: '1.0.0' })
    const transport = new StdioClientTransport({ command: process.execPath, args: [new URL('./mcp.mjs', import.meta.url).pathname], env: { ...process.env, ROSTER_URL: url, BRELLO_TOKEN: 'brl_test_key' } })
    try {
      await client.connect(transport)
      await client.callTool({ name: 'roster_clients', arguments: { q: 'food', active: false, scope: 'board' } })
      assert.deepEqual(seen[2].params, { q: 'food', active: false, scope: 'board' })
    } finally { await client.close() }
  })
})

// ── new-version notice ──
import { isNewer, refreshLatest, versionNotice, updateLine, REGISTRY_URL, DAY_MS } from './lib/update-check.mjs'

test('version notice: compares releases, reads the day cache, refreshes with a stubbed fetch', async () => {
  assert.equal(isNewer('1.12.0', '1.11.0'), true)
  assert.equal(isNewer('1.11.0', '1.11.0'), false)
  assert.equal(isNewer('1.10.9', '1.11.0'), false)
  assert.equal(isNewer('2.0.0', '1.99.99'), true)
  assert.equal(isNewer('garbage', '1.0.0'), false)
  const file = join(mkdtempSync(join(tmpdir(), 'brello-vc-')), '.version-check')
  const now = Date.UTC(2026, 9, 10)
  assert.deepEqual(versionNotice({ current: '1.11.0', file, now }), { line: null, stale: true }, 'no cache: nothing to print, a refresh is due')
  const calls = []
  const fetchOk = async (url, init) => { calls.push([url, !!init.signal]); return { ok: true, json: async () => ({ version: '1.12.0' }) } }
  assert.equal(await refreshLatest({ fetchImpl: fetchOk, file, now }), '1.12.0')
  assert.deepEqual(calls, [[REGISTRY_URL, true]])
  assert.deepEqual(versionNotice({ current: '1.11.0', file, now: now + 1000 }), { line: updateLine('1.12.0'), stale: false })
  assert.equal(updateLine('1.12.0'), 'brello 1.12.0 is out, update with: npm i -g brello')
  assert.equal(versionNotice({ current: '1.12.0', file, now }).line, null, 'up to date: silent')
  assert.equal(versionNotice({ current: '1.11.0', file, now: now + DAY_MS }).stale, true, 'checked at most once a day')
  // errors and timeouts are silent and still recorded, so tomorrow retries
  assert.equal(await refreshLatest({ fetchImpl: async () => { throw new Error('offline') }, file, now }), null)
  assert.deepEqual(versionNotice({ current: '1.11.0', file, now }), { line: null, stale: false })
  const hang = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))))
  const t0 = Date.now()
  assert.equal(await refreshLatest({ fetchImpl: hang, file, now, timeoutMs: 50 }), null)
  assert.ok(Date.now() - t0 < 1000, 'the timeout aborts the request')
  assert.equal(await refreshLatest({ fetchImpl: async () => ({ ok: false, json: async () => ({}) }), file: '/dev/null/nope/.version-check', now }), null, 'an unwritable cache is silent')
})

test('version notice: real terminals only, never with --json, never in the MCP server', () => {
  const cliSrc = readFileSync(new URL('./cli.mjs', import.meta.url), 'utf8')
  assert.match(cliSrc, /const TTY = process\.stdout\.isTTY && !JSON_OUT/)
  assert.match(cliSrc, /if \(TTY && !process\.env\.BRELLO_NO_UPDATE_CHECK\) \{\s*try \{\s*const \{ versionNotice, refreshInBackground \} = await import\('\.\/lib\/update-check\.mjs'\)/)
  assert.ok(cliSrc.indexOf("import('./lib/banner.mjs')") < cliSrc.indexOf("import('./lib/update-check.mjs')"), 'printed after the banner')
  assert.doesNotMatch(readFileSync(new URL('./mcp.mjs', import.meta.url), 'utf8'), /update-check/)
  assert.doesNotMatch(readFileSync(new URL('./lib/client.mjs', import.meta.url), 'utf8'), /update-check/)
})

// ── 1.18.0: who is out, who is in, holidays ──
const TIME_OFF = {
  ok: true, scope: 'Sara Ahmed', today: '2026-12-07', window: { from: '2026-12-07', to: '2027-06-05', label: 'today and the next 6 months' },
  found: true, people: ['Sara Ahmed'], count: 1, away_now: 1,
  data: [{ person: 'Sara Ahmed', department: 'Video Edit', status: 'away now', from: '2026-12-06', to: '2026-12-10', days_off: 5, back_on: '2026-12-12', back_day: 'Sat 12 Dec 2026', back_in: 'in 5 days' }],
  part_day: [{ person: 'Omar Khan', department: 'Video Edit', date: '2026-12-07', day: 'Mon 7 Dec 2026' }],
  working_remotely: [], holidays: [{ date: '2026-12-31', day: 'Thu 31 Dec 2026', name: "New Year's Eve" }],
  note: 'Sara Ahmed is away now and back at work on Sat 12 Dec 2026.',
}
const AVAILABILITY = {
  ok: true, scope: 'your team: Video Edit (3 people)', today: '2026-12-07', window: { from: '2026-12-08', to: '2026-12-08', label: 'tomorrow' }, count: 1,
  data: [{ date: '2026-12-08', day: 'Tue 8 Dec 2026', working_day: true, people: 3, available_count: 1, available: ['Omar Khan'],
    away: [{ person: 'Sara Ahmed', back_on: '2026-12-12', back_day: 'Sat 12 Dec 2026' }], on_shoot: [{ person: 'Lina Saleh', client: 'Acme', time: '10:00' }],
    part_day: [], working_remotely: [], day_off: [] }],
  note: 'n',
}
test('brello out, back, available and holidays send the right question', async () => {
  await withGateway((j) => [200, j.query === 'availability' ? AVAILABILITY : j.query === 'holidays' ? { ok: true, count: 0, data: [] } : TIME_OFF], async (url, seen) => {
    const runs = [
      [['back', 'Sara', 'Ahmed'], 'time_off', { person: 'Sara Ahmed' }],
      [['out'], 'time_off', {}],
      [['out', 'sara', '--next-week'], 'time_off', { period: 'next_week', person: 'sara' }],
      [['out', '--week', '--department', 'Video Edit'], 'time_off', { period: 'this_week', department: 'Video Edit' }],
      [['out', '--from', '2026-12-01', '--to=2026-12-31', '--company'], 'time_off', { from: '2026-12-01', to: '2026-12-31', scope: 'company' }],
      [['leaves', '--today'], 'time_off', { period: 'today' }],
      [['available'], 'availability', {}],
      [['available', '2026-12-14', '--company'], 'availability', { scope: 'company', date: '2026-12-14' }],
      [['available', '--tomorrow', '--dept', 'Design'], 'availability', { period: 'tomorrow', department: 'Design' }],
      [['holidays', '--next-month'], 'holidays', { period: 'next_month' }],
    ]
    for (const [args, query, params] of runs) {
      const before = seen.length
      const r = await run(url, ...args, '--json')
      assert.equal(r.code, 0, args.join(' ') + ': ' + r.stderr)
      assert.equal(seen.length, before + 1, args.join(' '))
      assert.equal(seen[before].query, query, args.join(' '))
      assert.deepEqual(seen[before].params, params, args.join(' '))
      assert.doesNotMatch(r.stdout, ANSI)
    }
    const calls = seen.length
    for (const bad of [['back'], ['out', '--week', '--next-week'], ['out', '--from', '2026-12-01'], ['out', '--week', '--from', '2026-12-01', '--to', '2026-12-02'], ['available', 'thursday'], ['available', '2026-12-14', '--week']]) {
      const r = await run(url, ...bad)
      assert.equal(r.code, 1, bad.join(' '))
      assert.match(r.stderr, /e\.g\./, bad.join(' '))
    }
    assert.equal(seen.length, calls, 'a bad command never reaches the server')
  })
})

test('brello back shows the return day, and available reads day by day', async () => {
  await withGateway((j) => [200, j.query === 'availability' ? AVAILABILITY : TIME_OFF], async (url) => {
    const back = await run(url, 'back', 'Sara')
    assert.equal(back.code, 0, back.stderr)
    for (const want of [/BACK/, /Sat 12 Dec 2026/, /in 5 days/, /away now/, /part of the day:\s+Omar Khan \(Mon 7 Dec\)/, /New Year's Eve \(Thu 31 Dec\)/, /Sara Ahmed is away now and back at work on Sat 12 Dec 2026\./]) assert.match(back.stdout, want)
    assert.doesNotMatch(back.stdout, /BACK ON|BACK DAY|\[object Object\]/)
    const av = await run(url, 'available', '--tomorrow')
    assert.equal(av.code, 0, av.stderr)
    for (const want of [/Tue 8 Dec 2026/, /1 of 3 available/, /available\s+Omar Khan/, /away\s+Sara Ahmed \(back Sat 12 Dec 2026\)/, /on a shoot\s+Lina Saleh \(Acme 10:00\)/]) assert.match(av.stdout, want)
  })
  await withGateway(() => [200, { ok: true, scope: 'nobody named "Zed"', today: '2026-12-07', window: { from: '2026-12-07', to: '2027-06-05', label: 'x' }, found: false, count: 0, data: [], note: 'Nobody named "Zed" is covered by this key, so this is not an answer about whether they are away.' }], async (url) => {
    const r = await run(url, 'back', 'Zed')
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /not found/)
    assert.match(r.stdout, /not an answer about whether they are away/)
    assert.doesNotMatch(r.stdout, /nobody is away|no time off ahead/, 'not found must not read as not away')
  })
})

test('MCP: the time off tools exist, say when to use them, and forward their filters', async () => {
  await withGateway(() => [200, { ok: true, count: 0, data: [] }], async (url, seen) => {
    const client = new Client({ name: 'time-off-test', version: '1.0.0' })
    const transport = new StdioClientTransport({ command: process.execPath, args: [new URL('./mcp.mjs', import.meta.url).pathname], env: { ...process.env, ROSTER_URL: url, BRELLO_TOKEN: 'brl_test_key' } })
    try {
      await client.connect(transport)
      const tools = Object.fromEntries((await client.listTools()).tools.map((t) => [t.name, t]))
      for (const k of ['person', 'period', 'from', 'to', 'department', 'scope']) assert.ok(tools.roster_time_off.inputSchema.properties[k], `roster_time_off.${k}`)
      for (const k of ['date', 'period', 'from', 'to', 'department', 'scope']) assert.ok(tools.roster_availability.inputSchema.properties[k], `roster_availability.${k}`)
      assert.ok(tools.roster_holidays)
      assert.deepEqual(tools.roster_time_off.inputSchema.required ?? [], [])
      assert.match(tools.roster_time_off.description, /when is Sara back/)
      assert.match(tools.roster_time_off.description, /who is off this week or next week/)
      assert.match(tools.roster_time_off.description, /back_on/)
      assert.match(tools.roster_availability.description, /who is available on Thursday/)
      assert.match(tools.roster_team.description, /roster_time_off/)
      for (const t of ['roster_time_off', 'roster_availability', 'roster_holidays']) assert.doesNotMatch(tools[t].description, /[–—]|read-only|scoped|audited|privacy fence/i, t)
      await client.callTool({ name: 'roster_time_off', arguments: { person: 'Sara' } })
      await client.callTool({ name: 'roster_time_off', arguments: { period: 'next_week', scope: 'company' } })
      await client.callTool({ name: 'roster_availability', arguments: { date: '2026-12-14', department: 'Design' } })
      await client.callTool({ name: 'roster_holidays', arguments: {} })
      assert.deepEqual(seen.map((s) => [s.query, s.params]), [
        ['time_off', { person: 'Sara' }],
        ['time_off', { period: 'next_week', scope: 'company' }],
        ['availability', { date: '2026-12-14', department: 'Design' }],
        ['holidays', {}],
      ])
    } finally { await client.close() }
  })
})

test('help lists the new commands and their panels explain the return day', () => {
  const help = cli('help')
  for (const want of [/Who is in/, /out \[name\]/, /back <name>/, /available \[YYYY-MM-DD\]/, /holidays/]) assert.match(help, want)
  assert.match(cli('help', 'out'), /first working day after the time off/)
  assert.match(cli('help', 'available'), /expected at work and not on a shoot/)
  assert.ok(CHANGELOG.some((r) => r.version === '1.18.0'))
})

test('every request carries the installed version, so the server can say when a newer brello is out', async () => {
  const { callRoster, takeNotice } = await import('./lib/client.mjs')
  const { VERSION } = await import('./lib/changelog.mjs')
  const real = globalThis.fetch
  let seen
  globalThis.fetch = async (_url, init) => { seen = init.headers; return new Response(JSON.stringify({ data: [], notice: 'brello 9.9.9 is out' }), { status: 200 }) }
  try {
    await callRoster('holidays', {}, 'brl_test')
    assert.equal(seen['x-brello-version'], VERSION)
    assert.equal(takeNotice(), 'brello 9.9.9 is out', 'the notice reaches the caller')
  } finally { globalThis.fetch = real }
})

test('changelog: every item of every release is a real sentence', async () => {
  const { CHANGELOG } = await import('./lib/changelog.mjs')
  for (const r of CHANGELOG) for (let i = 0; i < r.items.length; i++) assert.ok(typeof r.items[i] === 'string' && r.items[i].length > 10, `${r.version} item ${i}`)
})

test('1.18.0 says who is out needs an admin key, everywhere a person reads about it', async () => {
  const { readFileSync } = await import('node:fs')
  const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8')
  const mcp = read('./mcp.mjs')
  assert.match(mcp, /server\.tool\('roster_time_off', 'ADMIN KEYS ONLY/)
  assert.match(mcp, /server\.tool\('roster_availability', 'ADMIN KEYS ONLY/)
  assert.doesNotMatch(mcp, /server\.tool\('roster_holidays', 'ADMIN/, 'holidays stay open to every key')
  assert.match(read('./README.md'), /\| `brello out` \| Admin keys\./)
  assert.match(read('./QUERIES.md'), /`out`, `back` and `available` need admin access on your key\./)
  const rel = CHANGELOG.find((r) => r.version === '1.18.0')
  assert.match(rel.title, /admin keys/)
  assert.match(rel.items[0], /need admin access on your key/)
})

test('a normal key refused who is out is told to ask an admin, never to sign in again', async () => {
  const { describeError } = await import('./lib/client.mjs')
  const e = Object.assign(new Error('Time off is not available on this key. Ask an admin if you need it.'), { status: 403, serverMessage: 'Time off is not available on this key. Ask an admin if you need it.' })
  const said = describeError(e)
  assert.match(said, /Time off is not available on this key\. Ask an admin if you need it\./)
  assert.doesNotMatch(said, /brello auth|revoked or expired|reconnect/)
})

// ── 1.19.0: insights ──
const INSIGHTS = {
  ok: true, scope: 'your team: Video Edit (3 people)', by: 'person', window: { days: 30, from: '2026-11-08', to: '2026-12-08' }, count: 2,
  totals: { open: 36, overdue: 6, oldest_overdue_days: 14, completed: 40, completed_late: 12, slips: 37, sent_back: 98, studio_waiting_on_client: 11, studio_not_opened_by_client: 7, studio_waiting_oldest_days: 21, studio_not_sent_yet: 7, studio_revision_requested: 3, studio_internal_changes_requested: 1 },
  data: [
    { person: 'Sara Ahmed', open: 26, overdue: 4, oldest_overdue_days: 14, completed: 17, completed_late: 7, slips: 18, sent_back: 57, studio_waiting_on_client: 4, studio_not_opened_by_client: 3, studio_waiting_oldest_days: 21, studio_not_sent_yet: 5, studio_revision_requested: 1, studio_internal_changes_requested: 1 },
    { person: 'Omar Khan', open: 10, overdue: 2, oldest_overdue_days: 3, completed: 23, completed_late: 5, slips: 19, sent_back: 41, studio_waiting_on_client: 7, studio_not_opened_by_client: 4, studio_waiting_oldest_days: null, studio_not_sent_yet: 2, studio_revision_requested: 2, studio_internal_changes_requested: 0 },
  ],
  definitions: { open: 'live cards that are not done' },
}
test('brello insights sends the right question and refuses a bad one before it leaves', async () => {
  await withGateway(() => [200, INSIGHTS], async (url, seen) => {
    const runs = [
      [['insights'], {}],
      [['insights', 'client', '--board'], { scope: 'board', by: 'client' }],
      [['insights', 'departments', '--days', '7'], { by: 'department', days: 7 }],
      [['insights', '--by', 'person', '--days=90', '--limit', '100', '--department', 'Video Edit'], { by: 'person', days: 90, limit: 100, department: 'Video Edit' }],
    ]
    for (const [args, params] of runs) {
      const before = seen.length
      const r = await run(url, ...args, '--json')
      assert.equal(r.code, 0, args.join(' ') + ': ' + r.stderr)
      assert.equal(seen[before].query, 'insights', args.join(' '))
      assert.deepEqual(seen[before].params, params, args.join(' '))
    }
    const calls = seen.length
    for (const bad of [['insights', 'money'], ['insights', '--days', '0'], ['insights', '--days', '91'], ['insights', '--limit', '301'], ['overdue', '--days', '3']]) {
      const r = await run(url, ...bad)
      assert.equal(r.code, 1, bad.join(' '))
      assert.match(r.stderr, /e\.g\./, bad.join(' '))
    }
    assert.equal(seen.length, calls, 'a bad command never reaches the server')
  })
})

test('brello insights reads as one table with the totals on top', async () => {
  await withGateway(() => [200, INSIGHTS], async (url) => {
    const r = await run(url, 'insights')
    assert.equal(r.code, 0, r.stderr)
    for (const want of [/by person · last 30 days · your team: Video Edit/, /36 open · 6 overdue · 40 done \(12 late\) · 37 slips · 98 sent back · 11 with the client/, /PERSON/, /WITH CLIENT/, /UNOPENED/, /NOT SENT/, /Sara Ahmed[\s│]+26[\s│]+4[\s│]+14d[\s│]+17[\s│]+7[\s│]+18[\s│]+57[\s│]+4[\s│]+3[\s│]+21d[\s│]+5[\s│]+2[\s│]/, /Omar Khan[\s│]+10[\s│]+2[\s│]+3d/]) assert.match(r.stdout, want)
    assert.doesNotMatch(r.stdout, /null|undefined|\[object Object\]|STUDIO_|COMPLETED_LATE/)
  })
})

test('MCP: roster_insights exists, is marked for admin keys and forwards its filters', async () => {
  await withGateway(() => [200, INSIGHTS], async (url, seen) => {
    const client = new Client({ name: 'insights-test', version: '1.0.0' })
    const transport = new StdioClientTransport({ command: process.execPath, args: [new URL('./mcp.mjs', import.meta.url).pathname], env: { ...process.env, ROSTER_URL: url, BRELLO_TOKEN: 'brl_test_key' } })
    try {
      await client.connect(transport)
      const tools = Object.fromEntries((await client.listTools()).tools.map((t) => [t.name, t]))
      const t = tools.roster_insights
      assert.ok(t)
      for (const k of ['by', 'days', 'department', 'scope', 'limit']) assert.ok(t.inputSchema.properties[k], `roster_insights.${k}`)
      assert.deepEqual(t.inputSchema.required ?? [], [])
      assert.match(t.description, /^ADMIN KEYS ONLY/)
      assert.match(t.description, /who is behind/)
      assert.match(t.description, /credited to whoever holds the card now/)
      assert.doesNotMatch(t.description, /[–—]|read-only|scoped|audited|privacy fence/i)
      for (const name of t.description.match(/\b(?:roster|studio)_[a-z_]+\b/g).filter((n) => !/^studio_(waiting|not|revision|internal)/.test(n))) assert.ok(tools[name], `${name} is a real tool`)
      await client.callTool({ name: 'roster_insights', arguments: {} })
      await client.callTool({ name: 'roster_insights', arguments: { by: 'client', days: 7, scope: 'board' } })
      assert.deepEqual(seen.map((s) => [s.query, s.params]), [['insights', {}], ['insights', { by: 'client', days: 7, scope: 'board' }]])
    } finally { await client.close() }
  })
})

test('1.19.0 says insights need an admin key, everywhere a person reads about it', async () => {
  const { readFileSync } = await import('node:fs')
  const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8')
  const rel = CHANGELOG.find((r) => r.version === '1.19.0')
  assert.equal(rel.date, '2026-12-10')
  assert.match(rel.title, /admin keys/)
  assert.match(rel.items[0], /need admin access on your key/)
  for (const item of rel.items) assert.doesNotMatch(item, /[–—]|read-only|scoped|audited|privacy fence/i)
  assert.match(read('./README.md'), /\| `brello insights \[client\\\|department\]` \| Admin keys\./)
  assert.match(read('./QUERIES.md'), /`insights` needs admin access on your key\. Ask an admin if you need it\./)
  assert.match(cli('help'), /Insights · admin keys/)
  assert.match(cli('help', 'insights'), /Needs admin access on your key/)
})

test('a normal key refused insights is told to ask an admin, never to sign in again', async () => {
  const { describeError } = await import('./lib/client.mjs')
  const msg = 'Insights are not available on this key. Ask an admin if you need it.'
  const said = describeError(Object.assign(new Error(msg), { status: 403, serverMessage: msg }))
  assert.match(said, /Insights are not available on this key\. Ask an admin if you need it\./)
  assert.doesNotMatch(said, /brello auth|revoked or expired|reconnect/)
})

// ── 1.20.0: archived cards, finish dates, paging and the history export ──
const HISTORY = {
  ok: true, scope: 'board', filter: 'f',
  person: { name: 'Sara Ahmed', department: 'Video Edit', role: 'video_editor' },
  range: { from: '2026-11-01', to: '2026-11-30' },
  totals: { cards_held: 40, cards_with_history: 2, rows: 3 },
  count: 2, offset: 0, limit: 1, next_offset: 1,
  data: [
    { id: 'aaaa1111', card: 'JUN Reel 1', client: 'Foodhall', status: 'archived', stage: 'Done', created: '2026-10-28', completed_in_range: '2026-11-20 14:05', rows_in_range: 2,
      rows: [{ at: '2026-11-02 09:00', type: 'activity', by: 'Sara Ahmed', what: 'moved Sprint to Review' }, { at: '2026-11-20 14:05', type: 'comment', by: 'Omar Khan', what: 'final cut is up' }] },
    { id: 'bbbb2222', card: 'Story pack', client: 'Acme', status: 'live', stage: 'Sprint', created: '2026-11-10', completed_in_range: null, rows_in_range: 1, rows_shown: 1, more: 'first 1 of 1 rows; read the rest with card_activity',
      rows: [{ at: '2026-11-11 10:00', type: 'comment', by: 'Sara Ahmed', what: 'started' }] },
  ],
  note: 'cards the person holds now, newest activity first · each trail oldest first',
}
const CARD_ACTIVITY = {
  ok: true, scope: 'team', card: { id: 'aaaa1111', title: 'JUN Reel 1', client: 'Foodhall', stage: 'Done', assignee: 'Sara Ahmed', archived: true },
  count: 1, total: 3, offset: 0, limit: 1, next_offset: 1, data: [{ at: '2026-11-20 14:05', type: 'comment', by: 'Omar Khan', what: 'final cut is up' }],
}
const USER = { ok: true, scope: 'team', person: { name: 'Sara Ahmed', department: 'Video Edit', role: 'video_editor' }, totals: { cards: 3, live: 1, done: 1, archived: 1 }, count: 1, offset: 0, limit: 1, next_offset: 1, data: [{ id: 'aaaa1111', card: 'JUN Reel 1', status: 'archived' }] }

test('1.20.0: every new flag reaches the server, and a bad one never leaves', async () => {
  await withGateway((j) => [200, j.query === 'history' ? HISTORY : j.query === 'card_activity' ? CARD_ACTIVITY : j.query === 'user' ? USER : { ok: true, count: 0, data: [] }], async (url, seen) => {
    const runs = [
      [['history', 'Sara', 'Ahmed', '--from', '2026-11-01', '--to=2026-11-30'], 'history', { who: 'Sara Ahmed', from: '2026-11-01', to: '2026-11-30' }],
      [['history', 'Sara', '--from', '2026-11-01', '--to', '2026-11-30', '--limit', '100', '--offset', '25'], 'history', { who: 'Sara', from: '2026-11-01', to: '2026-11-30', limit: 100, offset: 25 }],
      [['card-activity', '1c11685c', '--offset', '80'], 'card_activity', { id: '1c11685c', offset: 80 }],
      [['card-activity', '1c11685c', '--offset=0', '--limit', '400'], 'card_activity', { id: '1c11685c', limit: 400, offset: 0 }],
      [['user', 'Samer', '--offset', '500', '--limit', '1000'], 'user', { who: 'Samer', limit: 1000, offset: 500 }],
      [['cards', '--board', '--completed-after', '2026-11-01', '--completed-before', '2026-11-30'], 'cards', { scope: 'board', completed_after: '2026-11-01', completed_before: '2026-11-30' }],
      [['cards', '--board', '--completed-after=2026-11-01', '--archived'], 'cards', { scope: 'board', completed_after: '2026-11-01', archived: true }],
    ]
    for (const [args, query, params] of runs) {
      const before = seen.length
      const r = await run(url, ...args, '--json')
      assert.equal(r.code, 0, args.join(' ') + ': ' + r.stderr)
      assert.equal(seen[before].query, query, args.join(' '))
      assert.deepEqual(seen[before].params, params, args.join(' '))
    }
    const j = await run(url, 'history', 'Sara', '--from', '2026-11-01', '--to', '2026-11-30', '--json')
    assert.deepEqual(JSON.parse(j.stdout), HISTORY, '--json prints the raw response')
    assert.doesNotMatch(j.stdout, ANSI)
    const calls = seen.length
    for (const bad of [
      ['history'], ['history', 'Sara'], ['history', 'Sara', '--from', '2026-11-01'], ['history', 'Sara', '--from', 'nov', '--to', '2026-11-30'],
      ['history', 'Sara', '--from', '2026-11-30', '--to', '2026-11-01'], ['history', 'Sara', '--from', '2026-11-01', '--to', '2026-11-30', '--limit', '101'],
      ['card-activity', '1c11685c', '--offset', '-1'], ['card-activity', '1c11685c', '--offset'], ['user', 'Samer', '--limit', '1001'], ['user', 'Samer', '--offset', 'x'],
      ['cards', '--board', '--archived'], ['cards', '--completed-before', '2026-11-30', '--archived'], ['cards', '--completed-after', '11/01/2026'],
    ]) {
      const r = await run(url, ...bad)
      assert.equal(r.code, 1, bad.join(' '))
      assert.match(r.stderr, /e\.g\./, bad.join(' '))
    }
    assert.equal(seen.length, calls, 'a bad command never reaches the server')
  })
})

test('1.20.0: history reads as a totals line, then one block per card; paged reads print the next command', async () => {
  await withGateway((j) => [200, j.query === 'history' ? HISTORY : j.query === 'card_activity' ? CARD_ACTIVITY : j.query === 'user' ? USER : { ok: true, count: 1, data: { card: 'JUN Reel 1', stage: 'Done', done: true, archived: true, archived_at: '2026-11-25 10:00' } }], async (url) => {
    const h = await run(url, 'history', 'Sara', 'Ahmed', '--from', '2026-11-01', '--to', '2026-11-30', '--limit', '1')
    assert.equal(h.code, 0, h.stderr)
    for (const want of [/Sara Ahmed\s+video editor · Video Edit\s+history · 2026-11-01 to 2026-11-30/, /2 cards with activity of 40 held · 3 rows/,
      /JUN Reel 1\s+aaaa1111\s+·\s+Foodhall · archived · Done · completed 2026-11-20 14:05/, /Story pack\s+bbbb2222\s+·\s+Acme · live · Sprint/,
      /AT[\s│]+TYPE[\s│]+BY[\s│]+WHAT/, /moved Sprint to Review/, /first 1 of 1 rows; read the rest with card_activity/,
      /1 to 2 of 2\s+·\s+next page:\s+brello history "Sara Ahmed" --from 2026-11-01 --to 2026-11-30 --limit 1 --offset 1/]) assert.match(h.stdout, want)
    assert.doesNotMatch(h.stdout, /null|undefined|\[object Object\]|0 live/)
    const a = await run(url, 'card-activity', '1c11685c', '--limit', '1')
    assert.equal(a.code, 0, a.stderr)
    assert.match(a.stdout, /JUN Reel 1\s+aaaa1111\s+archived/)
    assert.match(a.stdout, /1 of 3 entries/)
    assert.match(a.stdout, /1 to 1 of 3\s+·\s+next page:\s+brello card-activity 1c11685c --limit 1 --offset 1/)
    const u = await run(url, 'user', 'Sara', 'Ahmed', '--limit', '1')
    assert.equal(u.code, 0, u.stderr)
    assert.match(u.stdout, /next page:\s+brello user "Sara Ahmed" --limit 1 --offset 1/)
    const c = await run(url, 'card', 'aaaa1111')
    assert.equal(c.code, 0, c.stderr)
    assert.match(c.stdout, /archived\s+since 2026-11-25 10:00/)
  })
  await withGateway(() => [200, { ok: true, scope: 'board', filter: 'f', count: 0, data: [], note: 'no one matching "Zed" in your scope' }], async (url) => {
    const r = await run(url, 'history', 'Zed', '--from', '2026-11-01', '--to', '2026-11-30')
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /no match/)
    assert.match(r.stdout, /no one matching "Zed" in your scope/)
    assert.doesNotMatch(r.stdout, /undefined|null/)
  })
})

test('1.20.0 MCP: roster_history is for admin keys and replaces one roster_card_activity per card; new params are forwarded', async () => {
  await withGateway(() => [200, { ok: true, count: 0, data: [] }], async (url, seen) => {
    const client = new Client({ name: 'history-test', version: '1.0.0' })
    const transport = new StdioClientTransport({ command: process.execPath, args: [new URL('./mcp.mjs', import.meta.url).pathname], env: { ...process.env, ROSTER_URL: url, BRELLO_TOKEN: 'brl_test_key' } })
    try {
      await client.connect(transport)
      const tools = Object.fromEntries((await client.listTools()).tools.map((t) => [t.name, t]))
      const t = tools.roster_history
      assert.ok(t)
      for (const k of ['who', 'from', 'to', 'limit', 'offset']) assert.ok(t.inputSchema.properties[k], `roster_history.${k}`)
      assert.deepEqual([...(t.inputSchema.required ?? [])].sort(), ['from', 'to', 'who'])
      assert.match(t.description, /^ADMIN KEYS ONLY/)
      assert.match(t.description, /instead of calling roster_card_activity once per card/)
      assert.doesNotMatch(t.description, /[–—]|read-only|scoped|audited|privacy fence/i)
      for (const name of t.description.match(/\broster_[a-z_]+\b/g)) assert.ok(tools[name], `${name} is a real tool`)
      assert.ok(tools.roster_card_activity.inputSchema.properties.offset)
      for (const k of ['limit', 'offset']) assert.ok(tools.roster_user_cards.inputSchema.properties[k], `roster_user_cards.${k}`)
      for (const k of ['completed_after', 'completed_before', 'archived']) assert.ok(tools.roster_cards.inputSchema.properties[k], `roster_cards.${k}`)
      for (const name of ['roster_card', 'roster_card_activity']) assert.match(tools[name].description, /On an admin key this also opens an archived card/, name)
      assert.match(tools.roster_cards.description, /imported from Trello before June 2026 have no finish date/)
      await client.callTool({ name: 'roster_history', arguments: { who: 'Sara', from: '2026-11-01', to: '2026-11-30' } })
      await client.callTool({ name: 'roster_history', arguments: { who: 'Sara', from: '2026-11-01', to: '2026-11-30', limit: 100, offset: 0 } })
      await client.callTool({ name: 'roster_card_activity', arguments: { id: '1c11685c', offset: 0 } })
      await client.callTool({ name: 'roster_user_cards', arguments: { who: 'Sara', limit: 1000, offset: 500 } })
      await client.callTool({ name: 'roster_cards', arguments: { scope: 'board', completed_after: '2026-11-01', completed_before: '2026-11-30', archived: true } })
      assert.deepEqual(seen.map((s) => [s.query, s.params]), [
        ['history', { who: 'Sara', from: '2026-11-01', to: '2026-11-30' }],
        ['history', { who: 'Sara', from: '2026-11-01', to: '2026-11-30', limit: 100, offset: 0 }],
        ['card_activity', { id: '1c11685c', offset: 0 }],
        ['user', { who: 'Sara', limit: 1000, offset: 500 }],
        ['cards', { scope: 'board', completed_after: '2026-11-01', completed_before: '2026-11-30', archived: true }],
      ])
    } finally { await client.close() }
  })
})

test('1.20.0 says what needs an admin key, everywhere a person reads about it', () => {
  const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8')
  const rel = CHANGELOG[0]
  assert.equal(rel.version, '1.20.0')
  assert.equal(rel.date, '2026-12-14')
  assert.match(rel.title, /admin keys/)
  assert.match(rel.items[0], /need admin access on your key\. Ask an admin if you need it\./)
  for (const item of rel.items) assert.doesNotMatch(item, /[–—]|read-only|scoped|audited|privacy fence/i)
  assert.equal(JSON.parse(read('./package.json')).version, '1.20.0')
  assert.match(read('./README.md'), /\| `brello history <name> --from YYYY-MM-DD --to YYYY-MM-DD` \| Admin keys\./)
  assert.match(read('./QUERIES.md'), /`history` needs admin access on your key\. Ask an admin if you need it\./)
  assert.match(read('./QUERIES.md'), /imported from Trello before June 2026 have no finish date/)
  assert.match(cli('help'), /Insights · admin keys[\s\S]*history <name> --from --to/)
  const hh = cli('help', 'history')
  assert.match(hh, /brello history <name> --from YYYY-MM-DD --to YYYY-MM-DD/)
  assert.match(hh, /Needs admin access on your key\. Ask an admin if you need it\./)
  assert.match(cli('help', 'cards'), /--completed-after[\s\S]*imported from Trello before June 2026 have no finish date[\s\S]*--archived/)
  assert.match(cli('help', 'card-activity'), /--offset N[\s\S]*On an admin key this also opens an archived card/)
  assert.match(cli('help', 'card'), /On an admin key this also opens an archived card/)
  for (const name of ['history', 'cards', 'card-activity', 'card', 'user']) assert.doesNotMatch(cli('help', name), /[–—]|read-only|scoped|audited|privacy fence/i, name)
})

test('refusals for archived cards and the history export tell a normal key to ask an admin', async () => {
  const { describeError } = await import('./lib/client.mjs')
  for (const msg of ['Archived cards are not available on this key. Ask an admin if you need it.', 'The history export is not available on this key. Ask an admin if you need it.']) {
    const said = describeError(Object.assign(new Error(msg), { status: 403, serverMessage: msg }))
    assert.match(said, /Ask an admin if you need it\./)
    assert.doesNotMatch(said, /brello auth|revoked or expired|reconnect/)
  }
})

test('a 429 carries Retry-After into the message, with no automatic retry', async () => {
  const { callRoster, describeError } = await import('./lib/client.mjs')
  const real = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => { calls++; return new Response(JSON.stringify({ error: 'Rate limit exceeded' }), { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '60' } }) }
  try {
    const e = await callRoster('history', { who: 'Sara', from: '2026-11-01', to: '2026-11-30' }, 'brl_test').then(() => null, (x) => x)
    assert.ok(e)
    assert.equal(e.status, 429)
    assert.equal(e.retryAfter, '60')
    assert.match(describeError(e), /Try again in 60s\./)
    assert.equal(calls, 1)
  } finally { globalThis.fetch = real }
})
