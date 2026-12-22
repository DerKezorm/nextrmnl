/**
 * The state of the workspace: connections from the server, open sessions (each with a WebSocket in
 * the terminal cache), the prompt that is currently open, and the vault state.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { api } from '../api/client'
import type { Connection, ReachInfo, RunningSession } from '../api/types'
import { useAuth } from '../auth'
import { arrange, isLayout, place, type Layout, type Panes } from '../lib/panes'
import { disposeTerminal, peekTerminal, setBroadcast as setBroadcastGroup, type ConnectStatus, type PromptAnswer, type PromptData, type PromptKind, type Quick, type StatusInfo } from '../lib/terminalCache'
import { quickFromLabel, shellsToResume, storedTabs, storeTabs } from '../lib/resume'
import { terminalPrefs } from '../lib/terminalPrefs'

export interface Session {
  id: string
  connectionId: number | null
  quick: Quick | null
  /** A shell that kept running on the server and is taken back instead of opening a new one. */
  resumeId: string | null
  name: string
  status: ConnectStatus
  filesOpen: boolean
  serverId: string | null
  via: string | null
  jump: string | null
  latencyMs: number | null
  detail: string | null
}

export type Prompt = { sessionId: string; kind: PromptKind; data: PromptData }

interface WorkspaceValue {
  connections: Connection[]
  connectionsError: string | null
  /** The first answer about the connections is in, successful or not. */
  connectionsLoaded: boolean
  reloadConnections: () => Promise<void>
  /** The list stands in an order the account made itself, not sorted by name. */
  manualOrder: boolean
  /** Puts the list in this order: at once on the page, then on the server. Rejects when the server refuses. */
  reorder: (next: Connection[]) => Promise<void>
  /** Gives up the own order; the list is sorted by name again. */
  sortByName: () => Promise<void>
  reach: Record<number, ReachInfo>
  sessions: Session[]
  activeId: string | null
  activate: (id: string) => void
  /** `candidate` for a connection that was just saved and is still missing from the state. */
  openConnection: (connectionId: number, candidate?: Connection) => void
  openQuick: (quick: Quick) => void
  /** Takes a running shell of the own account into this browser (from another device or window). */
  resume: (running: RunningSession) => void
  closeSession: (id: string) => void
  toggleFiles: (id: string) => void
  /** Called by the terminal cache when the server reports a state. */
  reportStatus: (id: string, info: StatusInfo) => void
  showPrompt: (id: string, kind: PromptKind, data: PromptData) => void
  prompt: Prompt | null
  /** `null` means cancel: the session is closed. */
  answerPrompt: (answer: PromptAnswer | null) => void
  listCollapsed: boolean
  setListCollapsed: (collapsed: boolean) => void
  /** The split view: how many fields, and which session shows in which. `single` is the plain terminal. */
  layout: Layout
  setLayout: (layout: Layout) => void
  panes: Panes
  showInPane: (index: number, sessionId: string | null) => void
  /** Typing goes to every field of the split view at once. Only in the split view; leaving it turns it off. */
  broadcast: boolean
  setBroadcast: (on: boolean) => void
}

const WorkspaceContext = createContext<WorkspaceValue | null>(null)

let sessionCounter = 0
const PINNED_KEY = 'nextrmnl.listPinned'
const LAYOUT_KEY = 'nextrmnl.layout'

function storedLayout(): Layout {
  try {
    const value = localStorage.getItem(LAYOUT_KEY)
    return isLayout(value) ? value : 'single'
  } catch {
    return 'single'
  }
}

function newSession(connectionId: number | null, quick: Quick | null, name: string, resumeId: string | null = null): Session {
  sessionCounter += 1
  return {
    id: `s${sessionCounter}`,
    connectionId,
    quick,
    resumeId,
    name,
    status: 'connecting',
    filesOpen: false,
    serverId: resumeId,
    via: null,
    jump: null,
    latencyMs: null,
    detail: null,
  }
}

/** A tab for a shell that is already running on the server. */
function fromRunning(running: RunningSession): Session {
  const quick = running.connection_id === null ? quickFromLabel(running.target) : null
  return newSession(running.connection_id, quick, running.name || running.target, running.id)
}

/** By default the list floats over the terminal. Whoever pins it keeps that after reloading too. */
function storedPinned(): boolean {
  try {
    return localStorage.getItem(PINNED_KEY) === '1'
  } catch {
    return false
  }
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { account, refresh } = useAuth()
  const [connections, setConnections] = useState<Connection[]>([])
  const [connectionsError, setConnectionsError] = useState<string | null>(null)
  const [connectionsLoaded, setConnectionsLoaded] = useState(false)
  const [manualOrder, setManualOrder] = useState(false)
  // Changes of the order go to the server one after the other, and an answer that an older question brings
  // never replaces a newer order on the page.
  const orderChanges = useRef(0)
  const orderQueue = useRef<Promise<void>>(Promise.resolve())
  const [reach, setReach] = useState<Record<number, ReachInfo>>({})
  const [sessions, setSessions] = useState<Session[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [prompt, setPrompt] = useState<Prompt | null>(null)
  const [listCollapsed, setCollapsedState] = useState(() => !storedPinned())
  const [layout, setLayoutState] = useState<Layout>(storedLayout)
  const [panes, setPanes] = useState<Panes>([])
  const [broadcast, setBroadcastState] = useState(false)
  // The field the last active session showed in; a newly active one replaces it when no field is free.
  const focusRef = useRef(0)
  const connectionsRef = useRef(connections)
  connectionsRef.current = connections

  const setListCollapsed = useCallback((collapsed: boolean) => {
    setCollapsedState(collapsed)
    try {
      localStorage.setItem(PINNED_KEY, collapsed ? '0' : '1')
    } catch {
      // Then the choice only holds until the next reload.
    }
  }, [])

  const reloadConnections = useCallback(async () => {
    const asked = orderChanges.current
    try {
      const [list, order] = await Promise.all([api.get<Connection[]>('/api/connections'), api.get<{ manual: boolean }>('/api/connections/order')])
      // The order changed while the server was answering: its own answer is the newer one.
      if (asked === orderChanges.current) {
        setConnections(list)
        setManualOrder(order.manual)
      }
      setConnectionsError(null)
    } catch (error) {
      setConnectionsError(error instanceof Error ? error.message : String(error))
    } finally {
      setConnectionsLoaded(true)
    }
  }, [])

  const changeOrder = useCallback(
    async (ask: () => Promise<Connection[]>, manual: boolean) => {
      orderChanges.current += 1
      const mine = orderChanges.current
      const run = orderQueue.current.then(async () => {
        // Overtaken while waiting: the newer change carries the whole order, this one need not be sent.
        if (mine !== orderChanges.current) return
        try {
          const saved = await ask()
          if (mine !== orderChanges.current) return
          setConnections(saved)
          setManualOrder(manual)
        } catch (error) {
          // The page shows an order the server does not have. Back to what the server says.
          if (mine === orderChanges.current) await reloadConnections()
          throw error
        }
      })
      orderQueue.current = run.catch(() => undefined)
      await run
    },
    [reloadConnections],
  )

  const reorder = useCallback(
    (next: Connection[]) => {
      setConnections(next)
      return changeOrder(() => api.put<Connection[]>('/api/connections/order', { ids: next.map((c) => c.id) }), true)
    },
    [changeOrder],
  )

  const sortByName = useCallback(() => changeOrder(() => api.delete<Connection[]>('/api/connections/order'), false), [changeOrder])

  useEffect(() => {
    void reloadConnections()
  }, [reloadConnections, account?.id])

  // Reachability every 30 seconds, only while the page is visible. Errors here are not worth a message.
  useEffect(() => {
    if (connections.length === 0) return
    let stopped = false
    const probe = async () => {
      if (document.hidden) return
      try {
        const result = await api.get<Record<string, ReachInfo>>('/api/connections/reach')
        if (!stopped) setReach(Object.fromEntries(Object.entries(result).map(([id, info]) => [Number(id), info])))
      } catch {
        /* then the last state stays */
      }
    }
    void probe()
    const timer = window.setInterval(() => void probe(), 30_000)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [connections.length])

  const startSession = useCallback((connectionId: number | null, quick: Quick | null, name: string) => {
    const session = newSession(connectionId, quick, name)
    setSessions((current) => [...current, session])
    setActiveId(session.id)
  }, [])

  // After a reload the shells are still on the server: the tabs come back, in the same order.
  const restoredFor = useRef<number | null>(null)
  useEffect(() => {
    if (!account || restoredFor.current === account.id) return
    restoredFor.current = account.id
    void api
      .get<RunningSession[]>('/api/sessions/running')
      .then((running) => {
        const back = shellsToResume(running, storedTabs())
        if (back.length === 0) return
        setSessions((current) => {
          const known = new Set(current.map((s) => s.serverId))
          return [...current, ...back.filter((r) => !known.has(r.id)).map(fromRunning)]
        })
      })
      .catch(() => undefined)
  }, [account])

  useEffect(() => {
    if (activeId === null && sessions.length > 0) setActiveId(sessions[0].id)
  }, [activeId, sessions])

  // Remember which shells this tab shows, for the next reload.
  useEffect(() => {
    storeTabs(sessions.filter((s) => s.serverId && s.status !== 'closed' && s.status !== 'failed').map((s) => s.serverId as string))
  }, [sessions])

  // Ctrl+W in nano closes the browser tab; with a shell open, the browser asks first.
  useEffect(() => {
    if (!sessions.some((s) => s.status === 'open')) return
    const onLeave = (event: BeforeUnloadEvent) => {
      if (!terminalPrefs().warnOnClose) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onLeave)
    return () => window.removeEventListener('beforeunload', onLeave)
  }, [sessions])

  // The fields follow the sessions: closed ones leave, new ones fill free fields, the active one always shows.
  useEffect(() => {
    setPanes((current) => {
      const next = arrange(layout, current, sessions.map((s) => s.id), activeId, focusRef.current)
      return next.length === current.length && next.every((id, index) => id === current[index]) ? current : next
    })
  }, [layout, sessions, activeId])

  useEffect(() => {
    const index = activeId === null ? -1 : panes.indexOf(activeId)
    if (index >= 0) focusRef.current = index
  }, [activeId, panes])

  // Typing into all fields only while there are at least two sessions to type into.
  const shown = panes.filter((id): id is string => id !== null)
  const broadcastOn = broadcast && layout !== 'single' && shown.length > 1
  const broadcastKey = broadcastOn ? shown.join(',') : ''
  useEffect(() => {
    setBroadcastGroup(broadcastKey ? broadcastKey.split(',') : [])
  }, [broadcastKey])
  useEffect(() => () => setBroadcastGroup([]), [])

  const setLayout = useCallback((next: Layout) => {
    setLayoutState(next)
    if (next === 'single') setBroadcastState(false)
    try {
      localStorage.setItem(LAYOUT_KEY, next)
    } catch {
      // Then the layout only holds until the next reload.
    }
  }, [])

  const showInPane = useCallback((index: number, sessionId: string | null) => {
    setPanes((current) => place(current, index, sessionId))
    focusRef.current = index
    if (sessionId) setActiveId(sessionId)
  }, [])

  const resume = useCallback(
    (running: RunningSession) => {
      const here = sessions.find((s) => s.serverId === running.id)
      if (here) {
        // Shown here but let go (taken over elsewhere): the tab takes it back on Enter; a new tab is not needed.
        setActiveId(here.id)
        return
      }
      const session = fromRunning(running)
      setSessions((current) => [...current, session])
      setActiveId(session.id)
    },
    [sessions],
  )

  const openConnection = useCallback(
    (connectionId: number, candidate?: Connection) => {
      const connection = connectionsRef.current.find((c) => c.id === connectionId) ?? candidate
      if (!connection) return
      // If a session to it is already running, a click brings it to the front instead of starting a second one.
      const running = sessions.find((s) => s.connectionId === connectionId && (s.status === 'open' || s.status === 'connecting'))
      if (running) {
        setActiveId(running.id)
        return
      }
      startSession(connectionId, null, connection.name)
    },
    [sessions, startSession],
  )

  const openQuick = useCallback(
    (quick: Quick) => {
      startSession(null, quick, quick.host)
    },
    [startSession],
  )

  const closeSession = useCallback((id: string) => {
    disposeTerminal(id)
    setPrompt((current) => (current?.sessionId === id ? null : current))
    setSessions((current) => {
      const index = current.findIndex((s) => s.id === id)
      const rest = current.filter((s) => s.id !== id)
      setActiveId((active) => {
        if (active !== id) return active
        const neighbour = rest[Math.min(index, rest.length - 1)]
        return neighbour ? neighbour.id : null
      })
      return rest
    })
  }, [])

  const reportStatus = useCallback(
    (id: string, info: StatusInfo) => {
      setSessions((current) =>
        current.map((s) =>
          s.id === id
            ? {
                ...s,
                status: info.state,
                serverId: info.serverId ?? (info.state === 'connecting' ? null : s.serverId),
                via: info.via ?? (info.state === 'connecting' ? null : s.via),
                jump: info.jump === undefined ? s.jump : info.jump,
                latencyMs: info.latencyMs === undefined ? s.latencyMs : info.latencyMs,
                detail: info.detail ?? null,
                filesOpen: info.state === 'open' ? s.filesOpen : false,
              }
            : s,
        ),
      )
      // After connecting, "last used" is new, and a host key may have been added.
      if (info.state === 'open') void reloadConnections()
      // An expired sign-in: asking the server then shows the sign-in page. A socket without any answer may be
      // one too, behind a proxy that turns the refusal into an error page.
      // The same for a locked vault: after a server restart it is locked, and the UI does not know it yet.
      const recheck = ['not_signed_in', 'connection_lost', 'socket_failed', 'vault_locked']
      if (info.state === 'failed' && recheck.includes(info.detail ?? '')) void refresh()
    },
    [reloadConnections, refresh],
  )

  const showPrompt = useCallback((id: string, kind: PromptKind, data: PromptData) => {
    setPrompt({ sessionId: id, kind, data })
    setActiveId(id)
  }, [])

  const answerPrompt = useCallback(
    (answer: PromptAnswer | null) => {
      if (!prompt) return
      const entry = peekTerminal(prompt.sessionId)
      setPrompt(null)
      if (answer === null) {
        closeSession(prompt.sessionId)
        return
      }
      if (!entry) return
      if ('accept' in answer) entry.answer({ type: 'hostkey', accept: answer.accept })
      else if (prompt.kind === 'passphrase') entry.answer({ type: 'passphrase', value: answer.value })
      else entry.answer({ type: 'password', value: answer.value, store: Boolean(answer.store) })
    },
    [prompt, closeSession],
  )

  const toggleFiles = useCallback((id: string) => {
    setSessions((current) => current.map((s) => (s.id === id ? { ...s, filesOpen: !s.filesOpen } : s)))
  }, [])

  const value = useMemo<WorkspaceValue>(
    () => ({
      connections,
      connectionsError,
      connectionsLoaded,
      reloadConnections,
      manualOrder,
      reorder,
      sortByName,
      reach,
      sessions,
      activeId,
      activate: setActiveId,
      openConnection,
      openQuick,
      resume,
      closeSession,
      toggleFiles,
      reportStatus,
      showPrompt,
      prompt,
      answerPrompt,
      listCollapsed,
      setListCollapsed,
      layout,
      setLayout,
      panes,
      showInPane,
      broadcast: broadcastOn,
      setBroadcast: setBroadcastState,
    }),
    [connections, connectionsError, connectionsLoaded, reloadConnections, manualOrder, reorder, sortByName, reach, sessions, activeId, openConnection, openQuick, resume, closeSession, toggleFiles, reportStatus, showPrompt, prompt, answerPrompt, listCollapsed, setListCollapsed, layout, setLayout, panes, showInPane, broadcastOn],
  )

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export function useWorkspace(): WorkspaceValue {
  const value = useContext(WorkspaceContext)
  if (!value) throw new Error('useWorkspace outside WorkspaceProvider')
  return value
}
