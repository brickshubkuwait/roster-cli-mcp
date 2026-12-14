# Commands

The [Developer hub](https://roster.bricks.com.kw/developers#reference) has the searchable CLI and MCP reference. Run `brello docs` for links, or `brello help keys` for key setup and recovery.

What each command returns.

| Command | Returns |
|---|---|
| `stats` | Team size, and counts of open / done / overdue cards, plus how many people are tracking time right now. |
| `team` | Your team members — name, role, and whether they're tracking. On an admin key, `away` reads `back 2026-12-13` for anyone on time off today. |
| `out` · `back "<name>"` | Admin keys. Who is away and the day they are back at work. See [Time off](#time-off). |
| `available [date]` | Admin keys. Who is in on a day. See [Time off](#time-off). |
| `holidays` | Public holidays: date, day, name, how far away, and whether a working day is lost. |
| `insights [client\|department]` | Admin keys. How the work is going, as numbers per person, client or department. See [Insights](#insights). |
| `history <name> --from YYYY-MM-DD --to YYYY-MM-DD` | Admin keys. One person's cards with every comment and move in a date range. See [History](#history). |
| `overdue` | Cards past their due date and not done — card, client, assignee, due date. |
| `workload` | Open + overdue card counts per person, so you can see who's buried. |
| `active` | Who is tracking time right now, and on which card (live Hubstaff). |
| `comments` | Recent comments on your team's cards — card, author, comment, date. `--limit` takes up to 200. |
| `reactions` | Recent emoji reactions on your team's cards — card, who, emoji, date. |
| `activity` | Card history — who moved a card (stage→stage), commented, split, reassigned, or edited it, and when. `--limit` takes up to 300 events. |
| `card-activity <id>` | ONE card's comments and its activity trail merged into one feed, newest first: `at`, `type` (`comment`, `comment_logged` or `activity`), `by`, `what`, plus the card it belongs to. Comments come in full with their line breaks (over 4,000 characters a row is cut with `truncated: true`), and an attachment row names the file (`added an attachment: 1.mp4`). `--include comments` or `--include activity` keeps one kind; `--limit` takes up to 400 (default 80). The response carries `total`, `offset`, `limit` and `next_offset` (null when done); `--offset N` reads the next page. On an admin key this also opens an archived card, and the card carries `archived: true`. |
| `search "<text>"` | Cards whose title or client matches the text. |
| `user <name>` | Everything for one person: every card, live and archived, with open/done/archived totals. 500 cards a page: `--limit` up to 1000, and `--offset N` while `next_offset` is set. |
| `card <id>` | Full card detail: the whole description, stage, priority, assignee, collaborators, subtasks, split task, linked cards, due. `brief` is the full Studio shot brief (idea, fields such as captions and script, scenes with every shot line, reference video and references, the plan, and the notes from the shoot). `attachments` lists every file and link with `name`, `kind`, `mime`, `size`, `uploaded_by`, `uploaded_at` and `url`; a file `url` opens the file directly and does not expire (`url_expires: null`). Very long fields are cut only with a marker (`description_truncated`, `attachments_truncated`); `--full` returns everything. `--download <folder>` saves every file on the card, `--file "<name>"` just one, and `--overwrite` replaces a file already there. On an admin key this also opens an archived card, with `archived: true` and `archived_at`. When an admin has given your key access to cards outside your team, it opens any card on the board. |
| `scope "<client>" --month YYYY-MM` | One client in one month, one block per contract live in that month: contracted (Salesforce quote), shot (completed shoot days and their outputs), delivered (cards sent to the client or completed) and approved (client approvals in Bricks Studio), by type: sessions, photos, videos, reels, stories, artworks, animations. Special requests come with what was asked for, never an amount. Unknown numbers print `?` (`null` in `--json`) with a note. See [Scope](#scope). |
| `stages` | The board's workflow stages (lists) with your team's open card count in each. |
| `departments` | The roster's departments and their headcount. |
| `cards ["<stage>"]` | Every card in a stage or matching the filters: id, title, client, assignee, stage, department, due, dwell. `--history` adds `history`: each stage the card passed through as `stage`, `entered_at`, `exited_at` (null while it is still there). `--completed-after` / `--completed-before YYYY-MM-DD` find cards by the Kuwait day they were last marked done, and each row carries `completed`; cards imported from Trello before June 2026 have no finish date. `--archived` adds archived cards (rows carry `archived: true`); it needs `--completed-after` and admin access on your key. |
| `stage-stats` | Per stage over the board's history: cards entered, median and p90 dwell hours, skip rate. `--department "<name>"` and `--client "<name>"` narrow it to matching cards. |
| `shoots` | The whole shoot schedule, company-wide, each shoot with a readiness line. Without dates: the last 7 days onward. See [Shoots](#shoots). |
| `meetings` | Meetings with owner, attendees and minutes status. See [Meetings](#meetings). |
| `meeting <id>` | One meeting with the minutes as they were written, and its action items. See [Meetings](#meetings). |
| `clients ["<name>"]` | The client directory. See [Clients](#clients). |
| `readiness` | Shoots in the next `days` (default 7, up to 31) with what is still missing: plan, budget, models, props, call time. |

`--department "<name>"` narrows a read to one department (`Video Edit`) or a whole family (`Video Post Production` = Video Edit + Reel Video Edit + Motion). It works on `stats`, `workload`, `overdue`, `comments`, `activity`, `card-activity`, `search`, `cards`, `stages`, `due`, `done`, `blocked`, `recent`, `now`, `client`, `clients`, `studio` and `stage-stats`. An unknown name comes back with the list of names the roster knows.

CLI and MCP share the same per-key budget. Keys see your team’s cards, or the whole board when the key has it. Write actions need approval, assignments stay within your team, and archive is unavailable. Self-service responses omit share/open URLs, invoice details and delivery recipients.

Add `--json` to any command for machine output: the raw JSON response on stdout, with no banner and no colour. Errors print as `{"ok": false, "error": "...", "code": ..., "status": ...}` with exit code 1.

## Shoots

`brello shoots [--from YYYY-MM-DD --to YYYY-MM-DD] [--client "<name>"] [--type "<type>"] [--status <status>] [--include-removed]`

`--from` and `--to` go together and are inclusive (up to 400 days, first 1000 shoots). `--client` matches part of the name; `--type` and `--status` match the whole value, any case. Removed shoots are left out unless you pass `--include-removed`. Claude uses `roster_shoots` with the same names (`include_removed: true`).

| Field | What it is |
|---|---|
| `id` · `client_id` | The shoot and its client |
| `date` · `time` | Shoot day and start time |
| `client` · `type` · `status` · `location` | As on the roster |
| `crew` | Creatives, photographers, videographers and reels crew |
| `account` | The account owner, listed apart from the crew |
| `contract_month` | The contract month the shoot counts toward |
| `extended` | true for an Extended Session |
| `created_at` · `updated_at` | When the shoot was booked and last changed |
| `removed_at` · `removed_reason` | When it was removed and the reason given (reasons are recorded from 10 Oct 2026) |
| `readiness` · `checklist` | What is still missing before the day, and each item's status: plan, budget, models, props, call time (null for non-shoot activities) |

## Insights

`insights` needs admin access on your key. Ask an admin if you need it.

```bash
brello insights                     # one row per person on your team, last 30 days
brello insights client --board      # one row per client, the whole board
brello insights department --days 7 # one row per department, last 7 days
brello insights --department "Video Post Production"
```

Claude uses `roster_insights`.

| Field | Meaning |
|---|---|
| `person` · `client` · `department` | The row, picked with `by` |
| `open` | Live cards that are not done |
| `overdue` · `oldest_overdue_days` | Open cards past their due date today, and how late the oldest one is |
| `completed` · `completed_late` | Cards marked done in the window that are still done, and how many of those were done after the due date |
| `slips` | Times a missed due date was pushed later, in the window |
| `sent_back` | Times a card was sent back a stage, in the window |
| `studio_waiting_on_client` · `studio_waiting_oldest_days` | Open Studio submissions sent to the client and still pending, and the days since the oldest was sent |
| `studio_not_opened_by_client` | Of those, the client has not opened the link |
| `studio_not_sent_yet` | Open Studio submissions pending and not sent to the client |
| `studio_revision_requested` · `studio_internal_changes_requested` | Open Studio submissions where the client, or the internal review, asked for changes |
| `totals` | The same numbers summed over every row |
| `window` | `days`, `from` and `to` for the numbers that look back (default 30 days, up to 90) |

Everything is credited to whoever holds the card now: a card that changed hands counts for its current assignee, client and department. Rows are sorted worst overdue first, 60 at a time (`--limit` up to 300).

## History

`history` needs admin access on your key. Ask an admin if you need it.

```bash
brello history Sara --from 2026-11-01 --to 2026-11-30
brello history Sara --from 2026-11-01 --to 2026-11-30 --offset 25
brello history Sara --from 2026-11-01 --to 2026-11-30 --json
```

The cards the person holds now, live, done and archived, that had a comment or a move in the range, newest activity first. Each card lists its rows oldest first. `--from` and `--to` are both required, up to 100 days. 25 cards a page: `--limit` up to 100, and `--offset N` while `next_offset` is set. Claude uses `roster_history`.

| Field | Meaning |
|---|---|
| `person` | `name`, `department`, `role` |
| `range` | `from` and `to`, Kuwait days |
| `totals` | `cards_held` (every card the person holds), `cards_with_history` (those with a row in the range), `rows` |
| `data[].status` | `live`, `done` or `archived` |
| `data[].completed_in_range` | When the card was marked done inside the range, else null |
| `data[].rows` | `at`, `type` (`comment`, `comment_logged` or `activity`), `by`, `what`, oldest first. A card with more than 300 rows also carries `rows_shown` and `more`; `brello card-activity <card>` reads the rest |

Everything is credited to whoever holds the card now.

## Time off

`out`, `back` and `available` need admin access on your key. Ask an admin if you need it. `holidays` works on every key.

```bash
brello back Sara                    # one person, anywhere in the company
brello out                          # your team, today and the next 30 days
brello out --next-week --company    # everyone away next week
brello out --from 2026-12-20 --to 2027-01-05 --department "Video Edit"
brello available 2026-12-14         # who is in that day
brello available --next-week        # one row per day, up to 31 days
brello holidays
```

Claude uses `roster_time_off`, `roster_availability` and `roster_holidays`.

| Field | Meaning |
|---|---|
| `person` · `department` | Who |
| `status` | `away now`, `upcoming` or `back` |
| `from` · `to` | First and last day away |
| `days_off` | Working days inside the time off |
| `back_on` · `back_day` · `back_in` | The first working day after it, as a date, as `Sun 13 Dec 2026`, and as `in 6 days` |

- **Quote `back_on`. Never add a day to `to`.** The return day skips Friday, that person's own Saturday when they do not work it, and public holidays.
- Windows: `--today`, `--tomorrow`, `--week`, `--next-week`, `--month`, `--next-month`, or `--from` and `--to`. Weeks run Saturday to Friday.
- Without a name it covers your team. `--department "<name>"` picks one department and `--company` covers everyone.
- A name is looked up across the company. `found: false` means the name matched nobody the key covers. It is not an answer about whether they are away.
- `part_day` lists late starts and early finishes, `working_remotely` lists people working from home. Neither counts as away.
- `available` returns one row per day: `working_day`, `holiday`, `available`, `away` (each with `back_on`), `on_shoot`, `part_day`, `working_remotely`, `day_off`. Available means expected at work and not on a shoot.

## Meetings

`brello meetings [--from YYYY-MM-DD --to YYYY-MM-DD] [--client "<name>"] [--owner "<name>"] [--limit n] [--board]`

Without dates: 7 days back to 60 days ahead. `--since` and `--until` say the same thing as `--from` and `--to`. `--limit` takes up to 500. Shows meetings your team organises or attends; `--board` shows every meeting when your key has the whole board. Claude uses `roster_meetings`.

| Field | What it is |
|---|---|
| `id` · `client` · `client_id` · `title` · `kind` · `status` | The meeting |
| `start` · `end` | Kuwait time, ISO format |
| `owner` | The organiser |
| `attendees` | `name`, `email`, `internal` (a Bricks person) and `response` |
| `online` · `location_mode` | Online, at Bricks, elsewhere or by phone |
| `minutes_status` · `has_minutes` | `none` (no minutes), `draft` (written, not submitted) or `submitted`, and the plain boolean behind it |
| `minutes_submitted_at` · `minutes_by` | When the minutes were submitted and who wrote them |
| `gemini_notes_url` | The calendar event link, where Gemini notes attach. The Roster does not store Gemini notes. |
| `link` | The meeting's page in the Roster |

### One meeting, with the minutes

`brello meeting <id> [--board]`

`meetings` says *which* meetings have minutes; `meeting` says *what they say*. The id or its first 8 characters works. Claude uses `roster_meeting`. A meeting outside your scope answers with no data and a note, the same way `card` does.

| Field | What it is |
|---|---|
| everything above | The same meeting row |
| `agenda` · `location` | What the meeting was called for, and where |
| `minutes` | The minutes body exactly as it was written, `null` when there are none |
| `minutes_updated_at` | When they were last edited |
| `action_items` | `id`, `text`, `owner`, `due`, `done`, `done_at` and `card` (the first 8 characters of the Brello card it became), in the order they were written |
| `action_items_open` | How many are still open |
| `cards` | The Brello cards linked to the meeting |

People you cannot see are taken out of the notes and the action items, the same redaction `comments` uses.

## Clients

`brello clients ["<name>"] [--all] [--board]`

Active clients by default; `--all` adds archived ones. The table shows name, handle, open cards and whether there is a logo; `--json` returns every field. Claude uses `roster_clients`.

| Field | What it is |
|---|---|
| `id` · `name` · `industry` · `is_active` | The client |
| `logo_url` · `instagram_handle` | The client's Instagram picture and handle, null when not set |
| `accounts` | The account people on the client |
| `open_cards` | Open cards for the client in your team (`--board`: the whole board) |

Card results that name a client (`cards`, `card`, `client`, `search`, `overdue`, `due`, `done`, `blocked`, `recent`, `studio`, `activity`, `comments`, `reactions`, `now`) also carry `client_logo_url` and `instagram_handle`. `team` and `user` carry `avatar_url` for each person. See them with `--json`.

## Card fields

`card <id>` returns every field set on the card (empty ones are left out):

| Field | What it is |
|---|---|
| `card` | The card title |
| `client` | Client the work is for |
| `stage` | Which board column it's sitting in right now |
| `department` | The card's department tag |
| `priority` | low / medium / high |
| `assignee` | Who owns it |
| `collaborators` | Everyone else working on it |
| `due` · `done` | Due date, and whether it's complete |
| `delivery month` | Target delivery month |
| `occasion` | Campaign / occasion tag |
| `location` | Shoot or work location |
| `subtasks` | Checklist progress (done / total) and each item |
| `split` | If the task is split, who the second half is on (+ note) |
| `connected` | Linked / split-off cards |
| `description` | The full brief |
| `created` | When the card was first made |
| `last activity` | The most recent change to it |

```text
$ brello card 1c11685c
card:           WOW Caterers | JUN Video 2
client:         WOW Caterers
stage:          In Progress
department:     Reel Video Edit
priority:       high
assignee:       Joshin Samuel
collaborators:  Mahmoud Hesham, Krishna Gaikwad
due:            Jun 28        done: no
subtasks:       2/3 — ✓ Script  ✓ Rough cut  • Color grade
split:          yes → Mahmoud Hesham
description:    BTS edit, keep it real, music carries the brand…
created:        Jun 05        last activity: Jun 18
```

## Scope

`brello scope "<client>" --month YYYY-MM` (MCP `roster_scope`). The month defaults to the current one. `--json` prints the gateway response as is.

| Field | What it is |
|---|---|
| `opportunity_id` | The Salesforce opportunity on the contract |
| `contract_type` | `retainer` or `project` (`sealed` is not a contract type in Roster, so it never appears) |
| `period` | Retainer: the billing cycle that covers the month (a bi-monthly July invoice covers July and August), else the calendar month. Project: the whole project, start to end. |
| `deliverables[]` | `{ type, contracted, shot, delivered, approved, delivered_cards, approved_cards }` |
| `extras[]` | `{ special_request_id, what, status, value }` from the Special Requests board. `value` is the requested quantities, e.g. `{ "videos": 2 }`; a production budget has no value |
| `notes[]` | Why any number is unknown, and what the period means for that contract |

- **contracted** is the accepted (or newest) Salesforce quote. Sessions are the contract's sessions per month for a retainer, the shoot days on the quote for a project.
- **shot** counts completed shoot days (not planning days) on that contract in the period, and the photos, videos and other outputs each day declared.
- **delivered** counts cards on the opportunity that reached Sent to Client or Completed. Photos, artworks and stories use the card's unit count; one video or reel card is one piece.
- **approved** counts those cards the client approved in Bricks Studio. Approvals given outside Studio are not recorded.
- **null / `?`** means unknown, never zero: no line items synced, a shot day that declared no outputs, or a card with no unit count. The note gives what is known.

A team key reads a client only when that client has cards on its team. People are never named in this response.

## Studio

Bricks Studio from the same key. Studio answers as your own Studio login. Ids can be the first 8 characters. Add `--json` for Studio's raw response.

```text
brello studio submissions ["<filter>"] [--client "<name>"] [--status <s>] [--type <t>] [--mine] [--limit n] [--offset n]
brello studio submission <id>
brello studio comments <id> [--csv] [--version n]
brello studio comment <id> "<text>" [--at 0:42] [--version n] [--file <fileId>]
brello studio upload <id> <file...> [--label "<option label>"] [--option-of <versionId>]
brello studio status <id> <approve|changes|clear> [--note "<text>"] [--version-id <id>]
brello studio plans ["<filter>"] [--client "<name>"] [--status DRAFT|READY] [--mine] [--limit n] [--offset n]
brello studio plan <id> [--include activity,history|all|none] [--limit n]
brello studio plan <id> --set field=value ...
brello studio clients ["<filter>"] [--all]
brello studio items <client id or name> ["<filter>"] [--plans]
brello studio whoami
```

- `submissions` lists submissions, newest first, 50 a page (`--limit` up to 200, `--offset` while `next_offset` is set). `--status` takes PENDING, APPROVED or REVISION_REQUESTED for the client status, NONE or CHANGES_REQUESTED for the internal review. Claude uses `studio_submissions`.
- `submission <id>` returns one submission with every version, its files and signed links: `preview` and `poster` last 12 hours, `download` 1 hour. Claude uses `studio_submission`.
- `comments <id>` returns the review comments, oldest first; `--csv` prints them as CSV with nothing else on stdout. Claude uses `studio_comments`.
- `comment <id> "<text>"` adds a team comment, never visible to the client. `--at` takes `0:42`, `1:02:05` or seconds. Claude uses `studio_comment`.
- `upload <id> <file...>` adds a new version: images go up to 30 files and 60 MB each, videos up to 2 GB, never both in one call. The version starts hidden from the client. Claude uses `studio_upload`.
- `status <id> <approve|changes|clear>` sets the internal review status only; the client's verdict is never set here. Claude uses `studio_status`.
- `plans` lists Creative Plans, most recently changed first. Claude uses `studio_plans`.
- `plan <id>` leaves the edit trail and the version history out by default: the response names them in `omitted` with `activityCount` and `historyCount` and says how to ask. `--include activity,history` (or `--include all`) adds them, and `--limit n` sets how many rows each one returns instead of the newest 100. `--include` and `--limit` read a plan; they do not go with `--set`.
- `plan <id>` returns one plan and `editable`, the fields `--set` can change: `name`, `status` (DRAFT or READY), `shootDate`, `shootLocation`, `shootDuration`, `clientBrief`. An empty value clears a text field. Claude uses `studio_plan` to read and `studio_plan_edit` to change.
- `clients` lists Studio clients, active only unless `--all`. Claude uses `studio_clients`.
- `items <client>` lists a client's items catalog; `--plans` adds items named on the client's plans. Claude uses `studio_client_items`.
- `whoami` shows your Studio account, access, and the Studio permissions on your key. Claude uses `studio_whoami`.

Reads work on every key. Comments, uploads, status changes and plan changes need the matching Studio permission on your key (`studio_comment`, `studio_upload`, `studio_status`, `studio_plan`), which an admin grants when approving your `brello auth` request. Sending to a client, share links, client approval and delete stay in Studio. `brello studio` with a filter (`brello studio reel`) is still the Roster review feed.

Submission fields (`submissions`, `submission`):

| Field | What it is |
|---|---|
| `id` · `title` · `type` | The submission; type is VIDEO, CAROUSEL, STORY, ARTWORK, HIGHLIGHT, PRESENTATION, PRESET or OTHER |
| `status` | The client status: PENDING, APPROVED or REVISION_REQUESTED |
| `internalStatus` | The team's internal review: NONE, APPROVED or CHANGES_REQUESTED |
| `client` · `clientId` · `owner` | The client and who uploaded it |
| `versions` · `comments` | Counts in the list; `submission` returns every version |
| `latest` | The newest version in the list: `number`, `label`, `status`, `internalStatus`, `hiddenFromClient`, `optionLabel` |
| `versions[].files[]` | `id`, `fileName`, `mimeType`, `fileSize`, `width`, `height`, `preview`, `poster`, `download` |
| `url` | The submission in Studio |

Comment fields (`comments`; the CSV has the same columns):

| Field | What it is |
|---|---|
| `createdAt` | When it was posted |
| `version` · `versionLabel` | The version it is on |
| `author` · `type` | Who wrote it, and `team` or `client` |
| `timecode` · `seconds` | The moment in a video, when pinned |
| `file` | The file it is on, when pinned to one |
| `body` · `resolved` | The comment and whether it is resolved |

Plan fields (`plans`):

| Field | What it is |
|---|---|
| `id` · `name` · `status` · `kind` | The plan; status is DRAFT or READY |
| `client` · `clientId` · `owner` | The client and the plan owner |
| `shootDate` · `shootLocation` · `shootDuration` | The shoot as written on the plan |
| `shoot` | The linked Roster shoot: `id`, `date` |
| `submissions` · `childPlans` | Linked submissions and child plans |
| `url` | The plan in Studio |

## Limits & pagination

| | |
|---|---|
| Self-service requests | 60 / minute + 5,000 / rolling day per key |
| Administrator-issued requests | 180 / minute per key |
| `search` | up to 50 cards |
| `comments`, `reactions` | latest 40 |
| `overdue`, `workload` | all matching |

## Examples

```text
$ brello stats
team size: 7
open: 24   done: 37   overdue: 5
active now: 2

$ brello overdue
CARD            CLIENT    ASSIGNEE        DUE
JUN Reel 1      —         Mahmoud Hesham  Jun 23
Video Prod 03   Deboned   Thahir Jabbar   Jun 25

$ brello workload
PERSON           OPEN  OVERDUE
Mahmoud Hesham   8     3
Joshin Samuel    4     1
```
