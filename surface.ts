// Where the map is shown: a localhost page in an iTerm2 browser pane, or a text widget above the editor.
import { existsSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionAPI, ExtensionContext } from '@oh-my-pi/pi-coding-agent'
import { truncate } from '@oh-my-pi/pi-tui/text/width'
import { board, subscribe, version } from './board.ts'
import type { Board, StationId } from './types.ts'
import { describeNow, drawMap, escapeXml, foldRows, formatMs, formatTokens, LIST_ROWS, STATIONS } from './map.ts'
import type { Row, Setup } from './map.ts'

let server: Bun.Server | undefined
let url = ''
let paneId: string | undefined
let profilePath: string | undefined
let ui: ExtensionContext['ui'] | undefined
let widgetOn = false
/** The setup the page is drawn with: the person's own, over the colors of the iTerm2 session. */
let live: Setup | undefined

const PROFILES = join(homedir(), 'Library', 'Application Support', 'iTerm2', 'DynamicProfiles')

// ---- the feed ---------------------------------------------------------------------------------

type Line = { cls: 'run' | 'err' | 'ok' | 'sw'; text: string }

/** How long each answer took, from the person's message to it: the one time a row of the moment has to show. */
function turnTimes(entries: Board['entries']): Map<string, number> {
  const turnMs = new Map<string, number>()
  let askedAt: number | undefined
  for (const x of entries) {
    if (x.station === 'you' && x.from === 'inbound' && x.mark === undefined) askedAt = x.startedAt
    if (x.mark === 'done' && askedAt !== undefined) {
      turnMs.set(x.id, x.startedAt - askedAt)
      askedAt = undefined
    }
  }
  return turnMs
}

function lineOf({ entry, times, tookMs, tokens, isShared }: Row, setup: Setup, column: number, turnMs: Map<string, number>): Line {
  const { t } = setup
  const isSwitch = entry.mark === 'switch'
  const mark = isSwitch ? '◆' : entry.status === 'run' ? '●' : entry.status === 'ok' ? '·' : '✕'
  const whole = turnMs.get(entry.id)
  // A row of one moment (a message) took no time: its place holds a dash.
  const took = entry.endedAt === undefined ? t.running : whole !== undefined && whole > 0 ? formatMs(whole, t) : tookMs > 0 ? formatMs(tookMs, t) : '—'
  // With `contextCost`, what the call added to the context stands after its time. A call whose step was not read yet has none.
  const cost = setup.contextCost && tokens !== undefined ? ` ${isShared ? '~' : ''}+${formatTokens(tokens)}` : ''
  const text = `${mark} ${t.stations[entry.station].padEnd(column)} ${entry.label}${times > 1 ? `  +${times - 1}` : ''}  ${took}${cost}`
  return { cls: isSwitch ? 'sw' : entry.status === 'run' ? 'run' : entry.status === 'ok' ? 'ok' : 'err', text }
}

/** The count of each station, and with `contextCost` what its calls added to the context. */
function tallyOf(b: Board, setup: Setup): string {
  const sum = (id: StationId): string => (setup.contextCost && (b.spent?.[id] ?? 0) > 0 ? ` +${formatTokens(b.spent?.[id] ?? 0)}` : '')
  return STATIONS.filter(s => (b.counts[s.id] ?? 0) > 0).map(s => `${setup.t.stations[s.id]} ${b.counts[s.id]}${sum(s.id)}`).join(' · ')
}

// ---- the page ---------------------------------------------------------------------------------

function pageHtml(setup: Setup): string {
  const { ground, bone, accent, red } = setup.colors
  const dark = `--bg:${ground ?? '#0a0c11'};--fg:${bone ?? '#ebe6dc'}`
  const light = `--bg:${ground ?? '#f5f2ea'};--fg:${bone ?? '#1f2228'}`
  const vars = setup.theme === 'light' ? light : dark
  // `paneBackground`: the page's own ground, or none so that the pane's shows; the map keeps its own ground.
  const page = setup.paneBackground === 'theme' ? 'var(--bg)' : setup.paneBackground
  const size = { caption: 11, footnote: 12, body: 14 }[setup.textSize]
  const auto = setup.theme === 'auto' ? `@media (prefers-color-scheme: light){:root{${light}}}` : ''
  return `<!doctype html><meta charset="utf-8"><title>${escapeXml(setup.t.title)}</title>
<style>
:root{${vars}}${auto}
body{margin:0;padding:8px;background:${page};color:var(--fg);font:${size}px "SF Mono",ui-monospace,Menlo,monospace}
#map svg{width:100%;height:auto;max-height:68vh;display:block}
#now{margin:6px 0}
#rows span{display:block;white-space:pre}
.run,.sw{color:${accent ?? '#e1ac6e'}}.err{color:${red ?? '#e8654f'}}.ok{opacity:.6}
</style>
<div id="map"></div><div id="now"></div><div id="rows"></div>
<script>
let v=-1,last=0;
async function tick(){
  try{
    const r=await fetch('frame'+(Date.now()-last>1000?'':'?v='+v),{cache:'no-store'});
    if(r.status===200){
      const f=await r.json();
      document.getElementById('map').innerHTML=f.svg;
      document.getElementById('now').textContent=f.now;
      document.getElementById('rows').innerHTML=f.rows;
      v=f.v;last=Date.now();
    }
  }catch{}
}
setInterval(tick,250);tick();
</script>`
}

function startServer(column: number): void {
  const token = crypto.randomUUID()
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const setup = live as Setup
      const u = new URL(req.url)
      if (u.pathname === `/${token}/`) return new Response(pageHtml(setup), { headers: { 'content-type': 'text/html; charset=utf-8' } })
      if (u.pathname === `/${token}/frame`) {
        // The clock hands and the trail move on their own, so the page asks for a fresh frame every second regardless.
        if (u.searchParams.get('v') === String(version)) return new Response(null, { status: 204 })
        const turnMs = turnTimes(board.entries)
        const rows = foldRows(board.entries, LIST_ROWS, setup.subagentNames).map(r => lineOf(r, setup, column, turnMs))
        const html = rows.length > 0 ? rows.map(l => `<span class="${l.cls}">${escapeXml(l.text)}</span>`).join('') : escapeXml(setup.t.nothingYet)
        return Response.json(
          { v: version, svg: drawMap(board, Date.now(), setup), now: describeNow(board, setup.t), rows: html },
          { headers: { 'cache-control': 'no-store' } },
        )
      }
      return new Response('not found', { status: 404 })
    },
  })
  url = `http://127.0.0.1:${server.port}/${token}/`
}

// ---- the iTerm2 pane --------------------------------------------------------------------------

const FIND = (action: string): string => `on run argv
	set targetId to item 1 of argv
	tell application "iTerm2"
		repeat with w in windows
			repeat with t in tabs of w
				repeat with s in sessions of t
					if (id of s) is targetId then
						${action}
					end if
				end repeat
			end repeat
		end repeat
	end tell
	error "lot-map: iTerm2 session not found"
end run`

const SPLIT = FIND(`set profileName to item 2 of argv
						tell s to set p to (split vertically with profile profileName)
						tell s to select
						return id of p`)

const CLOSE = FIND(`tell s to close
						return`)

// ---- the iTerm2 colors ------------------------------------------------------------------------

const COLORS = FIND(`tell s to return {background color, foreground color, ansi yellow color, ansi bright yellow color, ansi red color, ansi cyan color, ansi bright cyan color}`)

type Rgb = [number, number, number]

const hex = (c: Rgb): string => `#${c.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`

/** `from` moved `by` of the way to `to`. */
const mix = (from: Rgb, to: Rgb, by: number): Rgb => [0, 1, 2].map(i => (from[i] as number) + ((to[i] as number) - (from[i] as number)) * by) as Rgb

/** The palette of the session lot-map sits beside: its ground, text and accents, the rest blended between them. Nothing when iTerm2 does not answer. */
async function itermColors(pi: ExtensionAPI): Promise<{ theme: 'dark' | 'light'; colors: Setup['colors'] } | undefined> {
  const target = process.env.ITERM_SESSION_ID?.split(':').pop()
  if (process.env.TERM_PROGRAM !== 'iTerm.app' || !target) return undefined
  const r = await pi.exec('osascript', ['-e', COLORS, target], { timeout: 3000 }).catch(() => undefined)
  const n = r?.code === 0 ? r.stdout.split(',').map(v => Number(v.trim()) / 257) : []
  if (n.length !== 21 || n.some(Number.isNaN)) return undefined
  const c = (i: number): Rgb => [n[i * 3] as number, n[i * 3 + 1] as number, n[i * 3 + 2] as number]
  const [bg, fg] = [c(0), c(1)]
  return {
    theme: (bg[0] + bg[1] + bg[2]) / 3 < 128 ? 'dark' : 'light',
    colors: {
      ground: hex(bg),
      raised: hex(mix(bg, fg, 0.07)),
      line: hex(mix(bg, fg, 0.18)),
      spoke: hex(mix(bg, fg, 0.1)),
      bone: hex(fg),
      ash: hex(mix(bg, fg, 0.6)),
      dim: hex(mix(bg, fg, 0.42)),
      trail: hex(mix(bg, fg, 0.85)),
      accent: hex(c(2)),
      hot: hex(c(3)),
      red: hex(c(4)),
      mem: hex(c(5)),
      memHot: hex(c(6)),
    },
  }
}

async function openPane(pi: ExtensionAPI): Promise<{ ok: boolean; reason?: string }> {
  const session = process.env.ITERM_SESSION_ID
  if (process.env.TERM_PROGRAM !== 'iTerm.app' || !session) return { ok: false, reason: 'not iTerm2' }
  const target = session.split(':').pop() ?? ''
  const name = `lot-map-${process.pid}`
  try {
    mkdirSync(PROFILES, { recursive: true })
    for (const f of readdirSync(PROFILES)) {
      const pid = /^lot-map-(\d+)\.json$/.exec(f)?.[1]
      if (pid === undefined) continue
      try {
        process.kill(Number(pid), 0)
      } catch {
        unlinkSync(join(PROFILES, f))
      }
    }
    profilePath = join(PROFILES, `${name}.json`)
    writeFileSync(profilePath, JSON.stringify({ Profiles: [{ Name: name, Guid: name, 'Custom Command': 'Browser', 'Initial URL': url }] }))
  } catch (e) {
    return { ok: false, reason: `profile: ${(e as Error).message}` }
  }
  // iTerm2 loads dynamic profiles asynchronously, so the first tries may not find ours.
  let last = ''
  for (let i = 0; i < 10; i++) {
    const r = await pi.exec('osascript', ['-e', SPLIT, target, name], { timeout: 5000 })
    if (r.code === 0) {
      paneId = r.stdout.trim()
      return { ok: true }
    }
    last = r.stderr.trim()
    await Bun.sleep(300)
  }
  return { ok: false, reason: last || 'split failed' }
}

/** Closes the pane if there is one. */
export async function closePane(pi: ExtensionAPI): Promise<void> {
  if (paneId === undefined) return
  const id = paneId
  paneId = undefined
  await pi.exec('osascript', ['-e', CLOSE, id], { timeout: 1500 }).catch(() => undefined)
}

const EXISTS = FIND(`return "here"`)

/** Whether the map is on show, in a pane or as the widget. */
export const mapShown = (): boolean => paneId !== undefined || widgetOn

/** Whether a pane of iTerm2's is open, as far as the mod knows: what `paneClosedByHand` can look for. */
export const paneOpen = (): boolean => paneId !== undefined

/**
 * Whether the pane was closed from outside the mod. iTerm2 raises no event for it, so the session is looked up by
 * its id: only iTerm2 answering that no such session exists counts, never a timeout or a refused call.
 */
export async function paneClosedByHand(pi: ExtensionAPI): Promise<boolean> {
  if (paneId === undefined) return false
  const r = await pi.exec('osascript', ['-e', EXISTS, paneId], { timeout: 3000 }).catch(() => undefined)
  if (r === undefined || r.code === 0 || !r.stderr.includes('session not found')) return false
  paneId = undefined
  return true
}

// ---- the text widget --------------------------------------------------------------------------

function installWidget(ctx: ExtensionContext, setup: Setup): void {
  const { t } = setup
  ctx.ui.setWidget(
    'lot-map',
    (tui, theme) => {
      let cache: { v: number; width: number; lines: string[] } | undefined
      const off = subscribe(() => tui.requestRender())
      return {
        render(width: number): string[] {
          if (cache?.v === version && cache.width === width) return cache.lines
          const tally = tallyOf(board, setup)
          const turnMs = turnTimes(board.entries)
          const rows = foldRows(board.entries, 6, setup.subagentNames).map(r => {
            const { cls, text } = lineOf(r, setup, 8, turnMs)
            return theme.fg(cls === 'err' ? 'error' : cls === 'ok' ? 'muted' : 'accent', text)
          })
          const lines = [
            describeNow(board, t),
            theme.fg('muted', tally === '' ? t.noCounts : tally),
            ...(rows.length > 0 ? rows : [theme.fg('muted', t.nothingYet)]),
          ].map(l => truncate(l, width))
          cache = { v: version, width, lines }
          return lines
        },
        invalidate() {
          cache = undefined
        },
        dispose: off,
      }
    },
    { placement: 'aboveEditor' },
  )
  widgetOn = true
}

// ---- the public part --------------------------------------------------------------------------

/** Shows the map: in a browser pane when this is iTerm2, else in a widget. Opens nothing twice unless `reopen`. */
export async function openSurface(pi: ExtensionAPI, ctx: ExtensionContext, setup: Setup, column: number, reopen = false): Promise<{ ok: boolean; reason?: string }> {
  if (server !== undefined && !reopen) return { ok: true }
  ui = ctx.ui
  // The person's own colors in config.json win over the terminal's.
  const term = await itermColors(pi)
  live = term === undefined ? setup : { ...setup, theme: setup.theme === 'auto' ? term.theme : setup.theme, colors: { ...term.colors, ...setup.colors } }
  if (server === undefined) startServer(column)
  if (reopen) await closePane(pi)
  const r = await openPane(pi)
  if (r.ok) {
    if (widgetOn) {
      ctx.ui.setWidget('lot-map', undefined)
      widgetOn = false
    }
  } else if (!widgetOn) {
    installWidget(ctx, setup)
    ctx.ui.notify(`lot-map: ${r.reason}. Map at ${url}`, 'info')
  }
  return r
}

export const mapUrl = (): string => url

/** Takes the map off the screen, pane and widget, and leaves the server running for the next open. */
export async function hideMap(pi: ExtensionAPI, ctx: ExtensionContext): Promise<void> {
  await closePane(pi)
  if (widgetOn) {
    ctx.ui.setWidget('lot-map', undefined)
    widgetOn = false
  }
}

export async function closeSurface(pi: ExtensionAPI): Promise<void> {
  await closePane(pi)
  if (profilePath !== undefined) {
    try {
      if (existsSync(profilePath)) unlinkSync(profilePath)
    } catch {}
    profilePath = undefined
  }
  server?.stop(true)
  server = undefined
  if (widgetOn) {
    ui?.setWidget('lot-map', undefined)
    widgetOn = false
  }
}
