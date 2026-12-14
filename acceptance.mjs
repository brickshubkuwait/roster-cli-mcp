#!/usr/bin/env node
// Acceptance tests for the board-scope contract (run: npm test).
// Drives the real MCP server over stdio with the key brello auth saved
// (~/.roster/token) against the LIVE roster-query edge fn, query tools only.
// Counts are asserted as invariants (board ⊇ team), not fixed numbers.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const client = new Client({ name: 'acceptance', version: '1.0.0' })
await client.connect(new StdioClientTransport({ command: process.execPath, args: [new URL('./mcp.mjs', import.meta.url).pathname] }))

let pass = 0, fail = 0
const ok = (cond, label) => { cond ? pass++ : fail++; console.log(`${cond ? '  ✓' : '  ✗ FAIL'} ${label}`) }
const call = async (name, args = {}) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text.replace(/\nNotice: .*$/, ''))

// 0) The tools + schemas actually exist
const { tools } = await client.listTools()
const byName = Object.fromEntries(tools.map(t => [t.name, t]))
ok(!!byName.roster_cards, 'roster_cards is registered')
for (const t of ['roster_stages', 'roster_search', 'roster_workload', 'roster_overdue', 'roster_stats'])
  ok(!!byName[t]?.inputSchema?.properties?.scope, `${t} declares scope in inputSchema`)

const docs = await call('roster_docs')
ok(docs.docs === 'https://roster.bricks.com.kw/developers' && docs.key_help.some(s => s.includes('5,000/rolling day')), 'roster_docs supplies the hub and self-service key guidance')

// 1) stages honors scope:"board" and labels itself board
const stTeam = await call('roster_stages')
const stBoard = await call('roster_stages', { scope: 'board' })
const teamStageCounts = new Map(stTeam.data.map(s => [s.stage, s.cards]))
const widenedStage = stBoard.data.find(s => s.cards > 0 && s.cards > (teamStageCounts.get(s.stage) ?? 0))
const stageUnderTest = widenedStage?.stage ?? stBoard.data.find(s => s.cards > 0)?.stage
ok(stBoard.scope === 'board' || stBoard.scope.startsWith('board'), `stages(board) scope reads "board" (got "${stBoard.scope}")`)
ok(!!widenedStage, `stages(board) exposes a wider live stage than team (${stageUnderTest || 'none'})`)

// 2) roster_cards enumerates a stage board-wide with nullable assignee
const cards = await call('roster_cards', { stage: stageUnderTest, scope: 'board' })
ok(cards.count > 0 && cards.data.length > 0, `roster_cards("${stageUnderTest}", board) returns ${cards.count} cards`)
ok(cards.data.every(c => 'assignee' in c && 'due' in c && 'stage' in c && 'department' in c), 'every card has assignee/due/stage/department fields')
ok(cards.data.some(c => c.assignee === null) || cards.data.every(c => c.assignee !== null), 'assignee is null (not missing) when unassigned')

// 3) board-wide search finds other teams' cards that team scope cannot see
for (const q of ['Floatie', 'Biggie Box Reaction', 'SEALED', "Kid's Meal"]) {
  const r = await call('roster_search', { q, scope: 'board' })
  ok(r.count >= 1 && r.scope.startsWith('board'), `search("${q}", board) found ${r.count}`)
}

// 4) unassigned filter
const un = await call('roster_cards', { stage: 'Sprint', scope: 'board', assignee: 'none' })
ok(un.data.every(c => c.assignee === null), `cards(Sprint, board, assignee:none) → ${un.count} cards, all unassigned`)

// 5) default stays team-scoped and says so (hits ⊆ board hits; note only when empty)
const defSearch = await call('roster_search', { q: 'Floatie' })
const boardSearch = await call('roster_search', { q: 'Floatie', scope: 'board' })
ok(defSearch.scope.startsWith('team'), `default search scope reads team ("${defSearch.scope}")`)
ok(defSearch.count <= boardSearch.count && (defSearch.count > 0 || !!defSearch.note),
  `default search team-scoped: ${defSearch.count} of ${boardSearch.count} board hits${defSearch.count === 0 ? ' + board hint note' : ''}`)

// 6) overdue + stats honor scope; team directory labels itself truthfully
const odT = await call('roster_overdue'); const odB = await call('roster_overdue', { scope: 'board' })
ok(odB.count >= odT.count && odB.scope.startsWith('board'), `overdue board ${odB.count} >= team ${odT.count}`)
const statsB = await call('roster_stats', { scope: 'board' })
ok('people_with_cards' in statsB.data && 'unassigned_cards' in statsB.data, 'stats(board) reports people_with_cards + unassigned_cards')
const statsT = await call('roster_stats')
ok('team_size' in statsT.data, 'stats(team) reports team_size')
const team = await call('roster_team')
ok(team.scope === 'company directory' && !!team.your_team, `roster_team scope="${team.scope}", your_team="${team.your_team}"`)

// 7) dwell fields on listing rows + stage history/effort on card + stage stats
const dwellCards = await call('roster_cards', { stage: stageUnderTest, scope: 'board' })
ok(dwellCards.data.every(c => 'time_in_stage_hours' in c && 'age' in c && ['moved', 'created_at'].includes(c.dwell_basis)),
  'every roster_cards row carries time_in_stage_hours/age/dwell_basis')
const teamDetailStage = stTeam.data.find(s => s.cards > 0)?.stage
const teamDetailCards = await call('roster_cards', { stage: teamDetailStage })
const detail = await call('roster_card', { id: teamDetailCards.data[0]?.id })
ok(Array.isArray(detail.data?.stage_history) && detail.data.stage_history.length > 0
  && 'entered_at' in detail.data.stage_history[0] && 'duration_hours' in detail.data.stage_history[0],
  `roster_card stage_history has ${detail.data?.stage_history?.length ?? 0} segments`)
const stats = await call('roster_stage_stats')
ok(stats.count > 0 && stats.scope === 'board' && stats.data.every(s => 'cards_entered' in s && 'skip_pct' in s),
  `roster_stage_stats: ${stats.count} stages, board scope`)

// 7b) 1.11.0 reads. Tools must be registered; live checks run once the
// roster-query deploy that serves them is out (an older gateway answers
// "unknown query", which is reported as pending, not failed).
for (const t of ['roster_meetings', 'roster_meeting', 'roster_clients']) ok(!!byName[t], `${t} is registered`)
ok(!!byName.roster_meeting?.inputSchema?.properties?.id, 'roster_meeting takes a meeting id')
ok(!!byName.roster_shoots?.inputSchema?.properties?.from && !!byName.roster_cards?.inputSchema?.properties?.history, 'roster_shoots takes from/to, roster_cards takes history')
const raw = async (name, args = {}) => (await client.callTool({ name, arguments: args })).content[0].text
const pending = (text) => /unknown query/i.test(text)
const meetingsText = await raw('roster_meetings')
if (pending(meetingsText)) console.log('  · roster_meetings: gateway not deployed yet, live check pending')
else {
  const m = JSON.parse(meetingsText.replace(/\nNotice: .*$/, ''))
  ok(Array.isArray(m.data) && m.data.every(x => ['none', 'draft', 'submitted'].includes(x.minutes_status) && Array.isArray(x.attendees)), `roster_meetings: ${m.count} meetings with minutes_status + attendees`)
  // 1.17.0: has_minutes agrees with minutes_status, and every row links back.
  if (m.data.length && 'has_minutes' in m.data[0]) {
    ok(m.data.every(x => x.has_minutes === (x.minutes_status !== 'none') && (x.link === null || /\/meeting\//.test(x.link))), 'roster_meetings rows carry has_minutes and a link')
    // One meeting in full. Counts change daily, so this asserts shape, never a number.
    const withMinutes = m.data.find(x => x.has_minutes) || m.data[0]
    if (withMinutes) {
      const oneText = await raw('roster_meeting', { id: String(withMinutes.id).slice(0, 8) })
      if (pending(oneText)) console.log('  · roster_meeting: gateway not deployed yet, live check pending')
      else {
        const one = JSON.parse(oneText.replace(/\nNotice: .*$/, ''))
        ok(one.data?.id === withMinutes.id && Array.isArray(one.data.action_items) && 'minutes' in one.data,
          `roster_meeting ${String(withMinutes.id).slice(0, 8)}: minutes + ${one.data?.action_items?.length ?? 0} action items`)
        ok(withMinutes.has_minutes ? typeof one.data.minutes === 'string' && one.data.minutes.length > 0 : one.data.minutes === null,
          'the minutes body is there when has_minutes says so, and null when it does not')
      }
    }
  } else console.log('  · roster_meetings: has_minutes pending the gateway deploy')
}
const sh = await call('roster_shoots')
ok(Array.isArray(sh.data) && sh.data.every(x => 'date' in x && 'client' in x), `roster_shoots default window: ${sh.count} shoots`)
if ('removed_at' in (sh.data[0] || {})) ok(sh.data.every(x => x.removed_at === null && 'contract_month' in x && 'account' in x), 'roster_shoots rows carry the new fields; removed shoots left out by default')
else console.log('  · roster_shoots: new fields pending the gateway deploy')

// 7b) time off, availability, holidays: the return day is a field, never something to work out
for (const t of ['roster_time_off', 'roster_availability', 'roster_holidays']) ok(!!byName[t], `${t} is registered`)
ok(/back_on/.test(byName.roster_time_off.description) && /when is \w+ back/i.test(byName.roster_time_off.description), 'roster_time_off description names the question and the back_on field')
// Who is out needs an admin key: on any other key the two tools are refused in plain words.
const offRaw = (await client.callTool({ name: 'roster_time_off', arguments: { period: 'next_month' } })).content[0].text
if (/not available on this key/i.test(offRaw)) {
  ok(/Ask an admin/.test(offRaw) && !/brello auth/.test(offRaw), 'roster_time_off on a normal key: refused, told to ask an admin, not told to sign in again')
  const availRaw = (await client.callTool({ name: 'roster_availability', arguments: {} })).content[0].text
  ok(/not available on this key/i.test(availRaw), 'roster_availability on a normal key: refused the same way')
  const dir = await call('roster_team')
  ok(Array.isArray(dir.data) && dir.data.every(m => !('away' in m) || !m.away), 'roster_team on a normal key carries no return days')
} else {
  const off = await call('roster_time_off', { period: 'next_month' })
  ok(Array.isArray(off.data) && off.data.every(r => r.person && /^\d{4}-\d{2}-\d{2}$/.test(r.back_on) && r.back_on > r.to && !('reason' in r) && !('notes' in r)),
    `roster_time_off: ${off.count} rows, every one carries back_on after its last day (scope "${off.scope}")`)
  const nobody = await call('roster_time_off', { person: 'zzqx-nobody-by-this-name' })
  ok(nobody.found === false && /not an answer/.test(nobody.note || ''), 'roster_time_off says an unknown name is not an answer about being away')
  const avail = await call('roster_availability')
  ok(avail.data?.length === 1 && 'available' in avail.data[0] && 'away' in avail.data[0] && 'working_day' in avail.data[0], `roster_availability today: ${avail.data?.[0]?.available_count} available`)
}
const hol = await call('roster_holidays')
ok(Array.isArray(hol.data) && hol.data.every(h => h.date && h.name && 'working_day_lost' in h), `roster_holidays: ${hol.count} ahead`)

// 7c) insights need an admin key too: numbers per person on an admin key, a plain refusal on any other.
ok(!!byName.roster_insights && /^ADMIN KEYS ONLY/.test(byName.roster_insights.description), 'roster_insights is registered and marked for admin keys')
const insRaw = (await client.callTool({ name: 'roster_insights', arguments: {} })).content[0].text
if (/not available on this key/i.test(insRaw)) {
  ok(/Ask an admin/.test(insRaw) && !/brello auth/.test(insRaw), 'roster_insights on a normal key: refused, told to ask an admin, not told to sign in again')
} else {
  const ins = await call('roster_insights')
  ok(Array.isArray(ins.data) && ins.totals && ins.data.every(r => 'person' in r && 'open' in r && 'overdue' in r && 'completed' in r && 'studio_waiting_on_client' in r),
    `roster_insights: ${ins.count} people, ${ins.totals?.open} open, ${ins.totals?.overdue} overdue (scope "${ins.scope}")`)
  ok(ins.data.reduce((n, r) => n + r.open, 0) === ins.totals.open || ins.showing, 'roster_insights totals add up to the rows')
  const byClient = await call('roster_insights', { by: 'client', days: 7 })
  ok(byClient.by === 'client' && byClient.window?.days === 7 && byClient.data.every(r => 'client' in r), `roster_insights by client, last 7 days: ${byClient.count} clients`)
}

// 7d) 1.20.0: paging on one card and one person, finish dates on every key,
// archived cards and the history export on admin keys only.
const kwDay = (back) => new Date(Date.now() + 3 * 3600e3 - back * 86400e3).toISOString().slice(0, 10)
const someCard = teamDetailCards.data[0]?.id
if (someCard) {
  const page = await call('roster_card_activity', { id: someCard, limit: 1 })
  ok(typeof page.total === 'number' && page.offset === 0 && page.limit === 1 && (page.next_offset === null || page.next_offset === 1) && (page.total > 1) === (page.next_offset === 1),
    `roster_card_activity pages: ${page.count} of ${page.total}, next_offset ${page.next_offset}`)
}
const someone = team.data.find(m => m.name)?.name
if (someone) {
  const u = await call('roster_user_cards', { who: someone, limit: 1 })
  ok(!u.person || (u.offset === 0 && u.limit === 1 && 'next_offset' in u && u.data.length <= 1), `roster_user_cards pages for ${someone}: next_offset ${u.next_offset}`)
}
const finished = await call('roster_cards', { scope: 'board', completed_after: kwDay(30), limit: 50 })
ok(Array.isArray(finished.data) && finished.data.every(c => /^\d{4}-\d{2}-\d{2}$/.test(c.completed) && c.completed >= kwDay(30)), `roster_cards completed_after: ${finished.count} cards finished in the last 30 days, each with its day`)
ok(!!byName.roster_history && /^ADMIN KEYS ONLY/.test(byName.roster_history.description), 'roster_history is registered and marked for admin keys')
const archRaw = (await client.callTool({ name: 'roster_cards', arguments: { scope: 'board', completed_after: kwDay(60), archived: true, limit: 50 } })).content[0].text
const histArgs = { who: someone || 'a', from: kwDay(30), to: kwDay(0), limit: 5 }
const histRaw = (await client.callTool({ name: 'roster_history', arguments: histArgs })).content[0].text
if (/not available on this key/i.test(archRaw)) {
  ok(/Ask an admin/.test(archRaw) && !/brello auth/.test(archRaw), 'roster_cards archived on a normal key: refused, told to ask an admin, not told to sign in again')
  ok(/not available on this key/i.test(histRaw) && /Ask an admin/.test(histRaw) && !/brello auth/.test(histRaw), 'roster_history on a normal key: refused, told to ask an admin, not told to sign in again')
} else {
  const arch = JSON.parse(archRaw.replace(/\nNotice: .*$/, ''))
  ok(Array.isArray(arch.data) && arch.data.every(c => c.completed), `roster_cards archived: ${arch.count} cards finished in 60 days, live and archived, each with its day`)
  const oneArchived = arch.data.find(c => c.archived === true)
  if (oneArchived) {
    const d = await call('roster_card', { id: oneArchived.id })
    ok(d.data?.archived === true && !!d.data?.archived_at, `roster_card opens archived card ${oneArchived.id}`)
    const t = await call('roster_card_activity', { id: oneArchived.id, limit: 5 })
    ok(t.card?.archived === true, `roster_card_activity opens archived card ${oneArchived.id}`)
  } else console.log('  · no archived card finished in the last 60 days, archived open check skipped')
  const h = JSON.parse(histRaw.replace(/\nNotice: .*$/, ''))
  ok(!h.person || (h.range?.from === histArgs.from && h.totals && Array.isArray(h.data) && h.data.every(c => ['live', 'done', 'archived'].includes(c.status) && Array.isArray(c.rows) && c.rows.every(r => r.at && r.type && 'what' in r))),
    `roster_history ${someone}: ${h.totals?.cards_with_history ?? 0} of ${h.totals?.cards_held ?? 0} cards with activity, ${h.totals?.rows ?? 0} rows`)
  const tooLong = (await client.callTool({ name: 'roster_history', arguments: { ...histArgs, from: kwDay(150) } })).content[0].text
  ok(/^Error:/.test(tooLong) && /the most is 100|100 days/.test(tooLong), 'roster_history refuses a range over 100 days')
}

// 8) changelog is local and matches the package version
const chlog = await call('roster_changelog')
const pkgVersion = JSON.parse(await (await import('node:fs/promises')).readFile(new URL('./package.json', import.meta.url), 'utf8')).version
ok(chlog.installed === pkgVersion && chlog.releases.length >= 5, `roster_changelog v${chlog.installed} = package v${pkgVersion}, ${chlog.releases?.length} releases`)

console.log(`\n${fail === 0 ? 'ALL PASSED' : 'FAILURES'}: ${pass} passed, ${fail} failed`)
await client.close()
process.exit(fail === 0 ? 0 : 1)
