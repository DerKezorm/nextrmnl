/**
 * The list in an order of one's own: which heading a connection stands under, and what the list looks like after
 * a connection or a whole group moved. The server keeps the result as one list of ids.
 */

import type { Connection } from '../api/types'

/** The heading for what other accounts share. No group can have this key: the keys of groups start with `g:`. */
export const SHARED_KEY = 'shared'

export interface Heading {
  key: string
  /** The name of the group. Empty for connections without a group and for the shared ones. */
  group: string
  shared: boolean
  items: Connection[]
}

export type Side = 'before' | 'after'

export interface DropPlace {
  id: string
  side: Side
}

export interface Box {
  id: string
  top: number
  bottom: number
}

export function headingKey(connection: Connection): string {
  return connection.shared_by ? SHARED_KEY : `g:${connection.group}`
}

/** The headings in the order of the list: each stands where its first connection stands. */
export function headings(connections: Connection[]): Heading[] {
  const byKey = new Map<string, Heading>()
  for (const connection of connections) {
    const key = headingKey(connection)
    const heading = byKey.get(key)
    if (heading) heading.items.push(connection)
    else byKey.set(key, { key, group: connection.shared_by ? '' : connection.group, shared: Boolean(connection.shared_by), items: [connection] })
  }
  return [...byKey.values()]
}

function flat(list: Heading[]): Connection[] {
  return list.flatMap((heading) => heading.items)
}

/** `items` with the one at `from` put next to the one at `target`. Null when that changes nothing. */
function placed<T>(items: T[], from: number, target: number, side: Side): T[] | null {
  if (from < 0 || target < 0) return null
  let to = side === 'before' ? target : target + 1
  if (from < to) to -= 1
  if (to === from) return null
  const next = [...items]
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)
  return next
}

/** The list after a connection moved next to another one under the same heading. Null when nothing changes. */
export function moveConnection(connections: Connection[], id: number, targetId: number, side: Side): Connection[] | null {
  const list = headings(connections)
  const heading = list.find((entry) => entry.items.some((c) => c.id === id))
  if (!heading) return null
  const items = placed(
    heading.items,
    heading.items.findIndex((c) => c.id === id),
    heading.items.findIndex((c) => c.id === targetId),
    side,
  )
  if (!items) return null
  heading.items = items
  return flat(list)
}

/** The list after a heading moved, with everything under it, next to another one. Null when nothing changes. */
export function moveHeading(connections: Connection[], key: string, targetKey: string, side: Side): Connection[] | null {
  const list = headings(connections)
  const next = placed(
    list,
    list.findIndex((entry) => entry.key === key),
    list.findIndex((entry) => entry.key === targetKey),
    side,
  )
  return next ? flat(next) : null
}

/** One step up or down under its heading, for the keyboard and the menu. Null at the end of the way. */
export function stepConnection(connections: Connection[], id: number, by: -1 | 1): Connection[] | null {
  const heading = headings(connections).find((entry) => entry.items.some((c) => c.id === id))
  if (!heading) return null
  const neighbour = heading.items[heading.items.findIndex((c) => c.id === id) + by]
  return neighbour ? moveConnection(connections, id, neighbour.id, by < 0 ? 'before' : 'after') : null
}

/** One step up or down for a heading. Null at the end of the way. */
export function stepHeading(connections: Connection[], key: string, by: -1 | 1): Connection[] | null {
  const list = headings(connections)
  const neighbour = list[list.findIndex((entry) => entry.key === key) + by]
  return neighbour ? moveHeading(connections, key, neighbour.key, by < 0 ? 'before' : 'after') : null
}

/** Where a connection stands under its heading, counted from one, for the sentence that says where it went. */
export function placeOfConnection(connections: Connection[], id: number): { position: number; count: number } | null {
  const heading = headings(connections).find((entry) => entry.items.some((c) => c.id === id))
  return heading ? { position: heading.items.findIndex((c) => c.id === id) + 1, count: heading.items.length } : null
}

/** Where a heading stands among the headings, counted from one. */
export function placeOfHeading(connections: Connection[], key: string): { position: number; count: number } | null {
  const list = headings(connections)
  const index = list.findIndex((entry) => entry.key === key)
  return index < 0 ? null : { position: index + 1, count: list.length }
}

/**
 * Where something dragged to the height `y` would land among boxes stacked from top to bottom: before the first
 * one whose middle lies below `y`, else after the last. Null where dropping `dragged` would change nothing.
 */
export function dropPlace(boxes: Box[], y: number, dragged: string): DropPlace | null {
  if (boxes.length === 0) return null
  let slot = boxes.findIndex((box) => y < (box.top + box.bottom) / 2)
  if (slot < 0) slot = boxes.length
  const own = boxes.findIndex((box) => box.id === dragged)
  // The gap above the dragged one and the gap below it are where it already is.
  if (own >= 0 && (slot === own || slot === own + 1)) return null
  return slot < boxes.length ? { id: boxes[slot].id, side: 'before' } : { id: boxes[boxes.length - 1].id, side: 'after' }
}
