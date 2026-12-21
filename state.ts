// What the extension keeps between sessions, in `~/.omp/agent/lot-map/`: the last model per folder, and with
// `keepClosed` the sessions the map is turned off in. Outside the package: an installed package is a symlink into a
// cache that upgrades replace. Every read falls back to nothing, every write is allowed to fail.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { clean } from './map.ts'

export const STATE = join(homedir(), '.omp', 'agent', 'lot-map')
const MODELS = join(STATE, 'models.json')
const CLOSED = join(STATE, 'closed.json')

/** How many sessions are remembered as turned off; the oldest is forgotten first. */
const OFF_KEPT = 200

export function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

function write(path: string, value: unknown): void {
  try {
    mkdirSync(STATE, { recursive: true })
    writeFileSync(path, JSON.stringify(value))
  } catch {}
}

const record = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/**
 * A folder's mark in the store: sixteen hex digits made from its path, in place of the path, which usually holds an
 * account name. Two FNV-1a sums of 32 bits, the second turned at every step so that it is no copy of the first. The
 * path cannot be read back from it; someone who guesses a path can make its mark and compare. Not a secret.
 * (From upstream lot-map 0.15.3.)
 */
export function folderKey(path: string): string {
  let a = 0x811c9dc5
  let b = 0xc9dc5118
  for (let i = 0; i < path.length; i++) {
    const unit = path.charCodeAt(i)
    a = Math.imul(a ^ unit, 0x01000193)
    b = Math.imul(b ^ unit, 0x01000193)
    b = (b << 13) | (b >>> 19)
  }
  const hex = (n: number): string => (n >>> 0).toString(16).padStart(8, '0')
  return hex(a) + hex(b)
}

/**
 * The last model used in a folder. Keys an earlier version wrote with the folder's path in them are moved to the
 * folder's mark and removed, for every folder at once, so that no path stays in the file.
 */
export function lastModelIn(cwd: string): string | undefined {
  const data = record(readJson(MODELS))
  const moved: Record<string, unknown> = {}
  let changed = false
  for (const [key, value] of Object.entries(data)) {
    if (/^[0-9a-f]{16}$/.test(key)) {
      moved[key] = value
      continue
    }
    changed = true
    const mark = folderKey(key)
    if (typeof value === 'string' && !(mark in data) && !(mark in moved)) moved[mark] = clean(value, 60)
  }
  if (changed) write(MODELS, moved)
  const kept = moved[folderKey(cwd)]
  return typeof kept === 'string' ? clean(kept, 60) : undefined
}

export function rememberModel(cwd: string, model: string): void {
  write(MODELS, { ...record(readJson(MODELS)), [folderKey(cwd)]: clean(model, 60) })
}

const isId = (one: unknown): one is string => typeof one === 'string' && one.length > 0 && one.length <= 128

const offIds = (): string[] => {
  const kept = readJson(CLOSED)
  return Array.isArray(kept) ? kept.filter(isId) : []
}

/** Whether the person turned the map off in this session. */
export const isOff = (sessionId: string): boolean => offIds().includes(sessionId)

/** Turns the map off, or on again, for this session alone. The list holds ids and nothing else. */
export function setOff(sessionId: string, off: boolean): void {
  if (!isId(sessionId)) return
  const ids = offIds().filter(one => one !== sessionId)
  if (off) ids.push(sessionId)
  write(CLOSED, ids.slice(-OFF_KEPT))
}
