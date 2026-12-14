// brello card <id> --download <dir> [--file <name>] [--overwrite]
// Saves a card's attachments to a folder. Pure helpers first (tested offline),
// then the one function that touches the network and the disk.
//
// Safety:
//   • A file name comes from whoever attached the file, so it is never used as
//     a path: separators, "..", control characters and leading dots are taken
//     out, and the final path is checked to sit inside the chosen folder.
//   • An existing file is never replaced unless --overwrite is given.
//   • Two attachments with the same name on one card are saved side by side
//     ("cut.mp4", "cut (2).mp4"), never one over the other.
//   • The download goes straight to the file's own link with no Brello key:
//     the key is only ever sent to Brello itself.
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { basename, extname, join, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** A file name that is safe to create inside a folder on macOS, Linux and Windows. */
export function safeFileName(name, fallback = 'attachment') {
  let s = String(name ?? '').normalize('NFC')
  s = s.split(/[\\/]+/).filter(Boolean).pop() || ''          // last path part only
  s = s.replace(/[\u0000-\u001f\u007f<>:"|?*]+/g, '_')         // control and Windows-reserved characters
  s = s.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '')            // no ".hidden", "..", trailing dot or space
  if (!s) s = fallback
  const ext = extname(s)
  let stem = ext ? s.slice(0, -ext.length) : s
  if (RESERVED.test(stem)) stem = '_' + stem
  const room = 180 - Buffer.byteLength(ext)
  while (Buffer.byteLength(stem) > room) stem = stem.slice(0, -1)
  return (stem || fallback) + (ext.length <= 16 ? ext : '')
}

/** Only links brello may fetch: https anywhere, http only on this computer (tests). */
export function downloadable(url) {
  try {
    const u = new URL(String(url ?? ''))
    if (u.protocol === 'https:') return true
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)
  } catch { return false }
}

/**
 * The files to save from a card's attachments. Links (Slack, Drive, Studio) are
 * not files and are listed apart. --file picks one: an exact name first
 * (any case), then a single partial match.
 */
export function pickAttachments(attachments, wanted) {
  const all = Array.isArray(attachments) ? attachments : []
  const files = all.filter((a) => a && a.kind === 'file' && downloadable(a.url))
  const links = all.filter((a) => a && a.kind !== 'file')
  if (wanted === undefined || wanted === null) return { files, links, error: null }
  const w = String(wanted).trim().toLowerCase()
  if (!w) return { files: [], links, error: 'Add the file name after --file, e.g.   --file "1.mp4"' }
  const exact = files.filter((a) => String(a.name || '').toLowerCase() === w)
  const hits = exact.length ? exact : files.filter((a) => String(a.name || '').toLowerCase().includes(w))
  if (!hits.length) return { files: [], links, error: `No file named "${wanted}" on this card.` + (files.length ? ` Files: ${files.map((a) => a.name).join(', ')}` : ' It has no files.') }
  if (hits.length > 1 && !exact.length) return { files: [], links, error: `"${wanted}" matches ${hits.length} files: ${hits.map((a) => a.name).join(', ')}. Give the full name.` }
  return { files: hits, links, error: null }
}

/**
 * Where each file goes. `exists(path)` says whether a file is already there.
 * Returns one entry per file: { attachment, name, path, skip } where skip is
 * 'exists' when the file is there and overwrite is off.
 */
export function planDownloads(dir, files, { overwrite = false, exists = existsSync } = {}) {
  const root = resolve(dir)
  const taken = new Set()
  const out = []
  for (const a of files) {
    const base = safeFileName(a.name)
    const ext = extname(base)
    const stem = ext ? base.slice(0, -ext.length) : base
    let name = base
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${stem} (${n})${ext}`
    taken.add(name.toLowerCase())
    const path = join(root, name)
    if (!path.startsWith(root + sep) || basename(path) !== name) throw new Error(`unsafe file name: ${a.name}`)
    out.push({ attachment: a, name, path, skip: !overwrite && exists(path) ? 'exists' : null })
  }
  return out
}

/** Fetch one link to a file: a temp file first, renamed into place when complete. */
export async function downloadTo(url, path, { fetchImpl = fetch } = {}) {
  if (!downloadable(url)) throw new Error('not a link brello can download')
  const res = await fetchImpl(url, { redirect: 'follow' })   // no Authorization header, ever
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
  const tmp = `${path}.part-${process.pid}`
  try {
    await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp, { flags: 'wx' }))
    renameSync(tmp, path)
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
}

export function ensureDir(dir) {
  mkdirSync(resolve(dir), { recursive: true })
  return resolve(dir)
}
