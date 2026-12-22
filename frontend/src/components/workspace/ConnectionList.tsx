import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

import { api, errorMessage } from '../../api/client'
import type { Connection, Reach } from '../../api/types'
import { useWorkspace } from '../../state/workspace'
import { Dialog } from '../Dialog'
import { useNotice } from '../Notice'
import { Symbol } from '../Symbol'
import { Banner, Button } from '../ui'
import { writeClipboard } from '../../lib/clipboard'
import { formatDateTime } from '../../lib/format'
import { headings, moveConnection, moveHeading, placeOfConnection, placeOfHeading, stepConnection, stepHeading, type Heading, type Side } from '../../lib/listOrder'
import { ImportDialog } from './ImportDialog'
import { useReorderDrag } from './useReorderDrag'

function ReachDot({ reach }: { reach: Reach }) {
  const { t } = useTranslation()
  const tone = reach === 'up' ? 'bg-ok-500' : reach === 'down' ? 'bg-bad-500' : 'bg-mist-600'
  const label = t(`reach.${reach}`)
  return <span className={'h-2 w-2 shrink-0 rounded-full ' + tone} title={label} aria-label={label} role="img" />
}

const MENU_WIDTH = 208
const MENU_ITEM_HEIGHT = 36
const MENU_PADDING = 8

/** Which way a row can still go under its heading, and the step itself. */
interface RowMove {
  up: boolean
  down: boolean
  by: (step: -1 | 1) => void
}

/** Alt with an arrow moves the row or the heading that has the focus. */
function stepOf(event: ReactKeyboardEvent): -1 | 1 | null {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null
  return event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : null
}

/** The line that shows where the dragged row or group would land. */
function DropLine({ side, between }: { side: Side; between: 'rows' | 'groups' }) {
  const offset = between === 'rows' ? (side === 'before' ? '-top-0.5' : '-bottom-0.5') : side === 'before' ? '-top-1.5' : '-bottom-1.5'
  return <span aria-hidden="true" data-drop-line={side} className={'pointer-events-none absolute inset-x-2 z-10 h-0.5 rounded-full bg-accent-400 ' + offset} />
}

/**
 * The menu for a row. It is attached to `body`, not inside the list: the list clips anything that
 * extends past its edge, and in the floating version with two connections only the first entry was visible.
 */
function RowMenu({ connection, anchor, move, onEdit, onRemove, onClose }: { connection: Connection; anchor: DOMRect; move?: RowMove; onEdit: (share?: boolean) => void; onRemove: () => void; onClose: () => void }) {
  const { t } = useTranslation()
  const { openConnection } = useWorkspace()
  const notify = useNotice()
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    function onPointer(event: PointerEvent) {
      const target = event.target as HTMLElement
      // The button that opens the menu closes it itself. Otherwise it would close and immediately reopen.
      if (ref.current?.contains(target) || target.closest('[data-menu-toggle]')) return
      onClose()
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    // When scrolling or resizing, the position no longer matches; better to close it then.
    window.addEventListener('scroll', onClose, true)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onClose, true)
      window.removeEventListener('resize', onClose)
    }
  }, [onClose])

  const item = 'flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm hover:bg-ink-800'
  const own = !connection.shared_by
  const height = MENU_PADDING + MENU_ITEM_HEIGHT * (3 + (own ? 2 : 0) + (move ? 2 : 0))
  const upwards = anchor.bottom + height > window.innerHeight
  const style = {
    top: upwards ? Math.max(8, anchor.top - 4 - height) : anchor.bottom + 4,
    left: Math.max(8, Math.min(anchor.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8)),
    width: MENU_WIDTH,
  }
  return createPortal(
    <div ref={ref} role="menu" style={style} className="fixed z-50 rounded-xl border border-ink-700 bg-ink-850 p-1 shadow-2xl shadow-black/50">
      <button type="button" role="menuitem" className={item} onClick={() => { openConnection(connection.id); onClose() }}>
        <Symbol name="terminal" className="h-4 w-4 text-mist-500" />
        {t('list.connect')}
      </button>
      <button
        type="button"
        role="menuitem"
        className={item}
        onClick={() => {
          // A link for a bookmark or a dashboard. Opening it asks before connecting.
          void writeClipboard(`${window.location.origin}/connect/${connection.id}`).then((ok) => notify(ok ? t('list.linkCopied') : t('list.linkFailed')))
          onClose()
        }}
      >
        <Symbol name="link" className="h-4 w-4 text-mist-500" />
        {t('list.copyLink')}
      </button>
      <button type="button" role="menuitem" className={item} onClick={() => { onEdit(); onClose() }}>
        <Symbol name={own ? 'pencil' : 'info'} className="h-4 w-4 text-mist-500" />
        {own ? t('list.edit') : t('list.details')}
      </button>
      {own && (
        <button type="button" role="menuitem" className={item} onClick={() => { onEdit(true); onClose() }}>
          <Symbol name="share" className="h-4 w-4 text-mist-500" />
          {t('list.share')}
        </button>
      )}
      {move && (
        <>
          <button type="button" role="menuitem" disabled={!move.up} className={item + ' disabled:pointer-events-none disabled:opacity-40'} onClick={() => { move.by(-1); onClose() }}>
            <Symbol name="up" className="h-4 w-4 text-mist-500" />
            {t('list.moveUp')}
          </button>
          <button type="button" role="menuitem" disabled={!move.down} className={item + ' disabled:pointer-events-none disabled:opacity-40'} onClick={() => { move.by(1); onClose() }}>
            <Symbol name="down" className="h-4 w-4 text-mist-500" />
            {t('list.moveDown')}
          </button>
        </>
      )}
      {own && (
        <button type="button" role="menuitem" className={item + ' text-bad-500'} onClick={() => { onRemove(); onClose() }}>
          <Symbol name="trash" className="h-4 w-4" />
          {t('list.remove')}
        </button>
      )}
    </div>,
    document.body,
  )
}

/**
 * The connections by group. As a card next to the terminal, or collapsed as a
 * floating card over the terminal that closes again after a selection.
 *
 * Sorted by name until the account puts it in an order of its own: rows and groups can be dragged, moved with
 * Alt and an arrow key, and rows through their menu as well. The server keeps that order for the account.
 */
export function ConnectionList({
  onEdit,
  onNew,
  onPicked,
  floating = false,
  onClose,
}: {
  onEdit: (connection: Connection, share?: boolean) => void
  onNew: () => void
  onPicked?: () => void
  floating?: boolean
  onClose?: () => void
}) {
  const { t } = useTranslation()
  const notify = useNotice()
  const { connections, connectionsError, reloadConnections, manualOrder, reorder, sortByName, reach, sessions, activeId, openConnection, setListCollapsed } = useWorkspace()
  const [query, setQuery] = useState('')
  const [closedGroups, setClosedGroups] = useState<Set<string>>(new Set())
  const [menuFor, setMenuFor] = useState<{ id: number; anchor: DOMRect } | null>(null)
  const [removing, setRemoving] = useState<Connection | null>(null)
  const [busy, setBusy] = useState(false)
  const [importing, setImporting] = useState(false)
  const [resetting, setResetting] = useState(false)
  // Said to screen readers after a move; nobody else needs the sentence, the row is where it was put.
  const [announcement, setAnnouncement] = useState('')
  const scrollRef = useRef<HTMLDivElement>(null)
  // The row or heading that was moved with the keyboard keeps the focus, wherever it now stands.
  const refocus = useRef<string | null>(null)

  const activeConnection = sessions.find((s) => s.id === activeId)?.connectionId
  const openConnections = new Set(sessions.filter((s) => s.status === 'open' || s.status === 'connecting').map((s) => s.connectionId))

  const needle = query.trim().toLowerCase()
  // Only the whole list can be put in order: during a search most of it is out of sight.
  const canReorder = needle === ''

  const groups = useMemo(
    () => headings(connections.filter((c) => !needle || c.name.toLowerCase().includes(needle) || c.host.toLowerCase().includes(needle) || c.user.toLowerCase().includes(needle))),
    [connections, needle],
  )
  const titleOf = (heading: Heading) => (heading.shared ? t('list.sharedWithMe') : heading.group || t('list.noGroup'))

  function keep(next: Connection[], name: string, place: { position: number; count: number } | null) {
    if (place) setAnnouncement(t('list.moved', { name, ...place }))
    reorder(next).catch((error: unknown) => notify(errorMessage(error)))
  }

  /** `next` is the list after the move, or null when the move leads nowhere. */
  function moveRow(connection: Connection, next: Connection[] | null): boolean {
    if (next) keep(next, connection.name, placeOfConnection(next, connection.id))
    return next !== null
  }

  function moveGroup(heading: Heading, next: Connection[] | null): boolean {
    if (next) keep(next, titleOf(heading), placeOfHeading(next, heading.key))
    return next !== null
  }

  const drag = useReorderDrag(scrollRef, canReorder, (dragged, place) => {
    if (dragged.kind === 'item') {
      const connection = connections.find((c) => String(c.id) === dragged.id)
      if (connection) moveRow(connection, moveConnection(connections, connection.id, Number(place.id), place.side))
    } else {
      const heading = groups.find((entry) => entry.key === dragged.id)
      if (heading) moveGroup(heading, moveHeading(connections, heading.key, place.id, place.side))
    }
  })

  useLayoutEffect(() => {
    const wanted = refocus.current
    if (!wanted) return
    refocus.current = null
    const target = [...(scrollRef.current?.querySelectorAll<HTMLElement>('[data-order-focus]') ?? [])].find((element) => element.dataset.orderFocus === wanted)
    if (target && document.activeElement !== target) target.focus()
  }, [connections])

  async function backToNames() {
    setBusy(true)
    try {
      await sortByName()
      setResetting(false)
    } catch (error) {
      notify(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    if (!removing) return
    setBusy(true)
    try {
      await api.delete(`/api/connections/${removing.id}`)
      setRemoving(null)
      await reloadConnections()
    } catch (error) {
      notify(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const card = floating
    ? 'pointer-events-auto flex max-h-full w-80 max-w-[calc(100vw-3rem)] flex-col overflow-hidden rounded-2xl border border-ink-700 bg-ink-850/95 shadow-2xl shadow-black/60 backdrop-blur-xl'
    : 'flex h-full w-72 shrink-0 flex-col overflow-hidden rounded-2xl border border-ink-700 bg-ink-850/80 shadow-2xl shadow-black/30 backdrop-blur'

  return (
    <aside className={card} aria-label={t('list.title')}>
      <div className="flex items-center gap-2 border-b border-ink-700 p-2.5">
        <div className="relative min-w-0 flex-1">
          <Symbol name="search" className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-mist-600" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('list.search')}
            aria-label={t('list.search')}
            className="w-full rounded-full border border-ink-700 bg-ink-850 py-1.5 pr-3 pl-9 text-sm text-mist-100 placeholder:text-mist-600 focus:border-accent-500 focus:outline-none"
          />
        </div>
        <button type="button" onClick={onNew} className="rounded-full bg-accent-500 p-1.5 text-on-accent hover:bg-accent-400" title={t('list.new')} aria-label={t('list.new')}>
          <Symbol name="plus" />
        </button>
        {floating ? (
          <>
            <button
              type="button"
              onClick={() => {
                setListCollapsed(false)
                onClose?.()
              }}
              className="hidden rounded-full p-1.5 text-mist-500 hover:bg-ink-800 hover:text-mist-100 md:block"
              title={t('list.dock')}
              aria-label={t('list.dock')}
            >
              <Symbol name="pin" />
            </button>
            <button type="button" onClick={onClose} className="rounded-full p-1.5 text-mist-500 hover:bg-ink-800 hover:text-mist-100" title={t('common.close')} aria-label={t('common.close')}>
              <Symbol name="close" />
            </button>
          </>
        ) : (
          <button type="button" onClick={() => setListCollapsed(true)} className="rounded-full p-1.5 text-mist-500 hover:bg-ink-800 hover:text-mist-100" title={t('list.collapse')} aria-label={t('list.collapse')}>
            <Symbol name="chevronLeft" />
          </button>
        )}
      </div>

      <div ref={scrollRef} className="nt-scroll min-h-0 flex-1 overflow-y-auto p-2 select-none [-webkit-touch-callout:none]">
        {connectionsError && <div className="p-1"><Banner tone="bad">{connectionsError}</Banner></div>}
        {groups.length === 0 && !connectionsError && <p className="px-3 py-6 text-center text-sm text-mist-500">{connections.length === 0 ? t('list.empty') : t('list.nothingFound')}</p>}
        {groups.map((heading) => {
          const { key, items } = heading
          const closed = closedGroups.has(key)
          const groupDragged = drag.dragged?.kind === 'group' && drag.dragged.id === key
          return (
            <section key={key} data-order-group={key} className={'relative mb-2 ' + (groupDragged ? 'opacity-40' : '')}>
              {drag.dragged?.kind === 'group' && drag.place?.id === key && <DropLine side={drag.place.side} between="groups" />}
              <button
                type="button"
                aria-expanded={!closed}
                aria-keyshortcuts={canReorder ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
                data-order-focus={`group:${key}`}
                onPointerDown={(event) => drag.press(event, 'group', key)}
                onKeyDown={(event) => {
                  const step = stepOf(event)
                  if (step === null || !canReorder) return
                  event.preventDefault()
                  if (moveGroup(heading, stepHeading(connections, key, step))) refocus.current = `group:${key}`
                }}
                onClick={() =>
                  setClosedGroups((current) => {
                    const next = new Set(current)
                    if (next.has(key)) next.delete(key)
                    else next.add(key)
                    return next
                  })
                }
                className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-semibold tracking-wide text-mist-500 uppercase hover:text-mist-200"
              >
                <Symbol name={closed ? 'chevronRight' : 'chevronDown'} className="h-3.5 w-3.5" />
                {titleOf(heading)}
                <span className="ml-auto font-normal tabular-nums">{items.length}</span>
              </button>
              {!closed && (
                <ul className="flex flex-col gap-0.5">
                  {items.map((connection, index) => {
                    const active = activeConnection === connection.id
                    const running = openConnections.has(connection.id)
                    const rowDragged = drag.dragged?.kind === 'item' && drag.dragged.id === String(connection.id)
                    return (
                      <li
                        key={connection.id}
                        data-order-item={connection.id}
                        data-order-scope={key}
                        onPointerDown={(event) => {
                          // The menu button is pressed for its menu, never to drag the row.
                          if (!(event.target as HTMLElement).closest('[data-menu-toggle]')) drag.press(event, 'item', String(connection.id), key)
                        }}
                        className={'group relative ' + (rowDragged ? 'opacity-40' : '')}
                      >
                        {drag.dragged?.kind === 'item' && drag.place?.id === String(connection.id) && <DropLine side={drag.place.side} between="rows" />}
                        <button
                          type="button"
                          aria-keyshortcuts={canReorder ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
                          data-order-focus={`item:${connection.id}`}
                          onKeyDown={(event) => {
                            const step = stepOf(event)
                            if (step === null || !canReorder) return
                            event.preventDefault()
                            if (moveRow(connection, stepConnection(connections, connection.id, step))) refocus.current = `item:${connection.id}`
                          }}
                          onClick={() => {
                            openConnection(connection.id)
                            onPicked?.()
                          }}
                          className={
                            'flex w-full items-center gap-2.5 rounded-xl py-2 pr-9 pl-3 text-left transition-colors ' +
                            (active ? 'bg-accent-500/12 text-mist-100' : 'text-mist-300 hover:bg-ink-800 hover:text-mist-100')
                          }
                        >
                          <ReachDot reach={reach[connection.id]?.reach ?? 'unknown'} />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1.5">
                              <span className={'truncate text-sm font-medium ' + (active ? 'text-accent-400' : '')}>{connection.name}</span>
                              {connection.jump_id !== null && <Symbol name="jump" className="h-3.5 w-3.5 shrink-0 text-mist-600" />}
                              {(connection.shared_with.length > 0 || connection.shared_by) && <Symbol name="share" className="h-3.5 w-3.5 shrink-0 text-mist-600" />}
                            </span>
                            <span className="block truncate font-mono text-[11px] text-mist-600">
                              {connection.user}@{connection.host}
                              {connection.port !== 22 ? `:${connection.port}` : ''}
                            </span>
                            {connection.share_expires_at && (
                              <span className="block truncate text-[11px] text-warn-500">{t('expiry.shareEnds', { when: formatDateTime(connection.share_expires_at) })}</span>
                            )}
                          </span>
                          {running && <span className="rounded-full bg-accent-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-accent-400">{t('list.open')}</span>}
                        </button>
                        <button
                          type="button"
                          onClick={(event) =>
                            setMenuFor(menuFor?.id === connection.id ? null : { id: connection.id, anchor: event.currentTarget.getBoundingClientRect() })
                          }
                          aria-label={t('list.more', { name: connection.name })}
                          aria-haspopup="menu"
                          data-menu-toggle
                          aria-expanded={menuFor?.id === connection.id}
                          className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded-full p-1 text-mist-500 opacity-0 group-hover:opacity-100 hover:bg-ink-700 hover:text-mist-100 focus:opacity-100 aria-expanded:opacity-100"
                        >
                          <Symbol name="more" />
                        </button>
                        {menuFor?.id === connection.id && (
                          <RowMenu
                            connection={connection}
                            anchor={menuFor.anchor}
                            move={
                              canReorder
                                ? { up: index > 0, down: index < items.length - 1, by: (step) => void moveRow(connection, stepConnection(connections, connection.id, step)) }
                                : undefined
                            }
                            onEdit={(share) => onEdit(connection, share)}
                            onRemove={() => setRemoving(connection)}
                            onClose={() => setMenuFor(null)}
                          />
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
          )
        })}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-ink-700 px-3 py-1.5 text-[11px] text-mist-600">
        <span>{t('list.footer', { count: connections.length })}</span>
        <span className="flex items-center gap-0.5">
          {manualOrder && (
            <button type="button" onClick={() => setResetting(true)} className="rounded-full p-1.5 text-mist-500 hover:bg-ink-800 hover:text-mist-100" title={t('list.sortByName')} aria-label={t('list.sortByName')}>
              <Symbol name="sort" className="h-3.5 w-3.5" />
            </button>
          )}
          <button type="button" onClick={() => setImporting(true)} className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-mist-500 hover:bg-ink-800 hover:text-mist-100">
            <Symbol name="import" className="h-3.5 w-3.5" />
            {t('import.button')}
          </button>
        </span>
      </div>
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
      {importing && <ImportDialog onClose={() => setImporting(false)} />}

      <Dialog
        open={resetting}
        title={t('list.sortByName')}
        onClose={() => setResetting(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setResetting(false)}>
              {t('common.cancel')}
            </Button>
            <Button loading={busy} onClick={() => void backToNames()}>
              {t('list.sortByName')}
            </Button>
          </>
        }
      >
        <p className="text-sm text-mist-300">{t('list.sortByNameText')}</p>
      </Dialog>

      <Dialog
        open={removing !== null}
        title={t('list.removeTitle', { name: removing?.name ?? '' })}
        onClose={() => setRemoving(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRemoving(null)}>
              {t('common.cancel')}
            </Button>
            <Button variant="danger" loading={busy} onClick={() => void remove()}>
              {t('list.remove')}
            </Button>
          </>
        }
      >
        <p className="text-sm text-mist-300">{t('list.removeText')}</p>
      </Dialog>
    </aside>
  )
}
