/**
 * Dragging rows and headings of the list into another order, with the mouse, a pen or a finger.
 *
 * Built on pointer events, not on the browser's own drag and drop: that one does not start on a button in every
 * browser, and it has no way to tell a finger that scrolls from a finger that drags. Here a finger has to rest on
 * the row for a moment first; a swipe still scrolls the list.
 */

import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, RefObject } from 'react'

import { dropPlace, type Box, type DropPlace } from '../../lib/listOrder'

export type DragKind = 'item' | 'group'

export interface Dragged {
  kind: DragKind
  id: string
}

/** How far the pointer travels before a press becomes a drag. Below it, it stays a click. */
const START_DISTANCE = 5
/** How long a finger rests before it holds the row, and how far it may slip meanwhile. */
const HOLD_MS = 350
const HOLD_SLIP = 10
/** This close to the upper or lower edge of the list, the list scrolls along. */
const EDGE = 32
const SCROLL_STEP = 9
/** This far to the side of the list, the drop is called off. */
const SIDEWAYS = 64
/** The click of a release follows it at once, after a finger a little later. Then nothing is swallowed any more. */
const CLICK_MS = 500

interface Press extends Dragged {
  /** Rows only move under their own heading. */
  scope: string
  pointerId: number
  touch: boolean
  startX: number
  startY: number
  x: number
  y: number
  started: boolean
  /** Escape was pressed: nothing moves any more, but the press lasts until the pointer lets go. */
  calledOff: boolean
  timer: number | null
}

interface Surroundings {
  root: () => HTMLElement | null
  enabled: () => boolean
  show: (dragged: Dragged | null, place: DropPlace | null) => void
  drop: (dragged: Dragged, place: DropPlace) => void
}

function boxesOf(root: HTMLElement, press: Press): Box[] {
  const elements = [...root.querySelectorAll<HTMLElement>(press.kind === 'item' ? '[data-order-item]' : '[data-order-group]')]
  return elements
    .filter((element) => press.kind === 'group' || element.dataset.orderScope === press.scope)
    .map((element) => {
      const rect = element.getBoundingClientRect()
      return { id: (press.kind === 'item' ? element.dataset.orderItem : element.dataset.orderGroup) ?? '', top: rect.top, bottom: rect.bottom }
    })
}

function createDrag(around: Surroundings) {
  let press: Press | null = null
  let place: DropPlace | null = null
  let scroll = 0
  let frame = 0
  let unswallow: (() => void) | null = null

  function locate(): void {
    const root = around.root()
    if (!press || !press.started || press.calledOff || !root) return
    const bounds = root.getBoundingClientRect()
    const beside = press.x < bounds.left - SIDEWAYS || press.x > bounds.right + SIDEWAYS
    place = beside ? null : dropPlace(boxesOf(root, press), press.y, press.id)
    around.show({ kind: press.kind, id: press.id }, place)
    scroll = beside ? 0 : press.y < bounds.top + EDGE ? -SCROLL_STEP : press.y > bounds.bottom - EDGE ? SCROLL_STEP : 0
    if (scroll !== 0 && frame === 0) frame = window.requestAnimationFrame(scrollOn)
  }

  // Near an edge the list keeps scrolling while the pointer rests there, and the place under it follows.
  function scrollOn(): void {
    frame = 0
    const root = around.root()
    if (!press || !root || scroll === 0) return
    const before = root.scrollTop
    root.scrollTop += scroll
    if (root.scrollTop !== before) locate()
  }

  function start(): void {
    if (!press) return
    press.started = true
    locate()
  }

  function onMove(event: PointerEvent): void {
    if (!press || event.pointerId !== press.pointerId) return
    press.x = event.clientX
    press.y = event.clientY
    const travelled = Math.hypot(press.x - press.startX, press.y - press.startY)
    if (!press.started) {
      if (press.touch) {
        // Moving before the hold is a swipe, and the list scrolls.
        if (travelled > HOLD_SLIP) end(false)
        return
      }
      if (travelled < START_DISTANCE) return
      press.started = true
    }
    locate()
  }

  function onUp(event: PointerEvent): void {
    if (press && event.pointerId === press.pointerId) end(true)
  }

  function onCancel(event: PointerEvent): void {
    if (press && event.pointerId === press.pointerId) end(false)
  }

  function onKey(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || !press?.started || press.calledOff) return
    // Escape calls the drag off, and nothing behind it (the floating list, a dialog) closes on the same key.
    event.preventDefault()
    event.stopPropagation()
    press.calledOff = true
    place = null
    scroll = 0
    around.show(null, null)
  }

  function onMenu(event: Event): void {
    // A resting finger would otherwise open the browser's menu for a long press.
    if (press?.touch) event.preventDefault()
  }

  /**
   * The release ends a drag; it must not also open the connection or fold the group under the pointer. The click
   * of the release is the first one before the next press, and it comes soon or not at all.
   */
  function swallowClick(): void {
    unswallow?.()
    const swallow = (event: MouseEvent) => {
      event.preventDefault()
      event.stopPropagation()
      stop()
    }
    const stop = () => {
      window.removeEventListener('click', swallow, true)
      window.removeEventListener('pointerdown', stop, true)
      window.clearTimeout(timer)
      unswallow = null
    }
    const timer = window.setTimeout(stop, CLICK_MS)
    window.addEventListener('click', swallow, true)
    window.addEventListener('pointerdown', stop, true)
    unswallow = stop
  }

  function end(commit: boolean): void {
    const ended = press
    if (!ended) return
    press = null
    if (ended.timer !== null) window.clearTimeout(ended.timer)
    if (frame !== 0) window.cancelAnimationFrame(frame)
    frame = 0
    scroll = 0
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onCancel)
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('contextmenu', onMenu, true)
    const landed = place
    place = null
    if (!ended.started) return
    swallowClick()
    around.show(null, null)
    if (commit && landed && !ended.calledOff) around.drop({ kind: ended.kind, id: ended.id }, landed)
  }

  return {
    press(event: ReactPointerEvent, kind: DragKind, id: string, scope = ''): void {
      if (press || !around.enabled() || event.button !== 0 || !event.isPrimary) return
      const touch = event.pointerType === 'touch'
      const next: Press = { kind, id, scope, pointerId: event.pointerId, touch, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, started: false, calledOff: false, timer: null }
      press = next
      if (touch) {
        next.timer = window.setTimeout(() => {
          next.timer = null
          if (press === next) start()
        }, HOLD_MS)
        window.addEventListener('contextmenu', onMenu, true)
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onCancel)
      window.addEventListener('keydown', onKey, true)
    },
    /** A drag is under way: the list must not scroll under the finger that holds a row. */
    holding: (): boolean => Boolean(press?.started),
    /** The list goes away: nothing of a drag stays behind. */
    cancel: (): void => {
      end(false)
      unswallow?.()
    },
  }
}

/**
 * `press` goes on `onPointerDown` of everything that can be dragged. Rows carry `data-order-item` and the key of
 * their heading as `data-order-scope`, headings `data-order-group`; `place` says where a line belongs.
 */
export function useReorderDrag(list: RefObject<HTMLElement | null>, enabled: boolean, onDrop: (dragged: Dragged, place: DropPlace) => void) {
  const [shown, setShown] = useState<{ dragged: Dragged | null; place: DropPlace | null }>({ dragged: null, place: null })
  const latest = useRef({ enabled, onDrop })
  latest.current = { enabled, onDrop }

  const [drag] = useState(() =>
    createDrag({
      root: () => list.current,
      enabled: () => latest.current.enabled,
      show: (dragged, place) =>
        setShown((current) =>
          current.dragged?.id === dragged?.id && current.dragged?.kind === dragged?.kind && current.place?.id === place?.id && current.place?.side === place?.side ? current : { dragged, place },
        ),
      drop: (dragged, place) => latest.current.onDrop(dragged, place),
    }),
  )

  useEffect(() => () => drag.cancel(), [drag])

  useEffect(() => {
    const root = list.current
    if (!root) return
    // Not passive: only so can a held row keep the list from scrolling under the finger.
    const hold = (event: TouchEvent) => {
      if (drag.holding() && event.cancelable) event.preventDefault()
    }
    root.addEventListener('touchmove', hold, { passive: false })
    return () => root.removeEventListener('touchmove', hold)
  }, [drag, list])

  // While something is dragged, the pointer shows it everywhere and no text gets marked on the way.
  const dragging = shown.dragged !== null
  useEffect(() => {
    if (!dragging) return
    document.body.classList.add('nt-reordering')
    return () => document.body.classList.remove('nt-reordering')
  }, [dragging])

  return { press: drag.press, dragged: shown.dragged, place: shown.place }
}
