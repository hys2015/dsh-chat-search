import test from 'node:test'
import assert from 'node:assert/strict'
import { SearchIndexStore, UNGROUPED_FILTER } from '../lib/index-store.js'

function seedStore() {
  const store = new SearchIndexStore(':memory:')
  store.upsertSession(
    {
      sessionId: 's1',
      title: '插件设计讨论',
      cwd: 'E:\\ws\\alpha',
      workspaceId: 'ws-a',
      workspaceTitle: 'Alpha',
      updatedAt: 5000,
      live: true,
      fingerprint: 'live:2:2',
    },
    [
      { seq: 1, turn: 1, role: 'user', time: 4000, text: '帮我设计一个dsh插件，需要支持中文子串搜索' },
      { seq: 2, turn: 1, role: 'assistant', time: 5000, text: '建议用 SQLite FTS5 trigram 索引，避免锁冲突。' },
    ],
  )
  store.upsertSession(
    {
      sessionId: 's2',
      title: '登录态修复',
      cwd: 'E:\\ws\\beta',
      workspaceId: 'ws-b',
      workspaceTitle: 'Beta',
      updatedAt: 3000,
      live: false,
      fingerprint: 'cold:3000',
    },
    [
      { seq: 1, turn: 1, role: 'user', time: 2000, text: 'refreshToken 并发需要加锁吗？' },
      { seq: 2, turn: 1, role: 'assistant', time: 3000, text: '可以在 openSession 之前加互斥锁并复用结果。' },
    ],
  )
  store.upsertSession(
    {
      sessionId: 's3',
      title: '未分组测试',
      cwd: '',
      workspaceId: '',
      workspaceTitle: '未分组',
      updatedAt: 1000,
      live: false,
      fingerprint: 'cold:1000',
    },
    [
      { seq: 1, turn: 1, role: 'assistant', time: 1000, text: '这里也提到了 dsh插件 和 openSession。' },
    ],
  )
  return store
}

test('searchAll supports 3+ char trigram Chinese and camelCase substring queries', () => {
  const store = seedStore()
  try {
    const cn = store.searchAll({ query: 'dsh插件' })
    assert.equal(cn.totalMatchedSessions, 2)
    assert.deepEqual(cn.sessions.map((s) => s.sessionId), ['s1', 's3'])
    assert.equal(cn.sessions[0].previews[0].match, 'dsh插件')

    const camel = store.searchAll({ query: 'Session' })
    assert.equal(camel.totalMatchedSessions, 2)
    assert.deepEqual(camel.sessions.map((s) => s.sessionId), ['s2', 's3'])
  } finally {
    store.close()
  }
})

test('searchAll supports 1-2 char Chinese queries via instr fallback', () => {
  const store = seedStore()
  try {
    const one = store.searchAll({ query: '锁' })
    assert.equal(one.totalMatchedSessions, 2)
    assert.deepEqual(one.sessions.map((s) => s.sessionId), ['s1', 's2'])

    const two = store.searchAll({ query: '插件' })
    assert.equal(two.totalMatchedSessions, 2)
  } finally {
    store.close()
  }
})

test('searchAll applies role, workspace, time, exclusion and pagination filters', () => {
  const store = seedStore()
  try {
    const onlyUser = store.searchAll({ query: '锁', role: 'user' })
    assert.deepEqual(onlyUser.sessions.map((s) => s.sessionId), ['s2'])

    const wsA = store.searchAll({ query: '锁', workspaceId: 'ws-a' })
    assert.deepEqual(wsA.sessions.map((s) => s.sessionId), ['s1'])

    const ungrouped = store.searchAll({ query: 'dsh插件', workspaceId: UNGROUPED_FILTER })
    assert.deepEqual(ungrouped.sessions.map((s) => s.sessionId), ['s3'])

    const recentOnly = store.searchAll({ query: '锁', sinceTime: 3500 })
    assert.deepEqual(recentOnly.sessions.map((s) => s.sessionId), ['s1'])

    const excludeS1 = store.searchAll({ query: 'dsh插件', excludeSessionIds: ['s1'] })
    assert.deepEqual(excludeS1.sessions.map((s) => s.sessionId), ['s3'])

    const page1 = store.searchAll({ query: 'dsh插件', limit: 1, offset: 0 })
    assert.equal(page1.sessions.length, 1)
    assert.equal(page1.sessions[0].sessionId, 's1')
    assert.equal(page1.hasMore, true)

    const page2 = store.searchAll({ query: 'dsh插件', limit: 1, offset: 1 })
    assert.equal(page2.sessions.length, 1)
    assert.equal(page2.sessions[0].sessionId, 's3')
    assert.equal(page2.hasMore, false)
  } finally {
    store.close()
  }
})

test('upsertSession replaces old FTS entries and deleteSession cleans them up', () => {
  const store = seedStore()
  try {
    store.upsertSession(
      {
        sessionId: 's1',
        title: '插件设计讨论',
        cwd: 'E:\\ws\\alpha',
        workspaceId: 'ws-a',
        workspaceTitle: 'Alpha',
        updatedAt: 6000,
        live: true,
        fingerprint: 'live:1:10',
      },
      [{ seq: 10, turn: 2, role: 'assistant', time: 6000, text: '已改用全新的检索词 omegaToken。' }],
    )
    assert.equal(store.searchAll({ query: 'dsh插件' }).totalMatchedSessions, 1)
    assert.deepEqual(store.searchAll({ query: 'omegaToken' }).sessions.map((s) => s.sessionId), ['s1'])

    store.deleteSession('s1')
    assert.equal(store.searchAll({ query: 'omegaToken' }).totalMatchedSessions, 0)
    assert.equal(store.countSessions(), 2)
  } finally {
    store.close()
  }
})

test('searchSessionHits returns all ordered hits inside one session', () => {
  const store = seedStore()
  try {
    const res = store.searchSessionHits({ sessionId: 's2', query: '锁' })
    assert.equal(res.sessionId, 's2')
    assert.equal(res.totalMatches, 2)
    assert.deepEqual(res.hits.map((h) => h.seq), [1, 2])
  } finally {
    store.close()
  }
})
