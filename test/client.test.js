import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'client.js'), 'utf8')

function loadClient() {
  let loaded = null
  const styles = []
  const head = {
    appendChild: (node) => {
      node.parentNode = head
      styles.push(node)
    },
    removeChild: (node) => {
      const idx = styles.indexOf(node)
      if (idx !== -1) styles.splice(idx, 1)
      node.parentNode = null
    },
  }
  const context = {
    window: {
      __ModuleLoader__: { load: (def) => { loaded = def } },
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => {},
      setTimeout,
      clearTimeout,
      requestAnimationFrame: (fn) => { fn(); return 1 },
      cancelAnimationFrame: () => {},
    },
    document: {
      head,
      body: {},
      createElement: (tag) => ({
        tag,
        attrs: {},
        textContent: '',
        parentNode: null,
        setAttribute(k, v) { this.attrs[k] = v },
        getAttribute(k) { return this.attrs[k] },
      }),
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail } },
    Event: class Event { constructor(type) { this.type = type } },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }),
    navigator: { platform: 'Win32' },
    console,
    setTimeout,
    clearTimeout,
  }
  vm.runInNewContext(source, context, { filename: 'client.js' })
  assert.ok(loaded !== null, 'client.js must register itself with the ModuleLoader')

  const react = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useRef: (initial = null) => ({ current: initial }),
  }
  const module = loaded.factory((name) => {
    if (name === 'react') return react
    throw new Error('unexpected module: ' + name)
  })
  return { loaded, module, styles }
}

test('registers module under dsh-chat-search with expected inject list', () => {
  const { loaded, module } = loadClient()
  assert.equal(loaded.id, 'dsh-chat-search')
  assert.deepEqual([...module.inject], ['slots', 'uiWorkspace', 'sessions'])
})

test('apply installs style, header utility button and shell.overlay, and disposes cleanly', () => {
  const { module, styles } = loadClient()
  const regs = []
  const disposers = []
  let disposedCount = 0
  const ctx = {
    effect: (fn) => {
      const d = fn()
      if (typeof d === 'function') disposers.push(d)
      return d
    },
    get: () => null,
    slots: {
      inject: (_key, cb) => cb(),
      register: (options, component) => {
        regs.push({ options, component })
        return () => { disposedCount += 1 }
      },
    },
  }

  module.apply(ctx)
  assert.equal(styles.length, 1)
  assert.equal(regs.length, 2)
  const headerBtn = regs.find((r) => r.options.name === 'conversation.session.header.utilities')
  const overlay = regs.find((r) => r.options.name === 'shell.overlay')
  assert.ok(headerBtn && headerBtn.options.id === 'chat-search')
  assert.ok(overlay && overlay.options.id === 'chat-search')

  for (const d of disposers) d()
  assert.equal(styles.length, 0)
  assert.equal(disposedCount, 2)
})

test('shouldHandleShortcut matches Ctrl+F / Ctrl+Shift+F and macOS Cmd variants', () => {
  const { module } = loadClient()
  const { shouldHandleShortcut } = module.__test__

  assert.equal(shouldHandleShortcut({ ctrlKey: true, shiftKey: false, altKey: false, metaKey: false, code: 'KeyF', key: 'f' }, false), 'current')
  assert.equal(shouldHandleShortcut({ ctrlKey: true, shiftKey: true, altKey: false, metaKey: false, code: 'KeyF', key: 'F' }, false), 'all')
  assert.equal(shouldHandleShortcut({ ctrlKey: true, shiftKey: false, altKey: true, metaKey: false, code: 'KeyF', key: 'f' }, false), null)
  assert.equal(shouldHandleShortcut({ ctrlKey: false, shiftKey: false, altKey: false, metaKey: true, code: 'KeyF', key: 'f' }, true), 'current')
  assert.equal(shouldHandleShortcut({ ctrlKey: false, shiftKey: true, altKey: false, metaKey: true, code: 'KeyF', key: 'F' }, true), 'all')
  assert.equal(shouldHandleShortcut({ ctrlKey: true, shiftKey: false, altKey: false, metaKey: false, code: 'KeyK', key: 'k' }, false), null)
})

test('isEditableSearchBlock skips only terminal and code editor surfaces', () => {
  const { module } = loadClient()
  const { isEditableSearchBlock } = module.__test__

  assert.equal(isEditableSearchBlock({ closest: (sel) => (sel.includes('.xterm') ? {} : null) }), true)
  assert.equal(isEditableSearchBlock({ closest: () => null }), false)
  assert.equal(isEditableSearchBlock(null), false)
})

test('resolveCurrentSessionId and formatRelativeTime behave accurately', () => {
  const { module } = loadClient()
  const { resolveCurrentSessionId, formatRelativeTime } = module.__test__

  const list = {
    byId: {
      a: { id: 'a', retainedBy: {} },
      b: { id: 'b', retainedBy: { mainView: 1 } },
    },
  }
  assert.equal(resolveCurrentSessionId(list, false), 'b')
  assert.equal(resolveCurrentSessionId(list, true), undefined)

  const now = new Date(2026, 11, 26, 18, 0, 0).getTime()
  assert.equal(formatRelativeTime(0, now), '')
  assert.equal(formatRelativeTime(now - 20 * 1000, now), '刚刚')
  assert.equal(formatRelativeTime(now - 8 * 60 * 1000, now), '8m')
  assert.equal(formatRelativeTime(now - 2 * 3600 * 1000, now), '2h')
  assert.equal(formatRelativeTime(now - 5 * 86400 * 1000, now), '5d')
})

test('computeFloatingBarBounds positions below header and left of open right sidebar', () => {
  const { module } = loadClient()
  const { computeFloatingBarBounds } = module.__test__

  const makeDoc = ({ centerRect, headerRect, rightbarRects = [] }) => {
    const centerCol = { getBoundingClientRect: () => centerRect }
    const headerEl = { parentElement: centerCol, getBoundingClientRect: () => headerRect }
    const mainSlot = { parentElement: centerCol }
    const rightEls = rightbarRects.map((rect) => ({ getBoundingClientRect: () => rect }))
    return {
      querySelector: (sel) => {
        if (sel === '[data-slot="conversation.header"] header') return headerEl
        if (sel === '[data-slot="main"]') return mainSlot
        return null
      },
      querySelectorAll: (sel) => (sel.includes('data-rightbar-col') ? rightEls : []),
    }
  }

  // Right sidebar closed
  const closed = computeFloatingBarBounds(
    makeDoc({
      centerRect: { left: 260, right: 1400, top: 32, bottom: 900 },
      headerRect: { left: 260, right: 1400, top: 32, bottom: 80 },
    }),
    { innerWidth: 1400 },
  )
  assert.deepEqual({ ...closed }, { top: 88, right: 16, maxWidth: 476 })

  // Right sidebar docked open at x=920 (width 480)
  const dockedOpen = computeFloatingBarBounds(
    makeDoc({
      centerRect: { left: 260, right: 920, top: 32, bottom: 900 },
      headerRect: { left: 260, right: 920, top: 32, bottom: 80 },
      rightbarRects: [{ left: 920, right: 1400, top: 32, bottom: 900, width: 480, height: 868 }],
    }),
    { innerWidth: 1400 },
  )
  assert.deepEqual({ ...dockedOpen }, { top: 88, right: 496, maxWidth: 476 })

  // Right sidebar overlaid over center column and leaving narrow space
  const overlaidNarrow = computeFloatingBarBounds(
    makeDoc({
      centerRect: { left: 260, right: 1400, top: 32, bottom: 900 },
      headerRect: { left: 260, right: 1400, top: 32, bottom: 80 },
      rightbarRects: [{ left: 660, right: 1400, top: 32, bottom: 900, width: 740, height: 868 }],
    }),
    { innerWidth: 1400 },
  )
  assert.deepEqual({ ...overlaidNarrow }, { top: 88, right: 756, maxWidth: 368 })

  // Fullscreen overlay (left <= colRect.left + 80) is ignored so bar stays sane
  const fullscreenIgnored = computeFloatingBarBounds(
    makeDoc({
      centerRect: { left: 260, right: 1400, top: 32, bottom: 900 },
      headerRect: { left: 260, right: 1400, top: 32, bottom: 80 },
      rightbarRects: [{ left: 0, right: 1400, top: 0, bottom: 900, width: 1400, height: 900 }],
    }),
    { innerWidth: 1400 },
  )
  assert.deepEqual({ ...fullscreenIgnored }, { top: 88, right: 16, maxWidth: 476 })
})

test('isRectInViewport and findFirstVisibleHitIndex pick the first on-screen hit or return -1', () => {
  const { module } = loadClient()
  const { isRectInViewport, findFirstVisibleHitIndex } = module.__test__

  const vp = { top: 100, bottom: 600 }
  assert.equal(isRectInViewport({ top: 10, bottom: 90, width: 50, height: 80 }, vp), false)
  assert.equal(isRectInViewport({ top: 100, bottom: 120, width: 50, height: 20 }, vp), true)
  assert.equal(isRectInViewport({ top: 610, bottom: 640, width: 50, height: 30 }, vp), false)
  assert.equal(isRectInViewport({ top: 200, bottom: 200, width: 50, height: 0 }, vp), false)

  const makeTurnEl = (turn, role, text, rect, hidden = false) => {
    const textNode = {
      nodeValue: text,
      parentElement: { tagName: 'P', getAttribute: () => null, parentElement: null },
    }
    return {
      textNode,
      rect,
      hidden,
      getAttribute: (attr) => {
        if (attr === 'data-chat-flow-kind') return role === 'user' ? 'user-message' : 'assistant-step'
        if (attr === 'data-chat-turn') return String(turn)
        return null
      },
      closest: (sel) => (hidden && sel.includes('hidden') ? {} : null),
      getBoundingClientRect: () => rect,
    }
  }

  const makeMockDoc = (turns) => {
    const scroller = { getBoundingClientRect: () => ({ top: 100, bottom: 600, height: 500 }) }
    return {
      querySelector: (sel) => (sel === '[data-conversation-scroll]' ? scroller : null),
      querySelectorAll: (sel) => {
        const m = sel.match(/data-chat-turn="(\d+)"/)
        if (!m) return []
        const turnNum = Number(m[1])
        return turns.filter((t) => t.turn === turnNum).map((t) => t.el)
      },
      createTreeWalker: (root) => {
        let done = false
        return {
          nextNode: () => {
            if (done) return null
            done = true
            return root.textNode
          },
        }
      },
      createRange: () => {
        let owner = null
        return {
          setStart: (n) => { owner = n },
          setEnd: () => {},
          getBoundingClientRect: () => {
            const found = turns.find((t) => t.el.textNode === owner)
            return found ? found.el.rect : { top: 0, bottom: 0, width: 0, height: 0 }
          },
        }
      },
    }
  }

  const turnsVisible = [
    { turn: 1, el: makeTurnEl(1, 'user', 'Deep one', { top: -200, bottom: -170, width: 100, height: 30 }) },
    { turn: 2, el: makeTurnEl(2, 'assistant', 'Deep hidden', { top: 200, bottom: 230, width: 100, height: 30 }, true) },
    { turn: 3, el: makeTurnEl(3, 'assistant', 'Deep visible', { top: 260, bottom: 290, width: 100, height: 30 }) },
    { turn: 4, el: makeTurnEl(4, 'user', 'Deep below', { top: 750, bottom: 780, width: 100, height: 30 }) },
  ]
  const hits = [
    { turn: 1, role: 'user', occurrenceIndex: 0 },
    { turn: 2, role: 'assistant', occurrenceIndex: 0 },
    { turn: 3, role: 'assistant', occurrenceIndex: 0 },
    { turn: 4, role: 'user', occurrenceIndex: 0 },
  ]

  assert.equal(findFirstVisibleHitIndex(hits, { query: 'Deep' }, makeMockDoc(turnsVisible), { innerHeight: 800 }), 2)

  const turnsAllOffscreen = [
    { turn: 1, el: makeTurnEl(1, 'user', 'Deep above', { top: -200, bottom: -170, width: 100, height: 30 }) },
    { turn: 4, el: makeTurnEl(4, 'user', 'Deep below', { top: 750, bottom: 780, width: 100, height: 30 }) },
  ]
  assert.equal(
    findFirstVisibleHitIndex(
      [{ turn: 1, role: 'user', occurrenceIndex: 0 }, { turn: 4, role: 'user', occurrenceIndex: 0 }],
      { query: 'Deep' },
      makeMockDoc(turnsAllOffscreen),
      { innerHeight: 800 },
    ),
    -1,
  )
})

test('shouldResetOnSessionChange hides bar and clears state except intentional cross-session jumps or global modal', () => {
  const { module } = loadClient()
  const { shouldResetOnSessionChange } = module.__test__

  // Same session -> no reset
  assert.equal(shouldResetOnSessionChange({ prevSessionId: 's1', nextSessionId: 's1', open: true, mode: 'current' }), false)
  // Switching session while current bar is open -> reset
  assert.equal(shouldResetOnSessionChange({ prevSessionId: 's1', nextSessionId: 's2', open: true, mode: 'current' }), true)
  // Switching session while closed -> reset stale query
  assert.equal(shouldResetOnSessionChange({ prevSessionId: 's1', nextSessionId: 's2', open: false, mode: 'current' }), true)
  // Switching to global panel while bar is open -> reset
  assert.equal(shouldResetOnSessionChange({ prevSessionId: 's1', nextSessionId: undefined, open: true, mode: 'current' }), true)
  // Intentional cross-session jump from "全部会话" -> preserve
  assert.equal(shouldResetOnSessionChange({ prevSessionId: 's1', nextSessionId: 's2', open: true, mode: 'current', pendingTargetSessionId: 's2' }), false)
  // Global "全部会话" modal stays open across session switches
  assert.equal(shouldResetOnSessionChange({ prevSessionId: 's1', nextSessionId: 's2', open: true, mode: 'all' }), false)
})
