// brello card --download / --file / --overwrite and the card view, against a
// local stand-in for roster-query and the file host. No key, no network.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { downloadable, pickAttachments, planDownloads, safeFileName } from './lib/download.mjs'

const KEY = 'brl_test_key_0123456789abcdef'

// ── pure helpers ─────────────────────────────────────────────────────────────
test('safeFileName never lets an attachment name pick the path', () => {
  assert.equal(safeFileName('../../etc/passwd'), 'passwd')
  assert.equal(safeFileName('..\\..\\Windows\\win.ini'), 'win.ini')
  assert.equal(safeFileName('/abs/path/cut.mp4'), 'cut.mp4')
  assert.equal(safeFileName('..'), 'attachment')
  assert.equal(safeFileName('.bashrc'), 'bashrc')
  assert.equal(safeFileName('a\u0000b\nc.png'), 'a_b_c.png')
  assert.equal(safeFileName('what?.pdf'), 'what_.pdf')
  assert.equal(safeFileName('CON.txt'), '_CON.txt')
  assert.equal(safeFileName(''), 'attachment')
  assert.equal(safeFileName('Thinnies Nov Video No.2  v10.mp4'), 'Thinnies Nov Video No.2  v10.mp4', 'ordinary names are kept')
  assert.equal(safeFileName('صورة.png'), 'صورة.png', 'Arabic names are kept')
  const long = safeFileName('x'.repeat(400) + '.mp4')
  assert.ok(Buffer.byteLength(long) <= 180 && long.endsWith('.mp4'))
})

test('downloadable: https anywhere, http only on this computer', () => {
  assert.equal(downloadable('https://bricks-brello-attachments.s3.ap-south-1.amazonaws.com/a/b.mp4'), true)
  assert.equal(downloadable('http://127.0.0.1:9/a'), true)
  assert.equal(downloadable('http://example.com/a'), false)
  assert.equal(downloadable('file:///etc/passwd'), false)
  assert.equal(downloadable('javascript:alert(1)'), false)
  assert.equal(downloadable(null), false)
})

const ATT = [
  { name: 'cut.mp4', kind: 'file', url: 'https://h/1', size: '3 MB' },
  { name: 'cut.mp4', kind: 'file', url: 'https://h/2' },
  { name: 'Brief.pdf', kind: 'file', url: 'https://h/3' },
  { name: 'Slack thread', kind: 'link', url: 'https://x.slack.com/archives/C/p' },
  { name: 'no link', kind: 'file' },
]

test('pickAttachments keeps files, lists links apart, and --file picks one', () => {
  const all = pickAttachments(ATT)
  assert.equal(all.files.length, 3)
  assert.equal(all.links.length, 1)
  assert.equal(pickAttachments(ATT, 'brief.PDF').files[0].url, 'https://h/3', 'exact name, any case')
  assert.equal(pickAttachments(ATT, 'brie').files[0].url, 'https://h/3', 'one partial match')
  assert.equal(pickAttachments(ATT, 'cut.mp4').files.length, 2, 'an exact name shared by two files saves both')
  assert.match(pickAttachments(ATT, 'nope').error, /No file named "nope".*cut\.mp4/)
  assert.match(pickAttachments([...ATT, { name: 'cut2.mp4', kind: 'file', url: 'https://h/4' }], 'cut').error, /matches 3 files/)
  assert.match(pickAttachments(ATT, '  ').error, /Add the file name/)
})

test('planDownloads: same names side by side, existing files kept unless overwrite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brello-plan-'))
  const files = pickAttachments([...ATT, { name: '../cut.mp4', kind: 'file', url: 'https://h/5' }]).files
  const there = new Set([join(dir, 'Brief.pdf')])
  const plan = planDownloads(dir, files, { exists: (p) => there.has(p) })
  assert.deepEqual(plan.map((p) => p.name), ['cut.mp4', 'cut (2).mp4', 'Brief.pdf', 'cut (3).mp4'])
  for (const p of plan) assert.ok(p.path.startsWith(dir + sep), p.path)
  assert.deepEqual(plan.map((p) => p.skip), [null, null, 'exists', null])
  assert.equal(planDownloads(dir, files, { overwrite: true, exists: () => true }).every((p) => p.skip === null), true)
})

// ── end to end: the CLI against stand-ins ────────────────────────────────────
function cardReply(base) {
  return {
    ok: true, scope: 'team: Video Edit', count: 1,
    data: {
      card: 'Numo | DEC Video No.2', stage: 'In Progress', assignee: 'Sara',
      description: 'Footage: Drive/Numo\nLocation: TBD',
      brief: { plan: { name: 'DEC Numo Plan', shoot_date: '2026-12-07' }, video: { number: 'Reel 3', name: 'Recipe', idea: 'Plates options', fields: [{ label: 'Caption', value: 'Hot and fresh' }], scenes: [{ name: 'Scene 1', lines: [{ text: 'Close-up of the box', shot_type: 'Close-up' }] }] }, on_set: { notes: [{ body: 'Three dishes', by: 'Melina', at: '2026-12-12 14:43' }] } },
      attachments: [
        { name: '1.mp4', kind: 'file', mime: 'video/mp4', size_bytes: 11, size: '11 B', uploaded_by: 'Sara', uploaded_at: '2026-12-14 10:00', url: `${base}/files/1.mp4`, url_expires: null },
        { name: '../../evil.sh', kind: 'file', mime: 'text/plain', size_bytes: 4, size: '4 B', uploaded_at: '2026-12-13 10:00', url: `${base}/files/evil`, url_expires: null },
        { name: '1.mp4', kind: 'file', mime: 'video/mp4', size_bytes: 5, uploaded_at: '2026-12-12 10:00', url: `${base}/files/1b.mp4`, url_expires: null },
        { name: 'broken.png', kind: 'file', mime: 'image/png', uploaded_at: '2026-12-11 10:00', url: `${base}/files/missing`, url_expires: null },
        { name: 'Slack thread', kind: 'link', uploaded_at: '2026-12-10 10:00', url: 'https://x.slack.com/archives/C/p' },
      ],
      attachments_total: 5,
    },
  }
}
const FILES = { '/files/1.mp4': 'first movie', '/files/evil': 'boom', '/files/1b.mp4': 'other' }

async function withServers(fn) {
  const roster = []
  const fileHits = []
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', (d) => chunks.push(d))
    req.on('end', () => {
      const base = `http://127.0.0.1:${server.address().port}`
      if (req.url === '/roster-query') {
        const body = JSON.parse(Buffer.concat(chunks).toString())
        roster.push(body)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(body.query === 'card' ? cardReply(base) : { ok: true, count: 0, data: [] }))
        return
      }
      fileHits.push({ url: req.url, headers: req.headers })
      if (FILES[req.url] === undefined) { res.writeHead(404); res.end('no'); return }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
      res.end(FILES[req.url])
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}`
  try { return await fn(base, roster, fileHits) } finally { server.close() }
}
const env = (base) => ({ ...process.env, ROSTER_URL: base + '/roster-query', BRELLO_TOKEN: KEY, HOME: mkdtempSync(join(tmpdir(), 'brello-dl-')), BRELLO_NO_UPDATE_CHECK: '1' })
function run(base, ...args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['cli.mjs', ...args], { cwd: new URL('.', import.meta.url), env: env(base) })
    let stdout = '', stderr = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

test('card --download saves every file safely, side by side, without the key', async () => {
  await withServers(async (base, roster, fileHits) => {
    const dir = join(mkdtempSync(join(tmpdir(), 'brello-out-')), 'new folder')
    const r = await run(base, 'card', '9ea7f534', '--download', dir)
    assert.equal(r.code, 1, 'one file failed, so the exit code says so')
    assert.deepEqual(roster[0].params, { id: '9ea7f534', full: true }, 'download asks for every attachment')
    assert.deepEqual(readdirSync(dir).sort(), ['1 (2).mp4', '1.mp4', 'evil.sh'], 'no partial file left behind for the failure')
    assert.equal(readFileSync(join(dir, '1.mp4'), 'utf8'), 'first movie')
    assert.equal(readFileSync(join(dir, '1 (2).mp4'), 'utf8'), 'other')
    assert.ok(!existsSync(join(dir, '..', '..', 'evil.sh')), 'the attachment name never climbs out of the folder')
    for (const h of fileHits) {
      assert.equal(h.headers.authorization, undefined, 'the Brello key is never sent to the file host')
      assert.ok(!JSON.stringify(h.headers).includes(KEY))
    }
    assert.ok(!fileHits.some((h) => h.url.includes('slack')), 'links are not downloaded')
    assert.match(r.stdout, /✓ 1\.mp4/)
    assert.match(r.stdout, /broken\.png.*HTTP 404/)
    assert.match(r.stdout, /3 saved · 0 kept · 1 failed/)
  })
})

test('card --download keeps a file already there unless --overwrite', async () => {
  await withServers(async (base) => {
    const dir = mkdtempSync(join(tmpdir(), 'brello-keep-'))
    writeFileSync(join(dir, '1.mp4'), 'mine')
    const kept = await run(base, 'card', '9ea7f534', '--download', dir, '--file', '1.mp4', '--json')
    const out = JSON.parse(kept.stdout)
    assert.equal(readFileSync(join(dir, '1.mp4'), 'utf8'), 'mine', 'not replaced')
    assert.deepEqual(out.skipped.map((s) => s.name), ['1.mp4'])
    assert.deepEqual(out.saved.map((s) => s.name), ['1 (2).mp4'], 'the second 1.mp4 lands beside it')
    const over = await run(base, 'card', '9ea7f534', '--download', dir, '--file', '1.mp4', '--overwrite', '--json')
    assert.equal(over.code, 0, over.stderr)
    assert.equal(readFileSync(join(dir, '1.mp4'), 'utf8'), 'first movie', 'replaced with --overwrite')
    assert.equal(JSON.parse(over.stdout).ok, true)
  })
})

test('card --file picks one file; bad flag use is refused before any call', async () => {
  await withServers(async (base, roster) => {
    const dir = mkdtempSync(join(tmpdir(), 'brello-one-'))
    const one = await run(base, 'card', '9ea7f534', '--download', dir, '--file', 'evil')
    assert.equal(one.code, 0, one.stderr)
    assert.deepEqual(readdirSync(dir), ['evil.sh'])
    const none = await run(base, 'card', '9ea7f534', '--download', dir, '--file', 'nope.mov')
    assert.equal(none.code, 1)
    assert.match(none.stderr, /No file named "nope\.mov"/)
    const calls = roster.length
    const lone = await run(base, 'card', '9ea7f534', '--file', '1.mp4')
    assert.equal(lone.code, 1)
    assert.match(lone.stderr, /--file works with --download/)
    const empty = await run(base, 'card', '9ea7f534', '--download')
    assert.match(empty.stderr, /Add a folder after --download/)
    const over = await run(base, 'card', '9ea7f534', '--overwrite')
    assert.match(over.stderr, /--overwrite works with --download/)
    assert.equal(roster.length, calls, 'refused before calling Brello')
  })
})

test('card shows the description, brief and attachments', async () => {
  await withServers(async (base, roster) => {
    const r = await run(base, 'card', '9ea7f534')
    assert.equal(r.code, 0, r.stderr)
    assert.deepEqual(roster[0].params, { id: '9ea7f534' }, 'a plain read sends only the id')
    assert.match(r.stdout, /description\n\s+│ Footage: Drive\/Numo\n\s+│ Location: TBD/)
    assert.match(r.stdout, /│ Reel 3 · Recipe/)
    assert.match(r.stdout, /│ idea: Plates options/)
    assert.match(r.stdout, /│ Caption: Hot and fresh/)
    assert.match(r.stdout, /│   • Close-up: Close-up of the box/)
    assert.match(r.stdout, /│ note from Melina \(2026-12-12 14:43\): Three dishes/)
    assert.match(r.stdout, /attachments\s+5/)
    assert.match(r.stdout, /1\.mp4: http:\/\/127\.0\.0\.1:\d+\/files\/1\.mp4/, 'piped output prints each link')
    assert.match(r.stdout, /--download <folder>/)
    const full = await run(base, 'card', '9ea7f534', '--full', '--json')
    assert.deepEqual(roster[1].params, { id: '9ea7f534', full: true })
    assert.equal(JSON.parse(full.stdout).data.attachments.length, 5)
  })
})

test('MCP roster_card passes full and describes attachments', async () => {
  await withServers(async (base, roster) => {
    const client = new Client({ name: 'dl-test', version: '1.0.0' })
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [new URL('./mcp.mjs', import.meta.url).pathname], env: env(base) }))
    try {
      const { tools } = await client.listTools()
      const card = tools.find((t) => t.name === 'roster_card')
      assert.match(card.description, /attachments lists every file and link/)
      assert.ok(card.inputSchema.properties.full)
      assert.ok(tools.find((t) => t.name === 'roster_card_activity').inputSchema.properties.full)
      await client.callTool({ name: 'roster_card', arguments: { id: '9ea7f534', full: true } })
      await client.callTool({ name: 'roster_card', arguments: { id: '9ea7f534' } })
      assert.deepEqual(roster.map((r) => r.params), [{ id: '9ea7f534', full: true }, { id: '9ea7f534' }])
    } finally { await client.close() }
  })
})

test('1.21.0 release notes match the package and the public copy rules', async () => {
  const { CHANGELOG, VERSION } = await import('./lib/changelog.mjs')
  const rel = CHANGELOG[0]
  assert.equal(rel.version, '1.21.0')
  assert.equal(VERSION, '1.21.0')
  assert.equal(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version, '1.21.0')
  for (const item of rel.items) assert.doesNotMatch(item, /[–—]|read-only|scoped|audited|privacy fence/i)
  assert.match(rel.items.join(' '), /--download <folder>/)
  const q = readFileSync(new URL('./QUERIES.md', import.meta.url), 'utf8')
  assert.match(q, /`--download <folder>` saves every file on the card/)
  assert.doesNotMatch(q.split('\n').find((l) => l.startsWith('| `card <id>`')), /[–—]|scoped|privacy fence/i)
})
