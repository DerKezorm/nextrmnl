import { describe, expect, it } from 'vitest'

import type { Connection } from '../api/types'
import { dropPlace, headings, moveConnection, moveHeading, placeOfConnection, placeOfHeading, stepConnection, stepHeading } from './listOrder'

function connection(id: number, name: string, group = '', sharedBy: string | null = null): Connection {
  return { id, name, group, shared_by: sharedBy } as Connection
}

const web = connection(1, 'web', 'Lab')
const db = connection(2, 'db', 'Lab')
const cache = connection(3, 'cache', 'Lab')
const nas = connection(4, 'nas')
const app = connection(5, 'app', 'Cloud')
const list = [web, db, cache, nas, app]

const names = (connections: Connection[] | null) => connections?.map((c) => c.name) ?? null

describe('the headings of the list', () => {
  it('stand where their first connection stands, each with its connections in the order of the list', () => {
    const found = headings([web, nas, app, db])
    expect(found.map((heading) => [heading.key, names(heading.items)])).toEqual([
      ['g:Lab', ['web', 'db']],
      ['g:', ['nas']],
      ['g:Cloud', ['app']],
    ])
  })

  it('keep what others share under one heading of its own, whatever group the owner has it in', () => {
    const theirs = connection(8, 'theirs', 'Lab', 'anna')
    const more = connection(9, 'more', 'Elsewhere', 'ben')
    const found = headings([web, theirs, more])
    expect(found.map((heading) => [heading.key, heading.shared, names(heading.items)])).toEqual([
      ['g:Lab', false, ['web']],
      ['shared', true, ['theirs', 'more']],
    ])
  })

  it('do not confuse a group that is called like the shared heading with it', () => {
    const found = headings([connection(1, 'own', 'shared'), connection(2, 'theirs', '', 'anna')])
    expect(found.map((heading) => heading.key)).toEqual(['g:shared', 'shared'])
  })
})

describe('moving a connection', () => {
  it('puts it before or after another one under the same heading', () => {
    expect(names(moveConnection(list, 3, 1, 'before'))).toEqual(['cache', 'web', 'db', 'nas', 'app'])
    expect(names(moveConnection(list, 1, 3, 'after'))).toEqual(['db', 'cache', 'web', 'nas', 'app'])
    expect(names(moveConnection(list, 1, 3, 'before'))).toEqual(['db', 'web', 'cache', 'nas', 'app'])
    expect(names(moveConnection(list, 3, 1, 'after'))).toEqual(['web', 'cache', 'db', 'nas', 'app'])
  })

  it('changes nothing next to where it already is, onto itself, or across headings', () => {
    expect(moveConnection(list, 2, 1, 'after')).toBeNull()
    expect(moveConnection(list, 2, 3, 'before')).toBeNull()
    expect(moveConnection(list, 2, 2, 'before')).toBeNull()
    expect(moveConnection(list, 2, 2, 'after')).toBeNull()
    expect(moveConnection(list, 1, 4, 'before')).toBeNull()
    expect(moveConnection(list, 99, 1, 'before')).toBeNull()
  })

  it('leaves the given list as it was', () => {
    moveConnection(list, 3, 1, 'before')
    expect(names(list)).toEqual(['web', 'db', 'cache', 'nas', 'app'])
  })

  it('hands back the headings in one piece each, also when the list came with them mixed', () => {
    const mixed = [web, nas, db, app, cache]
    expect(names(moveConnection(mixed, 3, 1, 'before'))).toEqual(['cache', 'web', 'db', 'nas', 'app'])
  })

  it('steps up and down, and stops at both ends of its heading', () => {
    expect(names(stepConnection(list, 2, -1))).toEqual(['db', 'web', 'cache', 'nas', 'app'])
    expect(names(stepConnection(list, 2, 1))).toEqual(['web', 'cache', 'db', 'nas', 'app'])
    expect(stepConnection(list, 1, -1)).toBeNull()
    expect(stepConnection(list, 3, 1)).toBeNull()
    expect(stepConnection(list, 4, 1)).toBeNull()
  })
})

describe('moving a heading', () => {
  it('takes everything under it along', () => {
    expect(names(moveHeading(list, 'g:Cloud', 'g:Lab', 'before'))).toEqual(['app', 'web', 'db', 'cache', 'nas'])
    expect(names(moveHeading(list, 'g:Lab', 'g:Cloud', 'after'))).toEqual(['nas', 'app', 'web', 'db', 'cache'])
    expect(names(moveHeading(list, 'g:Lab', 'g:', 'after'))).toEqual(['nas', 'web', 'db', 'cache', 'app'])
  })

  it('changes nothing next to where it already is', () => {
    expect(moveHeading(list, 'g:', 'g:Lab', 'after')).toBeNull()
    expect(moveHeading(list, 'g:', 'g:Cloud', 'before')).toBeNull()
    expect(moveHeading(list, 'g:', 'g:', 'after')).toBeNull()
    expect(moveHeading(list, 'g:Nowhere', 'g:Lab', 'before')).toBeNull()
  })

  it('steps up and down, and stops at both ends of the list', () => {
    expect(names(stepHeading(list, 'g:', -1))).toEqual(['nas', 'web', 'db', 'cache', 'app'])
    expect(names(stepHeading(list, 'g:', 1))).toEqual(['web', 'db', 'cache', 'app', 'nas'])
    expect(stepHeading(list, 'g:Lab', -1)).toBeNull()
    expect(stepHeading(list, 'g:Cloud', 1)).toBeNull()
  })
})

describe('the place something ended up at', () => {
  it('counts from one, a connection under its heading and a heading among the headings', () => {
    expect(placeOfConnection(list, 2)).toEqual({ position: 2, count: 3 })
    expect(placeOfConnection(list, 4)).toEqual({ position: 1, count: 1 })
    expect(placeOfConnection(list, 99)).toBeNull()
    expect(placeOfHeading(list, 'g:Cloud')).toEqual({ position: 3, count: 3 })
    expect(placeOfHeading(list, 'g:Nowhere')).toBeNull()
  })
})

describe('where a drag would drop', () => {
  // Three rows of 40 pixels, one below the other.
  const boxes = [
    { id: 'a', top: 0, bottom: 40 },
    { id: 'b', top: 40, bottom: 80 },
    { id: 'c', top: 80, bottom: 120 },
  ]

  it('is before the first row whose middle lies below the pointer, else after the last one', () => {
    expect(dropPlace(boxes, 10, 'c')).toEqual({ id: 'a', side: 'before' })
    expect(dropPlace(boxes, 30, 'c')).toEqual({ id: 'b', side: 'before' })
    expect(dropPlace(boxes, 59, 'c')).toEqual({ id: 'b', side: 'before' })
    expect(dropPlace(boxes, 61, 'a')).toEqual({ id: 'c', side: 'before' })
    expect(dropPlace(boxes, 101, 'a')).toEqual({ id: 'c', side: 'after' })
    expect(dropPlace(boxes, 500, 'a')).toEqual({ id: 'c', side: 'after' })
    expect(dropPlace(boxes, -500, 'c')).toEqual({ id: 'a', side: 'before' })
  })

  it('is nowhere while the dragged row would stay where it is', () => {
    // Above its own middle and below it, up to the middle of the next row.
    expect(dropPlace(boxes, 59, 'a')).toBeNull()
    expect(dropPlace(boxes, 45, 'b')).toBeNull()
    expect(dropPlace(boxes, 75, 'b')).toBeNull()
    expect(dropPlace(boxes, 99, 'b')).toBeNull()
    expect(dropPlace(boxes, 21, 'b')).toBeNull()
    expect(dropPlace(boxes, 19, 'b')).toEqual({ id: 'a', side: 'before' })
    expect(dropPlace(boxes, 101, 'b')).toEqual({ id: 'c', side: 'after' })
    expect(dropPlace(boxes, 500, 'c')).toBeNull()
    expect(dropPlace(boxes, -500, 'a')).toBeNull()
  })

  it('is nowhere without rows', () => {
    expect(dropPlace([], 10, 'a')).toBeNull()
  })
})
