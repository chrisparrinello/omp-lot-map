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
