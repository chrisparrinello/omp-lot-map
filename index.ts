// lot-map for omp: a live work map in an iTerm2 browser pane, or a text widget elsewhere.
// Ported from https://github.com/alexeyw/lot-map (MIT); see LICENSE. The map never alters or blocks a call.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionAPI, ExtensionContext } from '@oh-my-pi/pi-coding-agent'
import { begin, board, finish, reset, settle, update } from './board.ts'
import { classify, firstLine, servers, setupFrom, shortModel } from './map.ts'
import { closeSurface, mapUrl, openSurface } from './surface.ts'

// State lives outside the package: an installed package is a symlink into a cache that upgrades replace.
const STATE = join(homedir(), '.omp', 'agent', 'lot-map')
const MODELS = join(STATE, 'models.json')

function readJson(path: string): Record<string, unknown> {
  try {
    const data: unknown = JSON.parse(readFileSync(path, 'utf8'))
    return typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

type Message = { role?: string; stopReason?: string }
type Ev = {
  text?: string
  turnIndex?: number
  message?: Message
  messages?: Message[]
  willContinue?: boolean
  toolCallId: string
  toolName: string
  args?: Record<string, unknown>
  intent?: string
  isError?: boolean
  approved?: boolean
  reason?: string
}
// Module level: every subagent binding of this extension shares these.
const refused = new Set<string>()
const openTools = new Map<string, string | undefined>()
const openSteps = new Map<string, string | undefined>()
let lastModel: string | undefined
let modelKey = ''

export default function lotMap(pi: ExtensionAPI) {
  const setup = setupFrom(readJson(join(STATE, 'config.json')))
  const { t } = setup
  // The feed's second column fits the longest station name of the language.
  const column = Math.max(8, ...Object.values(t.stations).map(name => name.length))

  // pi.on is typed per event name; this extension reads a fixed subset of fields from all of them.
  const subscribe = pi.on.bind(pi) as unknown as (name: string, handler: (e: Ev, ctx: ExtensionContext) => unknown) => void
  // Whatever goes wrong on the map must never reach the tool, the turn or the conversation.
  const on = (name: string, fn: (e: Ev, ctx: ExtensionContext) => void): void => {
    subscribe(name, (e, ctx) => {
      try {
        fn(e, ctx)
      } catch {}
    })
  }
  const isMain = (ctx: ExtensionContext): boolean => ctx.agent.kind === 'main'
  const originOf = (ctx: ExtensionContext) => (isMain(ctx) ? { from: 'core' as const } : { from: 'agents' as const, agentId: ctx.agent.id })
  const agentKey = (ctx: ExtensionContext): string => (isMain(ctx) ? 'main' : ctx.agent.id)

  const refreshServers = (): void => {
    for (const tool of pi.getAllTools()) if (tool.mcpServerName) servers.set(tool.name, tool.mcpServerName)
  }

  /** Background jobs (bash, task, eval) keep a row open until they end. */
  const syncJobs = (ctx: ExtensionContext): void => {
    const s = ctx.getAsyncJobSnapshot()
    if (!s) return
    for (const job of s.running) {
      if (board.entries.some(e => e.task === job.id)) continue
      begin({ station: job.type === 'task' ? 'agents' : 'shell', label: job.label || job.intent || job.type, task: job.id, uncounted: true })
    }
    for (const e of board.entries) {
      if (e.status !== 'run' || e.task === undefined || s.running.some(j => j.id === e.task)) continue
      settle(e.task, s.recent.find(j => j.id === e.task)?.status === 'failed' ? 'err' : 'ok')
    }
  }

  const closeCompacting = (ctx: ExtensionContext): void => {
    const open = board.entries.find(e => e.status === 'run' && e.label === t.compacting)
    if (open) finish(open.id, 'ok', { context: ctx.getContextUsage()?.percent })
  }
  const openCompacting = (ctx: ExtensionContext): void => {
    if (!isMain(ctx) || board.entries.some(e => e.status === 'run' && e.label === t.compacting)) return
    begin({ station: 'model', label: t.compacting })
  }

  pi.registerCommand('lot-map', {
    description: t.command,
    handler: async (_args: string, ctx: ExtensionContext) => {
      const r = await openSurface(pi, ctx, setup, column, true)
      ctx.ui.notify(`${r.ok ? t.opened : t.cannotOpen(String(r.reason))} ${mapUrl()}`, r.ok ? 'info' : 'warning')
    },
  })

  on('session_start', (_e, ctx) => {
    if (!isMain(ctx) || ctx.mode !== 'tui') return
    refreshServers()
    modelKey = ctx.cwd
    const kept = readJson(MODELS)[modelKey]
    if (lastModel === undefined && typeof kept === 'string') lastModel = kept
    void openSurface(pi, ctx, setup, column)
    ctx.setInterval(() => {
      try {
        syncJobs(ctx)
      } catch {}
    }, 500)
  })

  on('session_switch', (_e, ctx) => {
    if (!isMain(ctx)) return
    reset()
    modelKey = ctx.cwd
  })

  on('input', (e, ctx) => {
    if (!isMain(ctx)) return
    const text: string = typeof e.text === 'string' ? e.text : ''
    const skill = /^\/skill:(\S+)/.exec(text)?.[1]
    if (skill !== undefined) {
      begin({ station: 'skills', label: skill, status: 'ok' })
    } else if (text !== '' && !text.startsWith('/')) {
      // A new message clears what went wrong on the way to the last answer.
      update(b => (b.faults === undefined ? b : { ...b, faults: {} }))
      begin({ station: 'you', label: t.newMessage, from: 'inbound', status: 'ok' })
    }
  })

  on('turn_start', (e, ctx) => {
    const main = isMain(ctx)
    const model = ctx.model?.id
    if (main) refreshServers()
    if (main && model !== undefined && lastModel !== model) {
      const before = lastModel
      lastModel = model
      try {
        mkdirSync(STATE, { recursive: true })
        writeFileSync(MODELS, JSON.stringify({ ...readJson(MODELS), [modelKey]: model }))
      } catch {}
      if (before !== undefined) {
        begin({ station: 'model', label: `${shortModel(before)} → ${shortModel(model)}`, status: 'ok', mark: 'switch', uncounted: true, patch: { switchedAt: Date.now() } })
      }
    }
    const index = typeof e.turnIndex === 'number' ? e.turnIndex : 0
    const id = begin({
      station: 'model',
      label: `${shortModel(model ?? '')} · ${t.step(index + 1)}${main ? '' : ` · ${t.subagent}`}`,
      ...originOf(ctx),
      ...(main && model !== undefined ? { patch: { model, step: index + 1 } } : {}),
    })
    openSteps.set(agentKey(ctx), id)
  })

  on('message_end', (e, ctx) => {
    if (e.message?.role !== 'assistant') return
    const key = agentKey(ctx)
    const percent = isMain(ctx) ? ctx.getContextUsage()?.percent : undefined
    finish(openSteps.get(key), e.message.stopReason === 'error' ? 'err' : 'ok', percent === undefined ? undefined : { context: percent })
    openSteps.delete(key)
  })

  on('agent_end', (e, ctx) => {
    if (!isMain(ctx)) {
      // A subagent's loop is over: it leaves the agents station, and a call of its that never reported back is settled.
      const id = ctx.agent.id
      const now = Date.now()
      update(b => ({
        ...b,
        agents: (b.agents ?? []).filter(a => a !== id),
        entries: b.entries.map(x => (x.status === 'run' && (x.agentId === id || x.task === id) ? { ...x, status: 'ok' as const, endedAt: now } : x)),
      }))
      return
    }
    if (e.willContinue) return
    const last = [...(e.messages ?? [])].reverse().find((m: { role?: string }) => m.role === 'assistant')
    const aborted = last?.stopReason === 'aborted'
    begin({
      station: 'you',
      label: aborted ? t.turnAborted : t.answerReady,
      status: aborted ? 'err' : 'ok',
      ...(aborted ? {} : { mark: 'done' as const }),
    })
    // An interrupted call never reports back; left alone its row would pulse for the rest of the session.
    const now = Date.now()
    update(b => ({
      ...b,
      entries: b.entries.map(x => (x.status === 'run' && x.from === 'core' && x.task === undefined ? { ...x, status: 'ok' as const, endedAt: now } : x)),
    }))
  })

  on('tool_execution_start', (e, ctx) => {
    const seen = classify(e.toolName, e.args ?? {}, setup, typeof e.intent === 'string' ? e.intent : '', servers.get(e.toolName))
    openTools.set(e.toolCallId, begin({ ...seen, ...originOf(ctx) }))
  })

  on('tool_execution_end', (e) => {
    const status = refused.delete(e.toolCallId) ? 'block' : e.isError ? 'err' : 'ok'
    finish(openTools.get(e.toolCallId), status)
    openTools.delete(e.toolCallId)
  })

  on('tool_approval_requested', (e) => {
    begin({ station: 'hooks', label: t.askedPermission(e.toolName), status: 'ok' })
  })

  on('tool_approval_resolved', (e) => {
    if (e.approved) return
    refused.add(e.toolCallId)
    const reason = typeof e.reason === 'string' ? e.reason : ''
    begin({ station: 'hooks', label: (setup.hookReasons && reason ? firstLine(reason) : '') || t.stopped(e.toolName), status: 'block' })
    const open = openTools.get(e.toolCallId)
    if (open !== undefined) finish(open, 'block')
  })

  on('session_before_compact', (_e, ctx) => openCompacting(ctx))
  on('auto_compaction_start', (_e, ctx) => openCompacting(ctx))
  on('session_compact', (_e, ctx) => closeCompacting(ctx))
  on('auto_compaction_end', (_e, ctx) => closeCompacting(ctx))

  pi.on('session_shutdown', async (_e: unknown, ctx: ExtensionContext) => {
    try {
      if (isMain(ctx)) await closeSurface(pi)
    } catch {}
  })
}
