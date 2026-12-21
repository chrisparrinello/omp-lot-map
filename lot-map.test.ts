import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classify, setupFrom } from './map.ts'

const setup = setupFrom({ memoryServers: 'mem' })

test('classify maps omp tool calls to stations', () => {
  const cases: [ReturnType<typeof classify>, string, string?][] = [
    [classify('read', { path: '/x/src/a.ts:10-20' }, setup), 'files', 'src/a.ts'],
    [classify('read', { path: 'skill://ponytail' }, setup), 'skills', 'ponytail'],
    [classify('write', { path: 'xd://retain', content: '{}' }, setup), 'memory'],
    [classify('bash', { command: 'curl https://x.io' }, setup, 'fetch'), 'web', 'fetch'],
    [classify('bash', { command: 'cat a && grep b c' }, setup), 'files'],
    [classify('read', { path: '/Users/u/.omp/agent/memories/x.md' }, setup), 'memory'],
    [classify('mcp__mem_search', { id: 7 }, setup, '', 'mem'), 'memory', 'search #7'],
    [classify('edit', { input: '[src/b.ts#AB12]\nPUT 1.=1:\n+x' }, setup), 'files', 'src/b.ts'],
    [classify('task', {}, setup, 'Scout repo'), 'agents', 'Scout repo'],
    [classify('todo', {}, setup), 'model'],
    [classify('rewind', {}, setup), 'memory'],
    [classify('tts', {}, setup), 'you'],
    [classify('generate_image', {}, setup), 'files'],
  ]
  for (const [got, station, label] of cases) {
    assert.equal(got.station, station)
    if (label !== undefined) assert.equal(got.label, label)
  }
})

test('omp MCP names with one underscore go by their server: serverStations places them, memoryServers wins', () => {
  const placed = setupFrom({ serverStations: 'docs=files,mem=shell', memoryServers: 'mem' })
  assert.deepEqual(classify('mcp__docs_search_pages', {}, placed, '', 'docs'), { station: 'files', label: 'docs: search pages' })
  assert.equal(classify('mcp__mem_search', { id: 3 }, placed, '', 'mem').station, 'memory')
  assert.deepEqual(classify('mcp__other_do_it', {}, placed, '', 'other'), { station: 'web', label: 'other: do it' })
})

test('a bash intent labels the call, and a URL shows its host alone', () => {
  assert.doesNotMatch(classify('bash', { command: 'N=$(grep hunter2 notes | wc -l); make' }, setup).label, /hunter2/)
  assert.equal(classify('read', { path: 'https://user:pw@host.example/x?t=secret' }, setup).label, 'host.example')
})
