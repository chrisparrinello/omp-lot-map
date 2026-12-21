// The board, at module level: every subagent binding of the extension writes to this one.
import { clean } from './map.ts'
import type { Board, Entry, StationId, Status } from './types.ts'

const KEEP = 80
const CREW = 12

export let board: Board = { entries: [], counts: {} }
export let version = 0
const listeners = new Set<() => void>()

export function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

/** Whatever goes wrong on the map must never reach the tool, the turn or the conversation. */
export function update(fn: (b: Board) => Board): void {
  try {
    board = fn(board)
    version++
    for (const f of listeners) f()
  } catch {}
}

export function reset(): void {
  update(() => ({ entries: [], counts: {} }))
}

export type Start = {
  station: StationId
  label: string
  from?: Entry['from']
  status?: Status
  agentId?: string
  mark?: Entry['mark']
  /** The background job this row stands for; it stays open until the job ends. */
  task?: string
  /** Adds nothing to the station's count: a second view of something already counted. */
  uncounted?: boolean
  startedAt?: number
  endedAt?: number
  patch?: Partial<Pick<Board, 'model' | 'step' | 'switchedAt'>>
}

const newId = (now: number): string => `${now.toString(36)}${Math.random().toString(36).slice(2, 7)}`

/** The newest rows, and beside them every background task still going, however long ago it started. */
const kept = (entries: Entry[]): Entry[] => {
  const from = entries.length - KEEP
  return from <= 0 ? entries : entries.filter((e, i) => i >= from || (e.status === 'run' && e.task !== undefined))
}

const isFault = (status: Status): boolean => status === 'err' || status === 'block'

const oneMore = (faults: Board['faults'], station: StationId): Board['faults'] => ({ ...faults, [station]: (faults?.[station] ?? 0) + 1 })

export function begin(start: Start): string | undefined {
  const now = Date.now()
  const entry: Entry = {
    id: newId(now),
    station: start.station,
    label: clean(start.label),
    from: start.from ?? 'core',
    startedAt: start.startedAt ?? now,
    status: start.status ?? 'run',
    ...(start.status !== undefined ? { endedAt: start.endedAt ?? now } : {}),
    ...(start.agentId !== undefined ? { agentId: start.agentId } : {}),
    ...(start.task !== undefined ? { task: start.task } : {}),
    ...(start.mark !== undefined ? { mark: start.mark } : {}),
  }
  update(b => ({
    ...b,
    ...start.patch,
    entries: kept([...b.entries, entry]),
    counts: start.uncounted ? b.counts : { ...b.counts, [entry.station]: (b.counts[entry.station] ?? 0) + 1 },
    // An interrupted turn lands on the person's own station and is no fault of anything.
    ...(isFault(entry.status) && entry.station !== 'you' ? { faults: oneMore(b.faults, entry.station) } : {}),
    ...(entry.agentId !== undefined && !(b.agents ?? []).includes(entry.agentId)
      ? { agents: [...(b.agents ?? []), entry.agentId].slice(-CREW) }
      : {}),
  }))
  return entry.id
}

export function finish(id: string | undefined, status: Status, patch?: Pick<Board, 'context'>): void {
  if (id === undefined) return
  const now = Date.now()
  update(b => {
    const open = b.entries.find(e => e.id === id && e.status === 'run')
    return {
      ...b,
      ...patch,
      entries: b.entries.map(e => (e === open ? { ...e, status, endedAt: now } : e)),
      ...(open !== undefined && isFault(status) ? { faults: oneMore(b.faults, open.station) } : {}),
    }
  })
}

/** A background job ended: its row closes, as a fault when the job failed. */
export function settle(task: string, status: Status): void {
  const now = Date.now()
  update(b => {
    const open = b.entries.find(e => e.task === task && e.status === 'run')
    if (open === undefined) return b
    return {
      ...b,
      entries: b.entries.map(e => (e === open ? { ...e, status, endedAt: now } : e)),
      ...(isFault(status) ? { faults: oneMore(b.faults, open.station) } : {}),
    }
  })
}
