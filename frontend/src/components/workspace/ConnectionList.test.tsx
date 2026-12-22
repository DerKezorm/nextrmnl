import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Connection } from '../../api/types'
import { changeLanguage, startI18n } from '../../i18n'

const workspace = {
  connections: [] as Connection[],
  connectionsError: null,
  reloadConnections: vi.fn(),
  manualOrder: false,
  reorder: vi.fn(async (_next: Connection[]) => undefined),
  sortByName: vi.fn(async () => undefined),
  reach: {},
  sessions: [],
  activeId: null,
  openConnection: vi.fn(),
  setListCollapsed: vi.fn(),
}
const notify = vi.fn()
vi.mock('../../state/workspace', () => ({ useWorkspace: () => workspace }))
vi.mock('../Notice', () => ({ useNotice: () => notify }))
vi.mock('./ImportDialog', () => ({ ImportDialog: () => null }))

import { ConnectionList } from './ConnectionList'

function connection(id: number, name: string, group = '', sharedBy: string | null = null): Connection {
  return { id, name, group, host: `${name}.example.com`, port: 22, user: 'root', shared_by: sharedBy, shared_with: [], jump_id: null, share_expires_at: null } as unknown as Connection
}

const ROW = 40

/**
 * jsdom lays nothing out. Every row is given 40 pixels, one below the other in the order of the page; a group
 * reaches from its first row to its last, and everything else is as large as the page.
 */
function layOut() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const rows = [...document.querySelectorAll<HTMLElement>('[data-order-item]')]
    const box = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 288, width: 288, height: bottom - top, x: 0, y: top, toJSON: () => ({}) })
    if (this.dataset.orderItem) {
      const index = rows.indexOf(this)
      return box(index * ROW, (index + 1) * ROW)
    }
    if (this.dataset.orderGroup) {
      const own = rows.filter((row) => this.contains(row)).map((row) => rows.indexOf(row))
      return box(Math.min(...own) * ROW, (Math.max(...own) + 1) * ROW)
    }
    return box(0, 2000)
  })
}

const row = (name: string) => screen.getByText(name).closest('li') as HTMLElement
const rowButton = (name: string) => screen.getByText(name).closest('button') as HTMLButtonElement
const heading = (title: string) => screen.getByText(title).closest('button') as HTMLButtonElement
const pointer = (y: number, more: Record<string, unknown> = {}) => ({ button: 0, isPrimary: true, pointerId: 1, pointerType: 'mouse', clientX: 50, clientY: y, ...more })
const savedNames = () => workspace.reorder.mock.calls.map(([next]) => next.map((c) => c.name))

/** Press on `from` at its height, travel to `to`, let go. */
function dragTo(from: HTMLElement, start: number, to: number) {
  fireEvent.pointerDown(from, pointer(start))
  fireEvent.pointerMove(window, pointer(to))
  fireEvent.pointerUp(window, pointer(to))
}

beforeAll(async () => {
  await startI18n('en')
  await changeLanguage('en')
})

beforeEach(() => {
  // Lab holds web, db and cache; nas has no group; one more is shared by somebody else.
  workspace.connections = [connection(1, 'web', 'Lab'), connection(2, 'db', 'Lab'), connection(3, 'cache', 'Lab'), connection(4, 'nas'), connection(5, 'theirs', 'Lab', 'anna')]
  workspace.manualOrder = false
  layOut()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('the list of connections', () => {
  it('shows the headings where their first connection stands, the shared ones under one of their own', () => {
    render(<ConnectionList onEdit={vi.fn()} onNew={vi.fn()} />)
    const sections = [...document.querySelectorAll<HTMLElement>('[data-order-group]')]
    expect(sections.map((section) => section.querySelector('button')?.textContent)).toEqual(['Lab3', 'No group1', 'Shared with me1'])
    expect([...document.querySelectorAll('[data-order-item] .truncate.text-sm')].map((name) => name.textContent)).toEqual(['web', 'db', 'cache', 'nas', 'theirs'])
  })

  it('still opens a connection on a click, and on a press that hardly travels', () => {
    render(<ConnectionList onEdit={vi.fn()} onNew={vi.fn()} />)
    fireEvent.pointerDown(row('db'), pointer(60))
    fireEvent.pointerMove(window, pointer(62))
    fireEvent.pointerUp(window, pointer(62))
    fireEvent.click(rowButton('db'))
    expect(workspace.openConnection).toHaveBeenCalledWith(2)
    expect(workspace.reorder).not.toHaveBeenCalled()
  })
})

describe('dragging in the list', () => {
  it('moves a row under its heading and hands the whole list to be saved', () => {
    render(<ConnectionList onEdit={vi.fn()} onNew={vi.fn()} />)
    dragTo(row('cache'), 100, 10)
    expect(savedNames()).toEqual([['cache', 'web', 'db', 'nas', 'theirs']])
  })

  it('shows a line where the row would land, and none where it would stay', () => {
    render(<ConnectionList onEdit={vi.fn()} onNew={vi.fn()} />)
    fireEvent.pointerDown(row('web'), pointer(20))
    fireEvent.pointerMove(window, pointer(30))
    expect(document.querySelector('[data-drop-line]')).toBeNull()
    expect(row('web').className).toContain('opacity-40')
    fireEvent.pointerMove(window, pointer(70))
    const line = document.querySelector<HTMLElement>('[data-drop-line]')
    expect(line?.dataset.dropLine).toBe('before')
    expect(line?.closest('li')).toBe(row('cache'))
    fireEvent.pointerMove(window, pointer(110))
    expect(document.querySelector<HTMLElement>('[data-drop-line]')?.dataset.dropLine).toBe('after')
    fireEvent.pointerUp(window, pointer(110))
    expect(document.querySelector('[data-drop-line]')).toBeNull()
    expect(row('web').className).not.toContain('opacity-40')
    expect(savedNames()).toEqual([['db', 'cache', 'web', 'nas', 'theirs']])
  })

  it('does not open the connection the row was let go over', () => {
    render(<ConnectionList onEdit={vi.fn()} onNew={vi.fn()} />)
    dragTo(row('cache'), 100, 10)
    fireEvent.click(rowButton('cache'))
    expect(workspace.openConnection).not.toHaveBeenCalled()
    // Only the click of that release is swallowed, the next one counts again.
    fireEvent.click(rowButton('cache'))
    expect(workspace.openConnection).toHaveBeenCalledTimes(1)
  })

  it('keeps a row under its own heading, and shows no line under another one', () => {
    render(<ConnectionList onEdit={vi.fn()} onNew={vi.fn()} />)
    fireEvent.pointerDown(row('nas'), pointer(140))
    fireEvent.pointerMove(window, pointer(10))
    expect(row('nas').className).toContain('opacity-40')
    expect(document.querySelector('[data-drop-line]')).toBeNull()
    fireEvent.pointerUp(window, pointer(10))
    dragTo(row('theirs'), 180, 10)
    expect(workspace.reorder).not.toHaveBeenCalled()
  })

  it('moves a whole group by its heading', () => {
    render(<ConnectionList onEdit={vi.fn()} onNew={vi.fn()} />)
    dragTo(heading('Lab'), 10, 150)
    expect(savedNames()).toEqual([['nas', 'web', 'db', 'cache', 'theirs']])
    // The release does not fold the group either.
    fireEvent.click(heading('Lab'))
    expect(heading('Lab').getAttribute('aria-expanded')).toBe('true')
  })

  it('is called off by Escape and by letting go far beside the list', () => {
    render(<ConnectionList onEdit={vi.fn()} onNew={vi.fn()} />)
    fireEvent.pointerDown(row('cache'), pointer(100))
    fireEvent.pointerMove(window, pointer(10))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(row('cache').className).not.toContain('opacity-40')
    // Still held, the row follows no more; and letting go over it does not open it.
    fireEvent.pointerMove(window, pointer(20))
    expect(document.querySelector('[data-drop-line]')).toBeNull()
    fireEvent.pointerUp(window, pointer(20))
    fireEvent.click(rowButton('cache'))
    expect(workspace.openConnection).not.toHaveBeenCalled()
    fireEvent.pointerDown(row('cache'), pointer(100))
    fireEvent.pointerMove(window, pointer(10, { clientX: 600 }))
    fireEvent.pointerUp(window, pointer(10, { clientX: 600 }))
    expect(workspace.reorder).not.toHaveBeenCalled()
  })

  it('never starts on the button of the menu, with another mouse button, or during a search', () => {
    render(<ConnectionList onEdit={vi.fn()} onNew={vi.fn()} />)
    dragTo(screen.getByLabelText('More about cache'), 100, 10)
    fireEvent.pointerDown(row('cache'), pointer(100, { button: 2 }))
    fireEvent.pointerMove(window, pointer(10))
    fireEvent.pointerUp(window, pointer(10))
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'c' } })
    dragTo(row('cache'), 100, 10)
    expect(workspace.reorder).not.toHaveBeenCalled()
  })

  it('needs a finger to rest on the row first, so that a swipe still scrolls', () => {
    vi.useFakeTimers()
    render(<ConnectionList onEdit={vi.fn()} onNew={vi.fn()} />)
    const finger = (y: number) => pointer(y, { pointerType: 'touch' })
    // A swipe: the finger travels at once.
    fireEvent.pointerDown(row('cache'), finger(100))
    fireEvent.pointerMove(window, finger(60))
    fireEvent.pointerMove(window, finger(10))
    fireEvent.pointerUp(window, finger(10))
    expect(workspace.reorder).not.toHaveBeenCalled()
    // Resting first: the row is held, and then it follows the finger.
    fireEvent.pointerDown(row('cache'), finger(100))
    act(() => void vi.advanceTimersByTime(349))
    expect(row('cache').className).not.toContain('opacity-40')
    act(() => void vi.advanceTimersByTime(1))
    expect(row('cache').className).toContain('opacity-40')
    fireEvent.pointerMove(window, finger(10))
    fireEvent.pointerUp(window, finger(10))
    expect(savedNames()).toEqual([['cache', 'web', 'db', 'nas', 'theirs']])
  })

  it('ends without a move when the browser takes the finger for scrolling', () => {
    vi.useFakeTimers()
    render(<ConnectionList onEdit={vi.fn()} onNew={vi.fn()} />)
    fireEvent.pointerDown(row('cache'), pointer(100, { pointerType: 'touch' }))
    fireEvent.pointerCancel(window, pointer(100, { pointerType: 'touch' }))
    act(() => void vi.advanceTimersByTime(400))
    expect(row('cache').className).not.toContain('opacity-40')
    expect(workspace.reorder).not.toHaveBeenCalled()
  })
})

describe('moving with the keyboard', () => {
  it('takes a row one step with Alt and an arrow, and says where it went', () => {
    render(<ConnectionList onEdit={vi.fn()} onNew={vi.fn()} />)
    fireEvent.keyDown(rowButton('db'), { key: 'ArrowUp', altKey: true })
    expect(savedNames()).toEqual([['db', 'web', 'cache', 'nas', 'theirs']])
    expect(screen.getByRole('status').textContent).toBe('db is now number 1 of 3.')
  })

  it('stops at the ends of the heading and ignores an arrow without Alt', () => {
    render(<ConnectionList onEdit={vi.fn()} onNew={vi.fn()} />)
    fireEvent.keyDown(rowButton('web'), { key: 'ArrowUp', altKey: true })
    fireEvent.keyDown(rowButton('cache'), { key: 'ArrowDown', altKey: true })
    fireEvent.keyDown(rowButton('db'), { key: 'ArrowDown' })
    fireEvent.keyDown(rowButton('db'), { key: 'ArrowDown', altKey: true, shiftKey: true })
    expect(workspace.reorder).not.toHaveBeenCalled()
  })

  it('takes a whole group one step from its heading', () => {
    render(<ConnectionList onEdit={vi.fn()} onNew={vi.fn()} />)
    fireEvent.keyDown(heading('No group'), { key: 'ArrowUp', altKey: true })
    expect(savedNames()).toEqual([['nas', 'web', 'db', 'cache', 'theirs']])
    expect(screen.getByRole('status').textContent).toBe('No group is now number 1 of 3.')
  })

  it('does nothing during a search', () => {
    render(<ConnectionList onEdit={vi.fn()} onNew={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'e' } })
    fireEvent.keyDown(rowButton('web'), { key: 'ArrowDown', altKey: true })
    expect(workspace.reorder).not.toHaveBeenCalled()
  })

  it('leaves the focus on the row that moved', () => {
    const { rerender } = render(<ConnectionList onEdit={vi.fn()} onNew={vi.fn()} />)
    rowButton('db').focus()
    fireEvent.keyDown(rowButton('db'), { key: 'ArrowUp', altKey: true })
    // The page shows the new order at once; the focus was on something else in between.
    rowButton('web').focus()
    workspace.connections = workspace.reorder.mock.calls[0][0]
    rerender(<ConnectionList onEdit={vi.fn()} onNew={vi.fn()} />)
    expect(document.activeElement).toBe(rowButton('db'))
  })
})

describe('the menu of a row', () => {
  function menuOf(name: string) {
    fireEvent.click(screen.getByLabelText(`More about ${name}`))
    return within(screen.getByRole('menu'))
  }

  it('moves the row up or down, and offers no step that leads nowhere', () => {
    render(<ConnectionList onEdit={vi.fn()} onNew={vi.fn()} />)
    const first = menuOf('web')
    expect((first.getByText('Move up').closest('button') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(first.getByText('Move down'))
    expect(savedNames()).toEqual([['db', 'web', 'cache', 'nas', 'theirs']])
    expect(screen.queryByRole('menu')).toBeNull()
    const last = menuOf('cache')
    expect((last.getByText('Move down').closest('button') as HTMLButtonElement).disabled).toBe(true)
    expect((last.getByText('Move up').closest('button') as HTMLButtonElement).disabled).toBe(false)
  })

  it('has no such entries during a search', () => {
    render(<ConnectionList onEdit={vi.fn()} onNew={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'web' } })
    const menu = menuOf('web')
    expect(menu.queryByText('Move up')).toBeNull()
    expect(menu.getByText('Connect')).toBeTruthy()
  })
})

describe('going back to the order by name', () => {
  it('is only offered while the list is in an order of its own', () => {
    render(<ConnectionList onEdit={vi.fn()} onNew={vi.fn()} />)
    expect(screen.queryByLabelText('Sort by name')).toBeNull()
  })

  it('asks first, and gives the order up only on yes', async () => {
    workspace.manualOrder = true
    render(<ConnectionList onEdit={vi.fn()} onNew={vi.fn()} />)
    fireEvent.click(screen.getByLabelText('Sort by name'))
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByText(/the order you made yourself is lost/)).toBeTruthy()
    fireEvent.click(dialog.getByText('Cancel'))
    expect(workspace.sortByName).not.toHaveBeenCalled()
    fireEvent.click(screen.getByLabelText('Sort by name'))
    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Sort by name' }))
    })
    expect(workspace.sortByName).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('says so when the server refuses a new order', async () => {
    workspace.reorder.mockRejectedValueOnce(new Error('no'))
    render(<ConnectionList onEdit={vi.fn()} onNew={vi.fn()} />)
    await act(async () => {
      fireEvent.keyDown(rowButton('db'), { key: 'ArrowUp', altKey: true })
    })
    expect(notify).toHaveBeenCalledTimes(1)
  })
})
