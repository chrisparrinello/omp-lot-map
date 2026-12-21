// lot-map for omp: a live work map in an iTerm2 browser pane, or a text widget elsewhere.
// Ported from https://github.com/alexeyw/lot-map (MIT); see LICENSE. The map never alters or blocks a call.
import { join } from 'node:path'
import type { ExtensionAPI, ExtensionContext } from '@oh-my-pi/pi-coding-agent'
import { begin, board, charge, finish, reset, settle, update } from './board.ts'
import { stepCosts } from './cost.ts'
import { classify, clean, firstLine, keepNewest, servers, setupFrom, shortModel } from './map.ts'
import { isOff, lastModelIn, readJson, rememberModel, setOff, STATE } from './state.ts'
import { closeSurface, hideMap, mapShown, mapUrl, openSurface, paneClosedByHand, paneOpen } from './surface.ts'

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
let cwdOf = ''
/** How many refusals are remembered until their calls come by: a call that never comes would stay for the whole session. */
const REFUSALS_KEPT = 64

export default function lotMap(pi: ExtensionAPI) {
  const config = readJson(join(STATE, 'config.json'))
  const setup = setupFrom(typeof config === 'object' && config !== null ? (config as Record<string, unknown>) : {})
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

  // With `contextCost`: which calls each step of the main loop answered, and what the context grew by over it.
  const costs = stepCosts(setup.contextCost)
  let answered: readonly string[] = []
  const sessionOf = (ctx: ExtensionContext): string => ctx.sessionManager.getSessionId()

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
    // After a compaction the context starts again: no call before it gets a figure.
    costs.compacted()
    begin({ station: 'model', label: t.compacting })
  }

  // `/lot-map` opens the map afresh. With `keepClosed`, alone it turns the map off where it is on show and on anywhere
  // else, and `on` and `off` say which.
  pi.registerCommand('lot-map', {
    description: t.command,
    handler: async (args: string, ctx: ExtensionContext) => {
      if (setup.keepClosed) {
        const word = args.trim().toLowerCase()
        if (word === 'off' || (word === '' && mapShown())) {
          setOff(sessionOf(ctx), true)
          await hideMap(pi, ctx)
          ctx.ui.notify(t.offForSession, 'info')
          return
        }
        setOff(sessionOf(ctx), false)
      }
      const r = await openSurface(pi, ctx, setup, column, true)
      ctx.ui.notify(`${r.ok ? t.opened : t.cannotOpen(String(r.reason))} ${mapUrl()}`, r.ok ? 'info' : 'warning')
    },
  })

  on('session_start', (_e, ctx) => {
    if (!isMain(ctx) || ctx.mode !== 'tui') return
    refreshServers()
    cwdOf = ctx.cwd
    const kept = lastModelIn(cwdOf)
    if (lastModel === undefined && kept !== undefined) lastModel = kept
    // With `openAtStart` off, or with `keepClosed` in a session the person turned the map off in, the map waits for `/lot-map`.
    // The board is kept all the same, so it is whole when it is opened.
    if (setup.openAtStart && !(setup.keepClosed && isOff(sessionOf(ctx)))) void openSurface(pi, ctx, setup, column)
    ctx.setInterval(() => {
      try {
        syncJobs(ctx)
      } catch {}
    }, 500)
    // omp raises no event when a pane is closed by hand, so iTerm2 is asked whether it is still there.
    if (setup.keepClosed) {
      let looking = false
      ctx.setInterval(() => {
        if (looking || !paneOpen()) return
        looking = true
        paneClosedByHand(pi)
          .then(gone => {
            if (!gone) return
            setOff(sessionOf(ctx), true)
            ctx.ui.notify(t.offForSession, 'info')
          })
          .catch(() => undefined)
          .finally(() => {
            looking = false
          })
      }, 3000)
    }
  })

  on('session_switch', (_e, ctx) => {
    if (!isMain(ctx)) return
    reset()
    costs.compacted()
    cwdOf = ctx.cwd
    // The state the person left the map in for the session now shown.
    if (setup.keepClosed && isOff(sessionOf(ctx))) void hideMap(pi, ctx)
    else if (setup.openAtStart && !mapShown()) void openSurface(pi, ctx, setup, column, true)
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
      rememberModel(cwdOf, model)
      if (before !== undefined) {
        begin({ station: 'model', label: `${shortModel(before)} → ${shortModel(model)}`, status: 'ok', mark: 'switch', uncounted: true, patch: { switchedAt: Date.now() } })
      }
    }
    const index = typeof e.turnIndex === 'number' ? e.turnIndex : 0
    // The calls whose answers this step is sent with: those made since the last step.
    if (main) answered = costs.stepStarted()
    // With `subagentNames`, which subagent it is, by the name omp gave it.
    const who = setup.subagentNames ? clean(ctx.agent.name ?? '', 40) : ''
    const id = begin({
      station: 'model',
      label: `${shortModel(model ?? '')} · ${t.step(index + 1)}${main ? '' : ` · ${who || t.subagent}`}`,
      ...originOf(ctx),
      // The model's name is drawn as text too: cleaned like a label before it is kept.
      ...(main && model !== undefined ? { patch: { model: clean(model, 60), step: index + 1 } } : {}),
    })
    openSteps.set(agentKey(ctx), id)
  })

  on('message_end', (e, ctx) => {
    if (e.message?.role !== 'assistant') return
    const key = agentKey(ctx)
    const usage = isMain(ctx) ? ctx.getContextUsage() : undefined
    finish(openSteps.get(key), e.message.stopReason === 'error' ? 'err' : 'ok', usage?.percent === undefined ? undefined : { context: usage.percent })
    openSteps.delete(key)
    if (isMain(ctx)) charge(costs.stepEnded(answered, usage?.tokens))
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
    // What the last step's calls added would show only beside the next message: none.
    costs.turnEnded()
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
    const id = begin({ ...seen, ...originOf(ctx) })
    openTools.set(e.toolCallId, id)
    // A subagent's calls fill its own context, which is not read: only the main loop's are counted.
    if (id !== undefined && isMain(ctx)) costs.called(id)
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
    keepNewest(refused, REFUSALS_KEPT)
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
