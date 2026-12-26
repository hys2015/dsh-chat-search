import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { apply, createHandler } from '../index.js'
import { SearchIndexStore } from '../lib/index-store.js'

function mockReq(method, url, body) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.destroy = () => {}
  process.nextTick(() => {
    if (body !== undefined) {
      const buf = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')
      req.emit('data', buf)
    }
    req.emit('end')
  })
  return req
}

function mockRes() {
  return {
    status: 0,
    headers: {},
    body: '',
    writeHead(status, headers) {
      this.status = status
      this.headers = headers || {}
    },
    end(chunk) {
      this.body = chunk ? String(chunk) : ''
    },
    json() {
      return JSON.parse(this.body || '{}')
    },
  }
}

function makeFakeCtx(opts = {}) {
  const liveSession = {
    header: { id: 'live-1', title: '实时会话', cwd: 'E:\\ws\\a', updatedAt: 2000 },
    snapshotEvents: () => opts.liveEvents ?? [
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'user/message', seq: 2, time: 1800, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '帮我查中文插件方案' }] } },
      { type: 'assistant/message', seq: 3, time: 2000, data: { message: { content: [{ type: 'text', text: '可以用 trigram 索引和 openSession。' }] } } },
    ],
  }
  const coldEvents = [
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, time: 900, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '历史会话讨论锁设计' }] } },
  ]
  const services = {
    connection: {
      requestRejection: () => (opts.reject ? 'denied' : undefined),
    },
    agents: {
      get: (id) => (id === 'live-1' ? { session: liveSession } : null),
      list: () => [{ session: liveSession }],
    },
    sessions: {
      get: (id) => (id === 'live-1' ? liveSession : null),
      list: () => [liveSession],
    },
    workspaceRegistry: {
      list: async () => [
        { workspaceId: 'ws-a', title: 'Alpha', path: 'E:\\ws\\a', sessionIds: ['live-1'] },
        { workspaceId: 'ws-b', title: 'Beta', path: 'E:\\ws\\b', sessionIds: ['cold-1'] },
      ],
    },
    sessionQuery: {
      listSessions: async () => [
        { header: { id: 'live-1', title: '实时会话', cwd: 'E:\\ws\\a', updatedAt: 2000 }, live: true, persisted: true },
        { header: { id: 'cold-1', title: '冷会话', cwd: 'E:\\ws\\b', updatedAt: 1000 }, live: false, persisted: true },
        { header: { id: 'sub-1', title: '子代理', origin: 'subagent', cwd: 'E:\\ws\\a', updatedAt: 3000 }, live: false, persisted: true },
      ],
      readSessionSurface: async (id) => {
        if (id === 'live-1') return { events: liveSession.snapshotEvents() }
        if (id === 'cold-1') return { events: coldEvents }
        throw new Error('not found')
      },
      readTitleSnapshot: async (id) => ({ title: { title: id === 'cold-1' ? '冷会话标题' : '' } }),
    },
  }
  return {
    get: (name) => services[name] ?? null,
    effect: (fn) => fn(),
    inject: (_deps, cb) => cb({
      get: (name) => services[name] ?? null,
      effect: (fn) => fn(),
    }),
  }
}

test('handler enforces request fence, POST-only, bad JSON and invalid regex', async () => {
  const store = new SearchIndexStore(':memory:')
  try {
    const deniedHandler = createHandler(makeFakeCtx({ reject: true }), store)
    const r1 = mockRes()
    await deniedHandler(mockReq('POST', '/dsh-chat-search/search-all', { query: 'x' }), r1)
    assert.equal(r1.status, 403)

    const handler = createHandler(makeFakeCtx(), store)
    const r2 = mockRes()
    await handler(mockReq('GET', '/dsh-chat-search/search-all'), r2)
    assert.equal(r2.status, 405)

    const r3 = mockRes()
    await handler(mockReq('POST', '/dsh-chat-search/search-current', '{bad'), r3)
    assert.equal(r3.status, 400)
    assert.equal(r3.json().error.code, 'bad-json')

    const r4 = mockRes()
    await handler(mockReq('POST', '/dsh-chat-search/search-current', {
      sessionId: 'live-1',
      query: '[broken',
      regex: true,
    }), r4)
    assert.equal(r4.status, 400)
    assert.equal(r4.json().error.code, 'bad-regex')
  } finally {
    store.close()
  }
})

test('search-current, search-all, session-hits and reindex work end-to-end', async () => {
  const store = new SearchIndexStore(':memory:')
  try {
    const ctx = makeFakeCtx()
    const handler = createHandler(ctx, store)

    const cur = mockRes()
    await handler(mockReq('POST', '/dsh-chat-search/search-current', {
      sessionId: 'live-1',
      query: '中文插件',
    }), cur)
    assert.equal(cur.status, 200)
    assert.equal(cur.json().ok, true)
    assert.equal(cur.json().totalMatches, 1)
    assert.equal(cur.json().hits[0].turn, 1)
    assert.equal(cur.json().hits[0].seq, 2)

    const all = mockRes()
    await handler(mockReq('POST', '/dsh-chat-search/search-all', {
      query: '中文插件',
    }), all)
    assert.equal(all.status, 200)
    assert.equal(all.json().indexedSessions, 2) // excludes subagent
    assert.deepEqual(all.json().sessions.map((s) => s.sessionId), ['live-1'])

    const short = mockRes()
    await handler(mockReq('POST', '/dsh-chat-search/search-all', {
      query: '锁',
    }), short)
    assert.equal(short.status, 200)
    assert.deepEqual(short.json().sessions.map((s) => s.sessionId), ['cold-1'])

    const hits = mockRes()
    await handler(mockReq('POST', '/dsh-chat-search/session-hits', {
      sessionId: 'live-1',
      query: 'openSession',
    }), hits)
    assert.equal(hits.status, 200)
    assert.equal(hits.json().hits.length, 1)
    assert.equal(hits.json().hits[0].role, 'assistant')

    const reindex = mockRes()
    await handler(mockReq('POST', '/dsh-chat-search/reindex', {}), reindex)
    assert.equal(reindex.status, 200)
    assert.equal(reindex.json().indexedSessions, 2)
  } finally {
    store.close()
  }
})

test('apply registers /dsh-chat-search prefix route and disposes cleanly', () => {
  const registered = []
  let routeDisposed = false
  const disposers = []
  const webServer = {
    register: (spec) => {
      registered.push(spec)
      return () => { routeDisposed = true }
    },
  }
  const ctx = {
    get: (name) => (name === 'webServer' ? webServer : null),
    effect: (fn) => {
      const d = fn()
      if (typeof d === 'function') disposers.push(d)
      return d
    },
    inject: (_deps, cb) => cb(ctx),
  }
  apply(ctx)
  assert.equal(registered.length, 1)
  assert.equal(registered[0].kind, 'prefix')
  assert.equal(registered[0].path, '/dsh-chat-search')
  for (const d of disposers) d()
  assert.equal(routeDisposed, true)
})
