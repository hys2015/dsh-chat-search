/**
 * dsh-chat-search — Host half.
 *
 * Provides same-origin POST routes under /dsh-chat-search (fenced by the
 * Host's connection.requestRejection check):
 *   - /search-current  Scan the active session directly (sub-5ms, supports regex/case).
 *   - /search-all      Incrementally sync a disposable SQLite FTS5 trigram index at
 *                      $DSH_HOME/storages/dsh-chat-search/index.sqlite and search across
 *                      all workspaces (Chinese & code substrings, 1-2 char fallback).
 *   - /session-hits    Return every exact hit inside one session (fresh direct scan).
 *   - /reindex         Rebuild the derived SQLite index from scratch.
 *
 * Strictly read-only against session logs; only user/message and assistant/message
 * plain text blocks are extracted.
 */
import os from 'node:os'
import path from 'node:path'
import { basenameOfPath, extractMessagesFromEvents, searchMessages } from './lib/extract.js'
import { SearchIndexStore } from './lib/index-store.js'

export const name = 'dsh-chat-search'

const API_PREFIX = '/dsh-chat-search'
const BODY_LIMIT = 512 * 1024

function dshHome() {
  return process.env.DSH_HOME !== undefined && process.env.DSH_HOME !== ''
    ? process.env.DSH_HOME
    : path.join(os.homedir(), '.dsh')
}

export function indexDbPath() {
  return path.join(dshHome(), 'storages', 'dsh-chat-search', 'index.sqlite')
}

function serviceOf(ctx, serviceName) {
  try {
    if (ctx !== null && ctx !== undefined && typeof ctx.get === 'function') {
      const value = ctx.get(serviceName)
      if (value !== undefined && value !== null) return value
    }
  } catch {
    // Fall through to property lookup.
  }
  try {
    const value = ctx === null || ctx === undefined ? undefined : ctx[serviceName]
    return value === undefined ? null : value
  } catch {
    return null
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    const fail = (error) => {
      if (settled) return
      settled = true
      reject(error)
      if (typeof req.destroy === 'function') req.destroy()
    }
    req.on('data', (chunk) => {
      if (settled) return
      size += chunk.length
      if (size > BODY_LIMIT) {
        fail(Object.assign(new Error('request body is too large'), { status: 413, code: 'too-large' }))
        return
      }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      const raw = Buffer.concat(chunks).toString('utf8')
      if (raw.trim() === '') {
        resolve({})
        return
      }
      try {
        const parsed = JSON.parse(raw)
        resolve(parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {})
      } catch {
        reject(Object.assign(new Error('invalid JSON body'), { status: 400, code: 'bad-json' }))
      }
    })
    req.on('error', () => {
      if (settled) return
      settled = true
      reject(Object.assign(new Error('request body could not be read'), { status: 400, code: 'bad-request' }))
    })
  })
}

function writeJson(res, status, body) {
  try {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(body))
  } catch {
    // Connection closed.
  }
}

function methodOf(req) {
  try {
    const pathname = new URL(req.url ?? '/', 'http://dsh.internal').pathname
    if (!pathname.startsWith(API_PREFIX + '/')) return ''
    return pathname.slice(API_PREFIX.length + 1)
  } catch {
    return ''
  }
}

async function readWorkspaceMap(ctx) {
  const map = new Map()
  try {
    const registry = serviceOf(ctx, 'workspaceRegistry')
    const list = registry !== null && typeof registry.list === 'function' ? await registry.list() : null
    if (!Array.isArray(list)) return map
    for (const ws of list) {
      if (!ws || typeof ws !== 'object') continue
      let wsPath = typeof ws.path === 'string' ? ws.path.trim() : ''
      if (wsPath === '' && typeof ws.defaultEnvironmentId === 'string' && ws.defaultEnvironmentId !== '') {
        // DSH 0.4: a workspace owns environments; its main directory lives here.
        try {
          const envMap = registry.environments && typeof registry.environments.mainDirectory === 'function'
            ? registry.environments.mainDirectory(ws.defaultEnvironmentId)
            : null
          if (typeof envMap === 'string') wsPath = envMap.trim()
        } catch {
          // Keep empty path.
        }
      }
      const rawTitle = typeof ws.title === 'string' ? ws.title.trim() : ''
      const info = {
        workspaceId: typeof ws.workspaceId === 'string' ? ws.workspaceId : '',
        workspaceTitle: rawTitle !== '' ? rawTitle : (basenameOfPath(wsPath) || '默认工作区'),
        workspacePath: wsPath,
      }
      if (Array.isArray(ws.sessionIds)) {
        for (const sid of ws.sessionIds) {
          if (typeof sid === 'string' && sid !== '' && !map.has(sid)) {
            map.set(sid, info)
          }
        }
      }
    }
  } catch {
    // Workspace metadata is optional enrichment.
  }
  return map
}

function liveSessionOf(ctx, sessionId) {
  try {
    const agents = serviceOf(ctx, 'agents')
    const handle = agents !== null && typeof agents.get === 'function' ? agents.get(sessionId) : null
    if (handle?.session) return handle.session
  } catch {
    // Continue.
  }
  try {
    const sessions = serviceOf(ctx, 'sessions')
    const stored = sessions !== null && typeof sessions.get === 'function' ? sessions.get(sessionId) : null
    if (stored) return stored
  } catch {
    // Continue.
  }
  return null
}

function resolveLiveTitle(ctx, liveSession, fallbackTitle) {
  let title = typeof fallbackTitle === 'string' ? fallbackTitle.trim() : ''
  if (liveSession && typeof liveSession.header?.title === 'string' && liveSession.header.title.trim() !== '') {
    title = liveSession.header.title.trim()
  }
  try {
    const titleService = serviceOf(ctx, 'sessionTitle')
    if (liveSession && titleService !== null && typeof titleService.get === 'function') {
      const snap = titleService.get(liveSession)
      if (snap && typeof snap.title === 'string' && snap.title.trim() !== '') {
        title = snap.title.trim()
      }
    }
  } catch {
    // Keep best title so far.
  }
  return title
}

async function resolveColdTitle(ctx, sessionId, fallbackTitle) {
  let title = typeof fallbackTitle === 'string' ? fallbackTitle.trim() : ''
  if (title !== '') return title
  try {
    const sessionQuery = serviceOf(ctx, 'sessionQuery')
    if (sessionQuery !== null && typeof sessionQuery.readTitleSnapshot === 'function') {
      const snap = await sessionQuery.readTitleSnapshot(sessionId)
      if (snap && typeof snap.title?.title === 'string' && snap.title.title.trim() !== '') {
        return snap.title.title.trim()
      }
      if (snap && typeof snap.title === 'string' && snap.title.trim() !== '') {
        return snap.title.trim()
      }
    }
  } catch {
    // Keep fallback.
  }
  return title
}

/**
 * Read one session's events through the session query service, supporting both
 * the DSH 0.3 name (readSessionSurface) and the DSH 0.4 name (readSurface).
 */
async function readSessionSurface(sessionQuery, sessionId) {
  if (sessionQuery === null || sessionQuery === undefined) return null
  for (const method of ['readSessionSurface', 'readSurface']) {
    if (typeof sessionQuery[method] !== 'function') continue
    try {
      const snap = await sessionQuery[method](sessionId)
      if (snap && Array.isArray(snap.events)) return snap.events
    } catch {
      // Fall through to the next method or caller fallback.
    }
  }
  return null
}

export async function readSingleSessionEvents(ctx, sessionId) {
  const sessionQuery = serviceOf(ctx, 'sessionQuery')
  const queried = await readSessionSurface(sessionQuery, sessionId)
  if (queried !== null) return queried
  const live = liveSessionOf(ctx, sessionId)
  if (live && typeof live.snapshotEvents === 'function') {
    const events = live.snapshotEvents()
    if (Array.isArray(events)) return events
  }
  return null
}

async function listLogicalSessions(ctx) {
  const sessionQuery = serviceOf(ctx, 'sessionQuery')
  if (sessionQuery !== null && typeof sessionQuery.listSessions === 'function') {
    const records = await sessionQuery.listSessions()
    if (Array.isArray(records)) return records
  }
  const records = []
  const seen = new Set()
  const collect = (svc) => {
    if (!svc || typeof svc.list !== 'function') return
    const items = svc.list()
    if (!Array.isArray(items)) return
    for (const item of items) {
      const s = item?.session ?? item
      const id = s?.id ?? s?.header?.id
      if (typeof id !== 'string' || id === '' || seen.has(id)) continue
      seen.add(id)
      records.push({ header: s.header ?? { id }, live: true, persisted: false })
    }
  }
  try {
    collect(serviceOf(ctx, 'agents'))
    collect(serviceOf(ctx, 'sessions'))
  } catch {
    // Ignore enumeration fallback failures.
  }
  return records
}

function lastEventSeq(events) {
  if (!Array.isArray(events) || events.length === 0) return -1
  const last = events[events.length - 1]
  return Number.isSafeInteger(last?.seq) ? last.seq : events.length - 1
}

function latestMessageTime(messages, fallbackTime) {
  let latest = Number.isFinite(fallbackTime) ? fallbackTime : 0
  for (const msg of messages) {
    if (typeof msg.time === 'number' && Number.isFinite(msg.time) && msg.time > latest) {
      latest = msg.time
    }
  }
  return latest
}

export async function syncCorpus(ctx, store, options = {}) {
  const force = options.force === true
  const sessionQuery = serviceOf(ctx, 'sessionQuery')
  const wsMap = await readWorkspaceMap(ctx)
  const records = await listLogicalSessions(ctx)
  const seenIds = new Set()

  for (const record of records) {
    const header = record?.header
    const sessionId = header?.id
    if (typeof sessionId !== 'string' || sessionId === '') continue
    if (header.origin === 'subagent' || header.origin === 'side') continue
    seenIds.add(sessionId)

    const wsInfo = wsMap.get(sessionId) ?? null
    const cwd = (typeof header.cwd === 'string' && header.cwd.trim() !== '')
      ? header.cwd.trim()
      : (wsInfo?.workspacePath ?? '')
    const workspaceId = wsInfo?.workspaceId ?? ''
    const workspaceTitle = wsInfo?.workspaceTitle ?? (basenameOfPath(cwd) || '未分组')

    const liveSession = liveSessionOf(ctx, sessionId)
    const isLive = liveSession !== null && typeof liveSession.snapshotEvents === 'function'
    const stored = store.getSessionMeta(sessionId)

    if (isLive) {
      const liveEvents = liveSession.snapshotEvents()
      const events = Array.isArray(liveEvents) ? liveEvents : []
      const title = resolveLiveTitle(ctx, liveSession, header.title)
      const fingerprint = `live:${events.length}:${lastEventSeq(events)}:${title}:${workspaceTitle}`
      if (!force && stored && stored.live === 1 && stored.fingerprint === fingerprint) {
        continue
      }
      const messages = extractMessagesFromEvents(events)
      const headerTime = Number.isFinite(header.updatedAt) ? header.updatedAt : (Number.isFinite(header.createdAt) ? header.createdAt : 0)
      const updatedAt = latestMessageTime(messages, headerTime)
      store.upsertSession({
        sessionId,
        title,
        cwd,
        workspaceId,
        workspaceTitle,
        updatedAt,
        live: true,
        fingerprint,
      }, messages)
      continue
    }

    const baseTime = Number.isFinite(header.updatedAt)
      ? header.updatedAt
      : (Number.isFinite(header.createdAt) ? header.createdAt : 0)
    const headerTitle = typeof header.title === 'string' ? header.title.trim() : ''
    const fingerprint = `cold:${baseTime}:${headerTitle}:${workspaceTitle}`
    if (!force && stored && stored.live === 0 && stored.fingerprint === fingerprint) {
      continue
    }

    const events = await readSessionSurface(sessionQuery, sessionId)
    if (events === null) continue
    const messages = extractMessagesFromEvents(events)
    const title = await resolveColdTitle(ctx, sessionId, headerTitle)
    const updatedAt = latestMessageTime(messages, baseTime)
    store.upsertSession({
      sessionId,
      title,
      cwd,
      workspaceId,
      workspaceTitle,
      updatedAt,
      live: false,
      fingerprint,
    }, messages)
  }

  for (const indexedId of store.listIndexedSessionIds()) {
    if (!seenIds.has(indexedId)) {
      store.deleteSession(indexedId)
    }
  }

  return { indexedSessions: store.countSessions() }
}

function createSyncCoordinator(ctx, store) {
  let inFlight = null
  return async function runSync(options = {}) {
    const force = options.force === true
    if (inFlight !== null) {
      await inFlight.catch(() => {})
      if (!force) return { indexedSessions: store.countSessions() }
    }
    const task = syncCorpus(ctx, store, { force })
    inFlight = task
    try {
      return await task
    } finally {
      if (inFlight === task) inFlight = null
    }
  }
}

export function createHandler(ctx, store) {
  const runSync = createSyncCoordinator(ctx, store)
  return async function handler(req, res) {
    const connection = serviceOf(ctx, 'connection')
    if (connection !== null && typeof connection.requestRejection === 'function') {
      let rejection
      try {
        rejection = connection.requestRejection(req)
      } catch {
        rejection = true
      }
      if (rejection !== undefined && rejection !== null) {
        writeJson(res, 403, { ok: false, error: { code: 'forbidden', message: 'forbidden' } })
        return
      }
    }

    if (req.method !== 'POST') {
      writeJson(res, 405, { ok: false, error: { code: 'method-error', message: 'POST only' } })
      return
    }

    const method = methodOf(req)
    try {
      const payload = await readJsonBody(req)

      if (method === 'search-current') {
        const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : ''
        if (sessionId === '') {
          writeJson(res, 400, { ok: false, error: { code: 'bad-session', message: 'sessionId is required' } })
          return
        }
        const events = await readSingleSessionEvents(ctx, sessionId)
        if (events === null) {
          writeJson(res, 404, { ok: false, error: { code: 'not-found', message: '未找到该会话内容' } })
          return
        }
        const messages = extractMessagesFromEvents(events)
        const result = searchMessages(messages, payload.query, {
          role: payload.role,
          caseSensitive: payload.caseSensitive === true,
          regex: payload.regex === true,
          maxHits: 500,
        })
        writeJson(res, 200, { ok: true, sessionId, ...result })
        return
      }

      if (method === 'search-all') {
        await runSync({ force: false })
        const sinceDays = typeof payload.sinceDays === 'number' && Number.isFinite(payload.sinceDays) && payload.sinceDays > 0
          ? payload.sinceDays
          : 0
        const sinceTime = sinceDays > 0 ? Date.now() - sinceDays * 86400 * 1000 : 0
        const result = store.searchAll({
          query: payload.query,
          role: payload.role,
          workspaceId: typeof payload.workspaceId === 'string' ? payload.workspaceId : '',
          cwd: typeof payload.cwd === 'string' ? payload.cwd : '',
          sinceTime,
          excludeSessionIds: Array.isArray(payload.excludeSessionIds)
            ? payload.excludeSessionIds.filter((id) => typeof id === 'string')
            : [],
          limit: Number.isSafeInteger(payload.limit) ? payload.limit : 20,
          offset: Number.isSafeInteger(payload.offset) ? payload.offset : 0,
        })
        writeJson(res, 200, { ok: true, ...result })
        return
      }

      if (method === 'session-hits') {
        const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : ''
        if (sessionId === '') {
          writeJson(res, 400, { ok: false, error: { code: 'bad-session', message: 'sessionId is required' } })
          return
        }
        const events = await readSingleSessionEvents(ctx, sessionId)
        if (events !== null) {
          const messages = extractMessagesFromEvents(events)
          const result = searchMessages(messages, payload.query, {
            role: payload.role,
            caseSensitive: payload.caseSensitive === true,
            regex: payload.regex === true,
            maxHits: 500,
          })
          writeJson(res, 200, { ok: true, sessionId, ...result })
          return
        }
        const fallback = store.searchSessionHits({
          sessionId,
          query: payload.query,
          role: payload.role,
          caseSensitive: payload.caseSensitive === true,
          regex: payload.regex === true,
          maxHits: 500,
        })
        writeJson(res, 200, { ok: true, ...fallback })
        return
      }

      if (method === 'reindex') {
        store.reset()
        const info = await runSync({ force: true })
        writeJson(res, 200, { ok: true, indexedSessions: info.indexedSessions })
        return
      }

      writeJson(res, 404, { ok: false, error: { code: 'not-found', message: 'unknown API method' } })
    } catch (error) {
      const status = typeof error?.status === 'number' ? error.status : 500
      const code = typeof error?.code === 'string' ? error.code : 'error'
      const message = error instanceof Error ? error.message : String(error)
      writeJson(res, status, { ok: false, error: { code, message } })
    }
  }
}

export function apply(ctx) {
  if (ctx === null || ctx === undefined || typeof ctx.effect !== 'function') return
  const store = new SearchIndexStore(indexDbPath())
  const handler = createHandler(ctx, store)

  ctx.effect(() => () => {
    store.close()
  }, 'dsh-chat-search: close index store')

  let installed = false
  const install = (hostCtx) => {
    if (installed) return
    const webServer = serviceOf(hostCtx, 'webServer') ?? serviceOf(ctx, 'webServer')
    if (webServer === null || webServer === undefined || typeof webServer.register !== 'function') return
    hostCtx.effect(() => {
      let disposeRoute = () => {}
      try {
        disposeRoute = webServer.register({ kind: 'prefix', path: API_PREFIX, handler })
      } catch (error) {
        console.warn('[dsh-chat-search] route registration failed:', error)
        return () => {}
      }
      installed = true
      return () => {
        try {
          if (typeof disposeRoute === 'function') disposeRoute()
        } catch {
          // Host is already tearing routes down.
        }
      }
    }, 'dsh-chat-search: API')
  }

  if (typeof ctx.inject === 'function' && typeof ctx.get === 'function') {
    try {
      ctx.inject(['webServer'], install)
      return
    } catch {
      // Fall through to direct lookup.
    }
  }
  install(ctx)
}
