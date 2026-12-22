import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Connection } from '../api/types'

vi.mock('../auth', () => ({ useAuth: () => ({ account: { id: 1 }, refresh: vi.fn() }) }))
// The workspace only needs the terminals' names here, not xterm.
vi.mock('../lib/terminalCache', () => ({ disposeTerminal: vi.fn(), peekTerminal: vi.fn(), setBroadcast: vi.fn() }))

/** One answer the test gives when it wants to: who asked, and how to answer. */
interface Waiting {
  method: string
  path: string
  body: unknown
  answer: (value: unknown) => void
  refuse: (error: Error) => void
}
const waiting: Waiting[] = []
function ask(method: string) {
  return (path: string, body?: unknown) => new Promise((answer, refuse) => waiting.push({ method, path, body, answer, refuse }))
}
vi.mock('../api/client', () => ({ api: { get: ask('GET'), put: ask('PUT'), delete: ask('DELETE'), post: ask('POST') } }))

import { useWorkspace, WorkspaceProvider } from './workspace'

const connection = (id: number, name: string) => ({ id, name, group: '', shared_by: null }) as Connection
const a = connection(1, 'a')
const b = connection(2, 'b')
const c = connection(3, 'c')

let page: { current: ReturnType<typeof useWorkspace> }
/** The workspace as the page has it right now. */
const workspace = () => page.current

const shown = () => workspace().connections.map((entry) => entry.name).join('')
const open = (method: string, path: string) => waiting.filter((entry) => entry.method === method && entry.path === path)

/** Answers the oldest open question of that kind. */
async function answer(method: string, path: string, value: unknown) {
  const entry = open(method, path)[0]
  waiting.splice(waiting.indexOf(entry), 1)
  await act(async () => entry.answer(value))
}

async function refuse(method: string, path: string) {
  const entry = open(method, path)[0]
  waiting.splice(waiting.indexOf(entry), 1)
  await act(async () => entry.refuse(new Error('refused')))
}

/** The page as it stands after loading: a, b, c by name, nothing else asked. */
async function loaded(manual = false) {
  page = renderHook(() => useWorkspace(), { wrapper: WorkspaceProvider }).result
  await answer('GET', '/api/connections', [a, b, c])
  await answer('GET', '/api/connections/order', { manual })
  waiting.length = 0
}

beforeEach(() => {
  waiting.length = 0
})
afterEach(cleanup)

describe('the order of the list in the workspace', () => {
  it('comes with the list, and says whether it is an order of its own', async () => {
    await loaded(true)
    expect(shown()).toBe('abc')
    expect(workspace().manualOrder).toBe(true)
  })

  it('shows a new order at once and sends the whole list', async () => {
    await loaded()
    let done = false
    await act(async () => void workspace().reorder([c, a, b]).then(() => (done = true)))
    expect(shown()).toBe('cab')
    expect(workspace().manualOrder).toBe(false)
    expect(open('PUT', '/api/connections/order').map((entry) => entry.body)).toEqual([{ ids: [3, 1, 2] }])
    await answer('PUT', '/api/connections/order', [c, a, b])
    expect(done).toBe(true)
    expect(shown()).toBe('cab')
    expect(workspace().manualOrder).toBe(true)
  })

  it('sends one order after the other, and leaves out one that was overtaken while waiting', async () => {
    await loaded()
    await act(async () => void workspace().reorder([b, a, c]))
    await act(async () => void workspace().reorder([b, c, a]))
    await act(async () => void workspace().reorder([c, b, a]))
    expect(shown()).toBe('cba')
    expect(open('PUT', '/api/connections/order')).toHaveLength(1)
    // The answer to the first is older than what the page shows; it does not put the list back.
    await answer('PUT', '/api/connections/order', [b, a, c])
    expect(shown()).toBe('cba')
    // The second was overtaken before it left; only the last one is sent.
    expect(open('PUT', '/api/connections/order').map((entry) => entry.body)).toEqual([{ ids: [3, 2, 1] }])
    await answer('PUT', '/api/connections/order', [c, b, a])
    expect(shown()).toBe('cba')
    expect(workspace().manualOrder).toBe(true)
  })

  it('does not let a list that was asked for before the move put the old order back', async () => {
    await loaded()
    await act(async () => void workspace().reloadConnections())
    await act(async () => void workspace().reorder([c, a, b]))
    await answer('GET', '/api/connections', [a, b, c])
    await answer('GET', '/api/connections/order', { manual: false })
    expect(shown()).toBe('cab')
    await answer('PUT', '/api/connections/order', [c, a, b])
    expect(shown()).toBe('cab')
    expect(workspace().manualOrder).toBe(true)
  })

  it('goes back to what the server has when the server refuses, and tells the caller', async () => {
    await loaded()
    let failed = false
    await act(async () => void workspace().reorder([c, a, b]).catch(() => (failed = true)))
    expect(shown()).toBe('cab')
    await refuse('PUT', '/api/connections/order')
    await answer('GET', '/api/connections', [a, b, c])
    await answer('GET', '/api/connections/order', { manual: false })
    expect(failed).toBe(true)
    expect(shown()).toBe('abc')
    expect(workspace().manualOrder).toBe(false)
  })

  it('gives the own order up on the server and takes the list sorted by name from its answer', async () => {
    await loaded(true)
    await act(async () => void workspace().reorder([c, a, b]))
    await answer('PUT', '/api/connections/order', [c, a, b])
    await act(async () => void workspace().sortByName())
    expect(shown()).toBe('cab')
    await answer('DELETE', '/api/connections/order', [a, b, c])
    expect(shown()).toBe('abc')
    expect(workspace().manualOrder).toBe(false)
  })
})
