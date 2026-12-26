import test from 'node:test'
import assert from 'node:assert/strict'
import {
  basenameOfPath,
  buildExcerpt,
  compileMatcher,
  extractMessagesFromEvents,
  findMatchesInText,
  searchMessages,
} from '../lib/extract.js'

test('extractMessagesFromEvents keeps only real user and assistant plain text blocks', () => {
  const events = [
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    {
      type: 'user/message',
      seq: 2,
      time: 1000,
      data: {
        source: { kind: 'user' },
        content: [
          { type: 'text', text: '帮我设计一个dsh插件' },
          { type: 'image', url: 'ignored' },
        ],
      },
    },
    {
      type: 'user/message',
      seq: 3,
      time: 1050,
      data: {
        source: { kind: 'system' },
        content: [{ type: 'text', text: 'injected context must be ignored' }],
      },
    },
    {
      type: 'assistant/message',
      seq: 4,
      time: 1100,
      data: {
        message: {
          content: [
            { type: 'reasoning', text: 'internal thinking ignored' },
            { type: 'tool-call', name: 'read_file', arguments: '{"path":"secret"}' },
            { type: 'text', text: '推荐命名 dsh-recent-sessions，采用纯前端架构。' },
          ],
        },
      },
    },
    {
      type: 'tool/result',
      seq: 5,
      time: 1200,
      data: { message: { content: [{ type: 'text', text: 'tool output ignored' }] } },
    },
    { type: 'turn/start', seq: 6, data: { turn: 2 } },
    {
      type: 'assistant/message',
      seq: 7,
      time: 1300,
      data: {
        content: [{ type: 'text', text: '第二轮回答 openSession 跳转逻辑。' }],
      },
    },
  ]

  const messages = extractMessagesFromEvents(events)
  assert.equal(messages.length, 3)
  assert.deepEqual(messages[0], {
    seq: 2,
    turn: 1,
    role: 'user',
    time: 1000,
    text: '帮我设计一个dsh插件',
  })
  assert.deepEqual(messages[1], {
    seq: 4,
    turn: 1,
    role: 'assistant',
    time: 1100,
    text: '推荐命名 dsh-recent-sessions，采用纯前端架构。',
  })
  assert.deepEqual(messages[2], {
    seq: 7,
    turn: 2,
    role: 'assistant',
    time: 1300,
    text: '第二轮回答 openSession 跳转逻辑。',
  })
})

test('compileMatcher handles substring escaping, case sensitivity, and invalid regex errors', () => {
  const m1 = compileMatcher('foo(bar).baz')
  assert.ok(m1.test('match foo(bar).baz here'))
  assert.equal(compileMatcher('foo(bar).baz').test('fooXbarYbaz'), false)

  const m2 = compileMatcher('Session', { caseSensitive: true })
  assert.equal(m2.test('opensession'), false)
  assert.equal(compileMatcher('Session', { caseSensitive: true }).test('openSession'), true)

  const m3 = compileMatcher('turn_\\d+', { regex: true })
  assert.equal(m3.test('at turn_12 ok'), true)

  assert.throws(() => compileMatcher('   '), (err) => err.code === 'bad-query' && err.status === 400)
  assert.throws(() => compileMatcher('a\0b'), (err) => err.code === 'bad-query' && err.status === 400)
  assert.throws(() => compileMatcher('[unclosed', { regex: true }), (err) => err.code === 'bad-regex' && err.status === 400)
})

test('findMatchesInText guards zero-length regex and captures multiple occurrences', () => {
  const zeroLen = compileMatcher('(?=a)', { regex: true })
  assert.doesNotThrow(() => findMatchesInText('aaa', zeroLen))

  const matcher = compileMatcher('插件')
  const hits = findMatchesInText('第一个插件和第二个插件都很实用', matcher)
  assert.equal(hits.length, 2)
  assert.equal(hits[0].match, '插件')
  assert.equal(hits[1].match, '插件')
})

test('buildExcerpt collapses whitespace and adds ellipsis when truncated', () => {
  const text = 'A'.repeat(60) + '  hello\nworld  ' + 'B'.repeat(120)
  const start = text.indexOf('hello')
  const end = start + 'hello\nworld'.length
  const ex = buildExcerpt(text, start, end, { beforeChars: 10, afterChars: 10 })
  assert.ok(ex.before.startsWith('…'))
  assert.equal(ex.match, 'hello world')
  assert.ok(ex.after.endsWith('…'))
})

test('searchMessages filters by role and tracks occurrenceIndex per message', () => {
  const messages = [
    { seq: 1, turn: 1, role: 'user', time: 100, text: '测试 foo 与 foo' },
    { seq: 2, turn: 1, role: 'assistant', time: 200, text: '回答 FOO' },
  ]
  const all = searchMessages(messages, 'foo')
  assert.equal(all.totalMatches, 3)
  assert.deepEqual(all.hits.map((h) => [h.seq, h.role, h.occurrenceIndex]), [
    [1, 'user', 0],
    [1, 'user', 1],
    [2, 'assistant', 0],
  ])
  const onlyUser = searchMessages(messages, 'foo', { role: 'user' })
  assert.equal(onlyUser.totalMatches, 2)
  const onlyAssistant = searchMessages(messages, 'FOO', { role: 'assistant', caseSensitive: true })
  assert.equal(onlyAssistant.totalMatches, 1)
})

test('basenameOfPath handles Windows and POSIX paths', () => {
  assert.equal(basenameOfPath('E:\\workspace\\demo\\'), 'demo')
  assert.equal(basenameOfPath('/home/dev/project/'), 'project')
  assert.equal(basenameOfPath(''), '')
})
