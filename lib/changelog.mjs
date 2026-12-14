import { readFileSync } from 'node:fs'

// Public release notes, newest first. The installed version comes from the
// package so releases without public notes still report their actual version.
export const CHANGELOG = [
  {
    version: '1.21.0', date: '2026-12-14', title: 'The full card brief, attachments and downloads',
    items: [
      'brello card shows the whole description, the full shot brief (idea, captions and the other fields, scenes with every shot line, references and the notes from the shoot) and every attachment with its type, size, who added it and when.',
      'brello card <id> --download <folder> saves every file on the card into that folder. --file "<name>" saves just one. A file already there is kept unless you add --overwrite, and two files with the same name are saved side by side. Links are listed, not downloaded.',
      'brello card --full shows everything even on a very long card.',
      'brello card-activity shows comments in full, and an attachment line names the file.',
      'MCP: roster_card returns brief and attachments, each file with a link that opens it, and takes full. roster_card_activity returns comments in full and takes full.',
    ],
  },
  {
    version: '1.20.0', date: '2026-12-14', title: 'Archived cards, finish dates and a history export (admin keys)',
    items: [
      'Archived cards and the history export need admin access on your key. Ask an admin if you need it. Finish dates, and paging through a card or a person, work on every key.',
      'brello history <name> --from YYYY-MM-DD --to YYYY-MM-DD lists the cards a person holds, live, done and archived, with every comment and move in that range, oldest first. Up to 100 days, 25 cards a page (--limit up to 100, --offset for the next page). --json gives the raw response.',
      'brello cards --completed-after and --completed-before YYYY-MM-DD find cards by the day they were last marked done, and each row shows that day. Cards imported from Trello before June 2026 have no finish date.',
      'brello cards --archived adds archived cards to a finish date search. It needs --completed-after.',
      'brello card and brello card-activity open an archived card by its id on an admin key, and mark it archived.',
      'brello card-activity takes --offset, so a long card reads to the end. brello user takes --limit (up to 1000) and --offset for people with more than 500 cards. Each prints the command for the next page.',
      'When you hit the rate limit, brello says how many seconds to wait.',
      'MCP: roster_history is new. On an admin key, ask Claude "what did Sara work on in November?". roster_cards gains completed_after, completed_before and archived, roster_card_activity gains offset, and roster_user_cards gains limit and offset.',
    ],
  },
  {
    version: '1.19.0', date: '2026-12-10', title: 'Insights: how the work is going (admin keys)',
    items: [
      'Insights need admin access on your key. Ask an admin if you need it.',
      'brello insights shows one row per person on your team: open and overdue cards today, then over the last 30 days how many were finished, how many of those were late, how often a due date slipped and how often a card was sent back.',
      'The same row carries Bricks Studio: submissions sent to the client and still pending, how many the client has not opened, how long the oldest has waited, what is not sent yet, and where changes were asked.',
      'brello insights client gives a row per client and brello insights department a row per department. --days N looks back 1 to 90 days, --board covers the whole board and --department "<name>" picks a department.',
      'Everything is credited to whoever holds the card now, and the totals line sums every row.',
      'MCP: roster_insights is new, on the hosted connector too. On an admin key, ask Claude "who is behind?", "which clients are waiting on us?" or "what is stuck with the client?".',
    ],
  },
  {
    version: '1.18.0', date: '2026-12-08', title: 'Who is out, and the day they are back (admin keys)',
    items: [
      'Who is out and who is in need admin access on your key. Ask an admin if you need it. Holidays work on every key.',
      'brello out shows who is away and the day each person is back at work. brello out Sara, or brello back Sara, answers for one person anywhere in the company.',
      'The return day is worked out for you: the first working day after the time off, with Friday, that person\u2019s own Saturday and the public holidays skipped.',
      'Windows: --today, --tomorrow, --week, --next-week, --month, --next-month, or --from and --to. --department "<name>" picks a department and --company covers everyone.',
      'brello available shows who is in on a day: available, away and back when, on a shoot, in for part of the day, or working remotely. It takes a date, the same windows, and up to 31 days.',
      'brello holidays lists the public holidays on the company calendar.',
      'On an admin key, brello team gains an AWAY column with the return day for anyone on time off today.',
      'MCP: roster_time_off, roster_availability and roster_holidays are new, on the hosted connector too. On an admin key, ask Claude "when is Sara back?", "who is out next week?" or "who is available on Thursday?".',
      'When a newer brello is out, Claude tells you and gives the update command: npm install -g brello.'
    ],
  },
  {
    version: '1.17.0', date: '2026-11-14', title: 'The minutes, where the rest of the work already is',
    items: [
      'brello meeting <meeting-id> reads one meeting the way the Roster holds it: the agenda, the minutes as they were written, and the action items with their owner, due date and the card each one became. The first 8 characters of the id are enough.',
      'brello meetings gains has_minutes and a link straight to the meeting, --limit up to 500, and --since and --until as plain words for --from and --to.',
      'MCP: roster_meeting is new, and roster_meetings carries has_minutes, link and limit. Both reads also reach the hosted connector, so the minutes answer questions in Claude on the phone and the web, not only in the terminal.',
    ],
  },
  {
    version: '1.16.0', date: '2026-11-11', title: 'One card\u2019s whole story, and a department filter',
    items: [
      'brello card-activity <card-id> puts one card\u2019s comments and its activity trail in one feed, newest first. --include comments or --include activity keeps one kind, and --limit takes up to 400.',
      'brello comments and brello activity now work board wide instead of coming back empty, and both take --limit (200 comments, 300 events).',
      '--department "<name>" narrows a read to one department, or to a whole family: --department "Video Post Production" covers Video Edit, Reel Video Edit and Motion. It works on stats, workload, overdue, comments, activity, card-activity, search, cards, stages, due, done, blocked, recent, now, client, clients and studio.',
      'brello studio plan <id> leaves the edit trail and the version history out by default and says so, so a plan reads in a fraction of the size. --include activity,history (or --include all) brings them back, with --limit <n> for how many rows.',
      'MCP: roster_card_activity is new, roster_studio_plan takes include and limit, and the roster_* team reads take department.',
    ],
  },
  {
    version: '1.15.2', date: '2026-11-04', title: 'Key help matches brello auth',
    items: [
      'Key and Studio help now say what happens today: run brello auth, an admin approves, and Studio permissions come with that approval.',
      'An expired or refused key now points you to brello auth, which reconnects or renews with the same access.',
    ],
  },
  {
    version: '1.15.1', date: '2026-11-04', title: 'Request access, approved once',
    items: [
      'brello auth: sign in with your Bricks Google account and press Request access. An admin approves it and picks what your terminal can do. The terminal says Waiting for an admin to approve until then.',
      'Approved once. After that your terminal reconnects on its own: brello auth on a new computer, or after the key runs out, connects with the same access and no new request.',
      'A key from an admin still works at the brello auth prompt, or pbpaste | brello login.',
    ],
  },
  {
    version: '1.15.0', date: '2026-11-04', title: 'Sign in with Google',
    items: [
      'brello auth: press Enter, sign in with your Bricks Google account in the browser and ask Yousef. Once he approves, your terminal is connected by itself. Nobody sees or copies a key.',
      'The terminal shows a code to match on the page, waits while Yousef decides, and prints his note if he says no. Closed it? Run brello auth again within 24 hours of the approval.',
      'A key Yousef gives you by hand still works: type it at the brello auth prompt, or pbpaste | brello login.',
    ],
  },
  {
    version: '1.14.1', date: '2026-11-04', title: 'Ask for a key at Connect',
    items: [
      'Anyone on the Bricks team signed in to Roster can ask for a key at roster.bricks.com.kw/connect. Yousef approves it and picks your team or the whole board, for up to 90 days, and you reveal it there once.',
      'brello help keys, brello auth help, brello docs, the MCP roster_docs guide and the README say so.',
    ],
  },
  {
    version: '1.14.0', date: '2026-10-28', title: 'Bricks Studio from the same key',
    items: [
      'brello studio submissions lists Studio submissions with client and internal status, filtered by text, --client, --status, --type and --mine, with --limit and --offset for paging.',
      'brello studio submission <id> shows every version with its files and their preview and download links.',
      'brello studio comments <id> lists the review comments, and --csv prints them as a spreadsheet you can save with > comments.csv.',
      'brello studio comment <id> "<text>" adds a team comment, pinned to a moment with --at 0:42, a version with --version or a file with --file. The client never sees team comments.',
      'brello studio upload <id> <files> adds a new version from images or a video. It starts hidden from the client, and --label with --option-of adds it as an option.',
      'brello studio status <id> approve, changes or clear sets the internal review status, with an optional --note.',
      'brello studio plans and brello studio plan <id> read Creative Plans, and plan <id> --set changes the name, status, shoot date, shoot location, shoot duration or client brief.',
      'brello studio clients and brello studio items <client> list Studio clients and their items catalog, and brello studio whoami shows who Studio sees for your key.',
      'Reads work on every key. Comments, uploads, status changes and plan changes need the matching Studio permission on your key, which you ask for on the Connect page.',
      'Sending to a client, share links, client approval and delete stay in Studio.',
      'brello studio with a filter, like brello studio reel, is still the Roster review feed.',
      'MCP: studio_whoami, studio_submissions, studio_submission, studio_comments, studio_comment, studio_upload, studio_status, studio_plans, studio_plan, studio_plan_edit, studio_clients and studio_client_items are new.',
    ],
  },
  {
    version: '1.13.0', date: '2026-10-10', title: 'Models count and more shoot detail',
    items: [
      'brello shoots shows MODELS (how many models a shoot needs, ✓ when arranged). --json adds the shoot code, session (2 of 4), scope, outputs with quantities, prep checklist, drone pilot, production assistant, end and reel times, completed and the JIDA project id.',
      'Money and HR stay private: invoices, budget approval links and time off are no longer returned to shared keys, and the leaves command is gone.',
    ],
  },
  {
    version: '1.12.0', date: '2026-10-10', title: 'Every card, paging and new-card filter',
    items: [
      'Cards created after the first 1,000 on the board were missing from every answer, and brello card could not find them. The gateway now reads the whole board.',
      'brello cards takes --limit (up to 1000 a page, default 200) and --offset; the response carries next_offset while more remain. Claude gets limit and offset on roster_cards.',
      'brello cards --created-after / --created-before YYYY-MM-DD pulls only cards made in that range (Kuwait days).',
    ],
  },
  {
    version: '1.11.1', date: '2026-10-10', title: 'Higher daily limit',
    items: [
      'Self-service keys now allow 5,000 requests a rolling day (was 3,000). The 60 a minute limit is the same.',
    ],
  },
  {
    version: '1.11.0', date: '2026-10-10', title: 'Meetings, clients, shoot ranges, readiness, scope and JSON output',
    items: [
      'brello meetings lists meetings with owner, attendees and minutes status (none, draft or submitted), filtered by --from/--to, --client and --owner',
      'brello shoots takes --from and --to (YYYY-MM-DD), --client, --type, --status and --include-removed; each shoot now has its id, client id, account, contract month, Extended flag, timestamps and, when removed, when and why',
      'brello cards --history adds each card’s stage history; brello stage-stats takes --department and --client',
      '--json output piped to another program (jq, a script, a dashboard) is no longer cut off at 64 KB',
      'brello clients [name] lists clients with Instagram handle, logo and open cards (--all adds archived clients); card results that name a client carry client_logo_url and instagram_handle, and team and user carry avatar_url',
      'Once a day at most, brello tells you in the terminal when a newer version is out (never with --json, never in Claude)',
      'Add --json to any command for machine output: the raw JSON response with no banner and no colour; errors print as JSON with exit code 1',
      'brello readiness lists every shoot in the next 7 days and what is still missing: plan, budget, models, props and call time',
      'brello readiness --days 5 changes the window (up to 31 days); --json prints the full detail with each status and the plan and approval links',
      'A 9:00 AM start counts as missing until someone confirms the call time',
      'brello shoots shows a readiness line for each shoot',
      'brello scope "<client>" --month YYYY-MM shows one client in one month: what the contract sold against what was shot, delivered and approved, one block per live contract',
      'MCP: roster_meetings, roster_clients, roster_readiness (optional days window) and roster_scope (client, month) are new; roster_shoots, roster_cards (history) and roster_stage_stats (department, client) take the same filters',
    ],
  },
  {
    version: '1.10.1', date: '2026-10-08', title: 'Reasons for moves and due dates',
    items: [
      'brello move, brello due and brello assign take --reason "<why>", recorded on the card',
      'MCP: roster_move, roster_set_due and roster_assign take an optional reason',
      'Refused changes now show the full explanation and code (for example REASON_REQUIRED) instead of the bare code',
    ],
  },
  {
    version: '1.10.0', date: '2026-10-07', title: 'Developer hub and key help',
    items: [
      'brello docs prints the developer hub and My keys links, with no sign-in required',
      'brello help keys explains invitations, approval, reveal, permissions, limits, renewal and recovery',
      'MCP: roster_docs gives Claude the same developer links and key guidance without an API call',
      'README and help now distinguish self-service limits and approved actions from administrator-issued keys',
      'Developer hub: searchable CLI/MCP reference, setup guides, workflows and troubleshooting, reachable from the Roster and Brello menus',
    ],
  },
  {
    version: '1.9.0', date: '2026-10-07', title: 'Self-service keys',
    items: [
      'Keys now come from roster.bricks.com.kw/connect. Sign in with brello auth (masked prompt), or pipe it in: pbpaste | brello login',
      'brello login no longer takes the key as an argument, so it never lands in your shell history or the process list',
      '~/.roster is locked to your user (0700) and the key file to 0600, tightened automatically if an older install left them open',
      'Old style keys get a one-line hint to grab a new key',
      'Clear messages when a key is expired, revoked, paused or rate limited, in the terminal and in Claude',
      'Server notices (like a key expiring soon) print after your results; MCP tools add them as a final Notice line',
      'Claude Code setup is one line: claude mcp add brello -- brello-mcp',
    ],
  },
  {
    version: '1.8.0', date: '2026-08-09', title: 'Studio + connected card context',
    items: [
      'studio [filter] — the Bricks Studio review feed replaces the retired Markup.io command',
      'Studio rows include the Brello card/client, status, version, comments, qualifying client-view receipt, and open/share links',
      'card detail now includes Salesforce opportunity + invoice, Studio submissions, WhatsApp/email send receipt, client viewed time, Slack thread, deliverable sizes, approved EN/AR copy, and request outcome',
      'MCP: roster_studio replaces roster_markup; roster_card returns the same connected context',
    ],
  },
  {
    version: '1.7.0', date: '2026-07-21', title: 'Create cards',
    items: [
      'create "<title>" — mint a brand-new card on the board, no clicking required',
      'Flags: --assignee <name|id>, --due YYYY-MM-DD, --client "<tag>", --dept <department>, --priority <top|high|medium|low>, --list "<stage>", --desc "<brief>" — only the title is required',
      'The card lands in the board’s first list unless you name one; every field is validated (unknown client/department/list is rejected)',
      'MCP: roster_create — so Claude can act on "make a task for Abrar to do the Spirit Felice Bahrain artwork, due tomorrow"',
    ],
  },
  {
    version: '1.6.0', date: '2026-07-15', title: 'Act on cards — write commands',
    items: [
      'comment <card> <text> — add a comment to a card',
      'move <card> <list> — move a card to another list',
      'due <card> <date|clear> — set or clear a card’s due date · done <card> [--undo] — mark a card done or reopen it',
      'priority <card> <top|high|medium|low|none> — set or clear priority · assign <card> <name|none> — assign or unassign',
      'rename <card> <name> · describe <card> <text> · archive <card> [--restore]',
      'Every write takes a card id OR an exact card name; MCP: roster_comment, roster_move, roster_set_due, roster_mark_done, roster_set_priority, roster_assign, roster_rename, roster_describe, roster_archive',
    ],
  },
  {
    version: '1.5.0', date: '2026-07-11', title: 'Dwell, stage history + stage stats',
    items: [
      'Every card row (cards, stage_cards, overdue) now shows how long it has sat in its current stage: stage_entered_at, time_in_stage_hours, age ("3d 2h") — dwell_basis "created_at" marks cards whose history predates move-logging (2026-06-06), so the number is a floor',
      'card detail: stage_history[] — every stage with enter/exit times, dwell hours and who moved it; plus reopen_count and backward_moves',
      'card detail: effort as data — actual_hours + effort_by_person + effort_last_synced_at, parsed from the time-tracking records',
      'NEW stage-stats (MCP: roster_stage_stats) — per-stage history: cards ever entered, median/p90 dwell, skip-rate. The "is this column even used?" answer',
    ],
  },
  {
    version: '1.4.0', date: '2026-07-11', title: 'Changelog',
    items: [
      'brello changelog — this list, right in your terminal',
      'MCP: roster_changelog tool, so Claude can answer "what changed?"',
    ],
  },
  {
    version: '1.3.0', date: '2026-07-11', title: 'Whole-board scope + short tokens',
    items: [
      'scope "team" | "board" on stages, search, workload, overdue and stats — board mode sees every team\'s cards plus unassigned ones',
      'NEW roster_cards / roster_stage_cards — enumerate every card in a stage or across the board; assignee "none" finds unassigned cards',
      'CLI: --board and --unassigned flags, e.g.  brello cards "Ready for Sprint" --board',
      'Every response now says exactly what was counted (scope + filter fields)',
      'stats board mode reports people_with_cards + unassigned_cards; team lists itself as the company directory with your_team fields',
      'Short password-style brl_ tokens — paste into brello auth like a password',
      'npm test — a 22-check acceptance suite driving the real MCP against the live API',
    ],
  },
  {
    version: '1.2.1', date: '2026-06-29', title: 'Card polish',
    items: ['Card view: location is a clickable Google Maps link'],
  },
  {
    version: '1.2.0', date: '2026-06-29', title: 'Six new commands',
    items: [
      'client "<name>" — client dossier: totals, who is on it, every card',
      'due [days] / done [days] — due soon and recently completed',
      'blocked — explicit blockers or overdue 3+ days',
      'recent [n] — recently touched cards · now — live pulse in one feed',
      'brello help <command> — per-command detail with column legends',
    ],
  },
  {
    version: '1.1.0', date: '2026-06-29', title: 'Markup + behaviour timeline',
    items: [
      'markup [filter] — Markup.io review feed with open comment-thread counts',
      'user/card views show started → ended → done timeline and cycle time',
    ],
  },
  {
    version: '1.0.3', date: '2026-06-29', title: 'People history',
    items: ['user <name> — one person\'s whole card history (live + archived) with a dossier header'],
  },
  {
    version: '1.0.2', date: '2026-06-28', title: 'Brello rebrand',
    items: [
      'Primary command is brello (roster still works as an alias)',
      'Grouped help, install theatre, terminal styling',
    ],
  },
  {
    version: '1.0.0', date: '2026-06-28', title: 'First release',
    items: [
      'brello auth sign-in, then: stats, team, overdue, workload, active, leaves, comments, reactions, activity, search, card, stages, departments, shoots',
      'MCP server (brello-mcp) exposing everything to Claude as roster_* tools',
    ],
  },
]

export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
