// Which station an action belongs to and what to call it: a name, never content.
// Written for omp's tool names; upstream's (Claude Code's) list is not carried over. Nothing here touches the engine.
import type { StationId } from './types.ts'
import { hostOf, isMemoryPath, lastTwo, str } from './label.ts'
import type { Setup } from './setup.ts'
import { classifyShell } from './shell.ts'

// Handed on under their old address, for what read them from here.
export { clean, cut, firstLine, formatMs, formatTokens, memoryIds, shortModel } from './label.ts'

export type Classified = { station: StationId; label: string }

/** MCP tool name → server, filled by the extension from the tool list; a name that is not here is split at its first `_`. */
export const servers = new Map<string, string>()

const schemeOf = (p: string): string | undefined => /^([a-z][a-z0-9+.-]*):\/\//i.exec(p)?.[1]?.toLowerCase()

/** The line of a tool that names a path or an address: omp's `read`, `write` and `edit` take both, and internal schemes. */
function classifyPath(tool: string, path: string, setup: Setup): Classified {
  const rest = path.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
  // An address with one slash after its scheme, or none, is read by a browser as an address: so is it here.
  const scheme = schemeOf(path) ?? (/^(?:https?|wss?|ftp):/i.test(path) ? 'http' : undefined)
  switch (scheme) {
    case undefined: {
      // Read selectors such as `:50-80` or `:raw` are not part of the path.
      const file = path.replace(/:[\d,+\-raw:]*$/, '')
      return { station: isMemoryPath(file, setup) ? 'memory' : 'files', label: lastTwo(file) || tool }
    }
    case 'http':
    case 'https':
      return { station: 'web', label: hostOf(path) }
    case 'skill':
    case 'rule':
      return { station: 'skills', label: rest.split(/[/?#:]/)[0] || tool }
    case 'memory':
      return { station: 'memory', label: tool }
    case 'agent':
    case 'history':
      return { station: 'agents', label: tool }
    // A write to an extension device lands where the device's own tool would: `xd://retain` is Memory.
    case 'xd':
      return classify(rest.split(/[/?#]/)[0] ?? '', {}, setup)
    case 'pr':
    case 'issue':
      return { station: 'web', label: 'github' }
    default:
      return { station: 'files', label: tool }
  }
}

/** `intent` is the model's own few words for the call, as the description of a shell line is in upstream. */
export function classify(tool: string, input: Record<string, unknown>, setup: Setup, intent = '', server?: string): Classified {
  const { t } = setup
  switch (tool) {
    case 'read':
    case 'write':
    case 'ast_edit':
      return classifyPath(tool, str(input.path), setup)
    case 'edit':
      return classifyPath(tool, /^\[([^\]#\n]+)#/m.exec(str(input.input))?.[1] ?? '', setup)
    case 'grep':
    case 'glob':
    case 'find':
    case 'ast_grep':
    case 'lsp':
    case 'security_scan':
    case 'ida':
    case 'generate_image':
      return { station: 'files', label: tool }
    case 'todo':
      return { station: 'model', label: tool }
    case 'checkpoint':
    case 'rewind':
    case 'new_context':
    case 'context_notes':
      return { station: 'memory', label: tool }
    case 'tts':
      return { station: 'you', label: tool }
    case 'bash':
      return classifyShell(str(input.command), intent, setup)
    case 'eval':
    case 'debug':
      return { station: 'shell', label: intent || tool }
    case 'web_search':
      return { station: 'web', label: t.webSearch }
    case 'github':
      return { station: 'web', label: 'github' }
    case 'browser':
    case 'computer':
      return { station: 'browser', label: intent || tool }
    case 'task':
      return { station: 'agents', label: intent || t.subagent }
    case 'wait':
      return { station: 'agents', label: tool }
    case 'recall':
    case 'retain':
    case 'reflect':
    case 'memory_edit':
      return { station: 'memory', label: setup.memoryLabels.get(tool) ?? tool }
    case 'manage_skill':
    case 'learn':
      return { station: 'skills', label: tool }
    case 'ask':
      return { station: 'you', label: t.questionForYou }
  }
  if (!tool.startsWith('mcp__')) return { station: 'shell', label: tool }
  const owner = server ?? servers.get(tool) ?? /^mcp__([^_]+)_/.exec(tool)?.[1] ?? ''
  // omp joins the server and the tool with one `_`; a name written with `__` reads the same.
  const raw = (tool.startsWith(`mcp__${owner}`) ? tool.slice(`mcp__${owner}`.length) : tool.slice(5)).replace(/^_+/, '')
  const name = raw.replace(/_+/g, ' ')
  if (setup.memoryServers.has(owner)) {
    // A number, or a short identifier: a longer string under `id` could be anything.
    const id = typeof input.id === 'number' || (typeof input.id === 'string' && /^[\w-]{1,24}$/.test(input.id)) ? ` #${input.id}` : ''
    return { station: 'memory', label: (setup.memoryLabels.get(raw) ?? name) + id }
  }
  // What the person set wins over the mod's own routes below. Memory was decided above.
  const chosen = setup.serverStations.get(owner)
  if (chosen !== undefined) return { station: chosen, label: `${owner}: ${name}` }
  if (owner === 'terminal') return { station: 'shell', label: name }
  return { station: 'web', label: `${owner}: ${name}` }
}
