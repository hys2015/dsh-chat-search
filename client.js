// dsh-chat-search — Client half.
//
// Unified conversation content search with two switchable modes:
//   - "当前会话" (Ctrl+F / Cmd+F): lightweight top-right floating bar + expandable
//     hit list with prev/next stepping, role/case/regex toggles, loadThrough()
//     for unloaded history, and zero-DOM-mutation CSS Custom Highlight API.
//   - "全部会话" (Ctrl+Shift+F / Cmd+Shift+F): centered cross-workspace modal
//     backed by the Host's SQLite FTS5 trigram + LIKE fallback index, with
//     workspace/role/time/archived filters, expandable per-session hits, and
//     one-click jump straight to the matching turn and highlight.
window.__ModuleLoader__.load({
  id: 'dsh-chat-search',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const {
      useState,
      useEffect,
      useCallback,
      useMemo,
      useRef,
    } = React

    const PLUGIN_ID = 'dsh-chat-search'
    const API_PREFIX = '/dsh-chat-search'
    const HEADER_BUTTON_ID = 'chat-search'
    const OVERLAY_ID = 'chat-search'
    const OPEN_EVENT = 'dsh-chat-search:open'
    const STYLE_ATTR = 'data-dsh-chat-search'
    const UNGROUPED_FILTER = '__ungrouped__'
    const HIGHLIGHT_ALL = 'dcs-match'
    const HIGHLIGHT_ACTIVE = 'dcs-active'

    const ROLE_CYCLE = ['all', 'user', 'assistant']
    const ROLE_SHORT = { all: '全', user: '问', assistant: '答' }
    const ROLE_TITLE = { all: '搜索全部（提问 + 回答）', user: '仅搜索我的提问', assistant: '仅搜索助手回答' }
    const ROLE_BADGE = { user: '问', assistant: '答' }
    const PAGE_SIZE = 20

    // ------------------------------------------------------------- helpers

    function isMacPlatform() {
      try {
        if (typeof navigator === 'undefined') return false
        return /mac/i.test(navigator.platform || navigator.userAgent || '')
      } catch {
        return false
      }
    }

    function isEditableSearchBlock(target) {
      if (!target || typeof target.closest !== 'function') return false
      try {
        return Boolean(target.closest('.xterm, .cm-editor, .monaco-editor'))
      } catch {
        return false
      }
    }

    function shouldHandleShortcut(event, isMac) {
      if (!event || event.altKey === true || event.isComposing === true) return null
      const mod = isMac ? (event.metaKey === true && event.ctrlKey !== true) : (event.ctrlKey === true && event.metaKey !== true)
      if (!mod) return null
      const isF = event.code === 'KeyF' || (typeof event.key === 'string' && event.key.toLowerCase() === 'f')
      if (!isF) return null
      return event.shiftKey === true ? 'all' : 'current'
    }

    function resolveCurrentSessionId(list, panelActive) {
      if (panelActive) return undefined
      const byId = list && list.byId && typeof list.byId === 'object' ? list.byId : null
      if (!byId) return undefined
      for (const row of Object.values(byId)) {
        if (row && row.retainedBy && (row.retainedBy.mainView ?? 0) > 0) {
          return row.id
        }
      }
      return undefined
    }

    function shouldResetOnSessionChange({
      prevSessionId,
      nextSessionId,
      open,
      mode,
      pendingTargetSessionId,
    }) {
      if (prevSessionId === nextSessionId) return false
      if (pendingTargetSessionId && pendingTargetSessionId === nextSessionId) return false
      if (open && mode === 'all') return false
      return true
    }

    function basenameOfPath(input) {
      if (typeof input !== 'string') return ''
      const trimmed = input.trim()
      if (trimmed === '') return ''
      const normalized = trimmed.replaceAll('\\', '/').replace(/\/+$/, '')
      if (normalized === '') return trimmed
      const slash = normalized.lastIndexOf('/')
      const base = slash === -1 ? normalized : normalized.slice(slash + 1)
      return base !== '' ? base : trimmed
    }

    function pad2(value) {
      return value < 10 ? '0' + value : String(value)
    }

    function formatRelativeTime(ms, now = Date.now()) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return ''
      const diff = Math.max(0, now - ms)
      if (diff < 60 * 1000) return '刚刚'
      const minutes = Math.floor(diff / (60 * 1000))
      if (minutes < 60) return `${minutes}m`
      const hours = Math.floor(minutes / 60)
      if (hours < 24) return `${hours}h`
      const days = Math.floor(hours / 24)
      if (days < 7) return `${days}d`
      const date = new Date(ms)
      const current = new Date(now)
      if (date.getFullYear() === current.getFullYear()) {
        return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
      }
      return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
    }

    function formatFullDateTime(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return ''
      const d = new Date(ms)
      return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
    }

    function escapeRegExp(text) {
      return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    }

    function compileClientMatcher(query, options = {}) {
      if (typeof query !== 'string') return null
      const trimmed = query.trim()
      if (trimmed === '') return null
      const flags = options.caseSensitive === true ? 'g' : 'gi'
      try {
        if (options.regex === true) return new RegExp(query, flags)
        return new RegExp(escapeRegExp(trimmed), flags)
      } catch {
        return null
      }
    }

    async function api(method, body, signal) {
      const response = await fetch(`${API_PREFIX}/${method}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body === undefined ? {} : body),
        ...(signal ? { signal } : {}),
      })
      let data = {}
      try {
        data = await response.json()
      } catch {
        data = {}
      }
      if (!response.ok || data.ok === false) {
        const message = data && data.error && data.error.message
          ? data.error.message
          : `HTTP ${response.status}`
        const error = new Error(message)
        error.code = data && data.error ? data.error.code : undefined
        throw error
      }
      return data
    }

    // --------------------------------------------------- zero-DOM highlight

    function shouldSkipTextNode(node) {
      let el = node && node.parentElement ? node.parentElement : null
      while (el) {
        const tag = el.tagName ? el.tagName.toUpperCase() : ''
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return true
        if (typeof el.getAttribute === 'function' && el.getAttribute('aria-hidden') === 'true') return true
        el = el.parentElement
      }
      return false
    }

    function findTextRangesInElement(root, query, options = {}, doc = (typeof document !== 'undefined' ? document : null)) {
      if (!root || !doc || typeof doc.createTreeWalker !== 'function') return []
      const matcher = compileClientMatcher(query, options)
      if (!matcher) return []
      const showText = typeof NodeFilter !== 'undefined' ? NodeFilter.SHOW_TEXT : 4
      const walker = doc.createTreeWalker(root, showText)
      const segments = []
      let combined = ''
      let node
      while ((node = walker.nextNode()) !== null) {
        if (shouldSkipTextNode(node)) continue
        const value = node.nodeValue
        if (typeof value !== 'string' || value.length === 0) continue
        const start = combined.length
        combined += value
        segments.push({ node, start, end: combined.length })
      }
      if (segments.length === 0) return []

      const locatePos = (offset) => {
        let lo = 0
        let hi = segments.length - 1
        while (lo <= hi) {
          const mid = (lo + hi) >> 1
          const seg = segments[mid]
          if (offset < seg.start) hi = mid - 1
          else if (offset >= seg.end) lo = mid + 1
          else return { node: seg.node, offset: offset - seg.start }
        }
        return null
      }

      const ranges = []
      matcher.lastIndex = 0
      const limit = Number.isSafeInteger(options.maxRanges) ? options.maxRanges : 300
      let match
      while ((match = matcher.exec(combined)) !== null) {
        if (match[0].length === 0) {
          matcher.lastIndex += 1
          if (matcher.lastIndex > combined.length) break
          continue
        }
        const from = locatePos(match.index)
        const to = locatePos(match.index + match[0].length - 1)
        if (from && to && typeof doc.createRange === 'function') {
          try {
            const range = doc.createRange()
            range.setStart(from.node, from.offset)
            range.setEnd(to.node, to.offset + 1)
            ranges.push(range)
          } catch {
            // Skip invalid DOM ranges.
          }
        }
        if (ranges.length >= limit) break
      }
      return ranges
    }

    function clearHighlights() {
      try {
        if (typeof CSS !== 'undefined' && CSS.highlights) {
          CSS.highlights.delete(HIGHLIGHT_ALL)
          CSS.highlights.delete(HIGHLIGHT_ACTIVE)
        }
      } catch {
        // Highlight API unsupported or unavailable.
      }
    }

    function highlightRanges(allRanges, activeRange) {
      try {
        if (typeof CSS === 'undefined' || !CSS.highlights || typeof Highlight !== 'function') return
        if (Array.isArray(allRanges) && allRanges.length > 0) {
          CSS.highlights.set(HIGHLIGHT_ALL, new Highlight(...allRanges))
        } else {
          CSS.highlights.delete(HIGHLIGHT_ALL)
        }
        if (activeRange) {
          CSS.highlights.set(HIGHLIGHT_ACTIVE, new Highlight(activeRange))
        } else {
          CSS.highlights.delete(HIGHLIGHT_ACTIVE)
        }
      } catch {
        // Highlight API failure is cosmetic.
      }
    }

    function nextAnimationFrame() {
      return new Promise((resolve) => {
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
          window.requestAnimationFrame(() => resolve())
        } else {
          setTimeout(resolve, 16)
        }
      })
    }

    function findTurnElements(turn, doc = (typeof document !== 'undefined' ? document : null)) {
      if (!doc || typeof doc.querySelectorAll !== 'function' || !Number.isSafeInteger(turn)) return []
      const classic = Array.from(doc.querySelectorAll(`[data-chat-turn="${turn}"]`))
      if (classic.length > 0) return classic
      return Array.from(doc.querySelectorAll(`[data-bt-message-turn="${turn}"]`))
    }

    function findChatContainer(doc = (typeof document !== 'undefined' ? document : null)) {
      if (!doc || typeof doc.querySelector !== 'function') return null
      return doc.querySelector('[data-chat-flow]')
        || doc.querySelector('[data-bt-scroll]')
        || doc.querySelector('main')
    }

    function findHeaderElement(doc) {
      if (!doc || typeof doc.querySelector !== 'function') return null
      const classic = doc.querySelector('[data-slot="conversation.header"] header')
      if (classic) return classic
      const leading = doc.querySelector('[data-conversation-header-leading]')
      if (leading && typeof leading.closest === 'function') {
        const hdr = leading.closest('header')
        if (hdr) return hdr
      }
      return doc.querySelector('.bt-head')
    }

    function findCenterColumnElement(doc, headerEl) {
      if (!doc || typeof doc.querySelector !== 'function') return null
      const mainSlot = doc.querySelector('[data-slot="main"]')
      if (mainSlot && mainSlot.parentElement) return mainSlot.parentElement
      if (headerEl && headerEl.parentElement) return headerEl.parentElement
      const flow = doc.querySelector('[data-chat-flow]')
      if (flow && typeof flow.closest === 'function') {
        const phase = flow.closest('[data-phase]')
        if (phase) return phase
      }
      const btScroll = doc.querySelector('[data-bt-scroll]')
      if (btScroll && btScroll.parentElement) return btScroll.parentElement
      return null
    }

    function computeFloatingBarBounds(doc, win) {
      const viewW = (win && typeof win.innerWidth === 'number' && win.innerWidth > 0) ? win.innerWidth : 1280
      const headerEl = findHeaderElement(doc)
      const columnEl = findCenterColumnElement(doc, headerEl)

      let colRect = { left: 0, right: viewW, top: 0 }
      if (columnEl && typeof columnEl.getBoundingClientRect === 'function') {
        const measured = columnEl.getBoundingClientRect()
        if (measured && measured.right > measured.left) {
          colRect = measured
        }
      }

      let effectiveRight = colRect.right
      if (doc && typeof doc.querySelectorAll === 'function') {
        const rightbarCandidates = doc.querySelectorAll('[data-rightbar-col], [data-rightbar-col] > *, [data-sidebar-right-panel]')
        for (const el of rightbarCandidates) {
          if (!el || typeof el.getBoundingClientRect !== 'function') continue
          const rect = el.getBoundingClientRect()
          if (rect && rect.width > 0 && rect.left > colRect.left + 80 && rect.left < effectiveRight) {
            effectiveRight = Math.min(effectiveRight, rect.left)
          }
        }
      }

      const headerRect = headerEl && typeof headerEl.getBoundingClientRect === 'function'
        ? headerEl.getBoundingClientRect()
        : null
      const top = headerRect && headerRect.bottom > 0
        ? Math.round(headerRect.bottom + 8)
        : Math.round((colRect.top || 0) + 46)
      const right = Math.max(12, Math.round(viewW - effectiveRight + 16))
      const maxWidth = Math.max(240, Math.min(476, Math.round(effectiveRight - colRect.left - 32)))
      return { top, right, maxWidth }
    }

    function getChatViewportBounds(doc, win) {
      const fallback = { top: 0, bottom: (win && typeof win.innerHeight === 'number' && win.innerHeight > 0) ? win.innerHeight : 800 }
      if (!doc || typeof doc.querySelector !== 'function') return fallback
      let scrollEl = doc.querySelector('[data-conversation-scroll]') || doc.querySelector('[data-bt-scroll]')
      if (!scrollEl) {
        let cur = doc.querySelector('[data-chat-flow]')
        while (cur) {
          let isScrollable = false
          if (win && typeof win.getComputedStyle === 'function') {
            try {
              const overflowY = win.getComputedStyle(cur).overflowY
              if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') isScrollable = true
            } catch {
              // Ignore style lookup errors.
            }
          }
          if (!isScrollable && typeof cur.scrollHeight === 'number' && typeof cur.clientHeight === 'number' && cur.scrollHeight > cur.clientHeight + 1) {
            isScrollable = true
          }
          if (isScrollable) {
            scrollEl = cur
            break
          }
          cur = cur.parentElement
        }
      }
      if (scrollEl && typeof scrollEl.getBoundingClientRect === 'function') {
        const rect = scrollEl.getBoundingClientRect()
        if (rect && rect.height > 0) return { top: rect.top, bottom: rect.bottom }
      }
      return fallback
    }

    function isRectInViewport(rect, viewport) {
      if (!rect || !viewport) return false
      return Boolean(
        rect.height > 0
        && rect.width > 0
        && rect.bottom > viewport.top + 4
        && rect.top < viewport.bottom - 4,
      )
    }

    function isHiddenElement(el) {
      if (!el || typeof el.closest !== 'function') return false
      try {
        return Boolean(el.closest('[hidden], [data-turn-process-hidden="true"]'))
      } catch {
        return false
      }
    }

    function collectTurnRoleMatches(turn, role, queryOptions, doc, options = {}) {
      const turnEls = findTurnElements(turn, doc)
      const candidates = filterElementsByRole(turnEls, role)
      const matches = []
      for (const el of candidates) {
        if (options.skipHidden === true && isHiddenElement(el)) continue
        const ranges = findTextRangesInElement(el, queryOptions.query, queryOptions, doc)
        for (const range of ranges) {
          matches.push({ range, element: el })
        }
      }
      return { candidates, matches }
    }

    function findFirstVisibleHitIndex(hits, queryOptions, doc, win) {
      if (!Array.isArray(hits) || hits.length === 0 || !doc) return -1
      const viewport = getChatViewportBounds(doc, win)
      const cache = new Map()
      for (let i = 0; i < hits.length; i += 1) {
        const hit = hits[i]
        if (!hit || !Number.isSafeInteger(hit.turn)) continue
        const key = `${hit.turn}:${hit.role || 'all'}`
        let entry = cache.get(key)
        if (entry === undefined) {
          entry = collectTurnRoleMatches(hit.turn, hit.role, queryOptions, doc, { skipHidden: true })
          cache.set(key, entry)
        }
        const visibleCandidates = entry.candidates.filter((el) => !isHiddenElement(el))
        if (visibleCandidates.length === 0) continue
        const selected = entry.matches.length > 0
          ? (entry.matches[hit.occurrenceIndex] || entry.matches[0])
          : null
        const target = selected ? selected.range : visibleCandidates[0]
        if (!target || typeof target.getBoundingClientRect !== 'function') continue
        const rect = target.getBoundingClientRect()
        if (isRectInViewport(rect, viewport)) return i
      }
      return -1
    }

    function revealHiddenAncestors(element) {
      let revealed = false
      let cur = element
      while (cur && cur !== document.body) {
        if (
          (typeof cur.getAttribute === 'function' && cur.getAttribute('hidden') === 'until-found')
          || (typeof cur.getAttribute === 'function' && cur.getAttribute('data-turn-process-hidden') === 'true')
        ) {
          try {
            cur.dispatchEvent(new Event('beforematch', { bubbles: true }))
            revealed = true
          } catch {
            // Best effort.
          }
        }
        cur = cur.parentElement
      }
      return revealed
    }

    function flashElement(element) {
      if (!element || !element.classList) return
      try {
        element.classList.remove('dcs-flash')
        // Restart animation.
        void element.offsetWidth
        element.classList.add('dcs-flash')
        window.setTimeout(() => {
          try {
            element.classList.remove('dcs-flash')
          } catch {
            // Already removed.
          }
        }, 1600)
      } catch {
        // Cosmetic.
      }
    }

    function filterElementsByRole(elements, role) {
      if (!Array.isArray(elements) || elements.length === 0) return []
      if (role !== 'user' && role !== 'assistant') return elements
      const want = role === 'user' ? 'user-message' : 'assistant-step'
      const narrowed = elements.filter((el) => {
        const kind = typeof el.getAttribute === 'function' ? el.getAttribute('data-chat-flow-kind') : ''
        return kind === want
      })
      return narrowed.length > 0 ? narrowed : elements
    }

    async function waitForSessionOpen(ctx, sessionId, isCancelled, timeoutMs = 4000) {
      const deadline = Date.now() + timeoutMs
      while (!isCancelled()) {
        const sessions = ctx && typeof ctx.get === 'function' ? ctx.get('sessions') : null
        const binding = sessions && typeof sessions.binding === 'function' ? sessions.binding(sessionId) : null
        const snap = binding && binding.session && typeof binding.session.getSnapshot === 'function'
          ? binding.session.getSnapshot()
          : null
        if (binding && snap && snap.openState === 'open') return binding
        if (Date.now() >= deadline) return binding || null
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      return null
    }

    async function locateAndHighlightHit(ctx, currentSessionId, hit, queryOptions, isCancelled, options = {}) {
      if (!hit || !hit.sessionId || isCancelled()) return false
      const shouldScroll = options.scroll !== false

      if (shouldScroll) {
        if (hit.sessionId !== currentSessionId) {
          const uiWorkspace = ctx && typeof ctx.get === 'function' ? ctx.get('uiWorkspace') : null
          if (uiWorkspace && typeof uiWorkspace.openSession === 'function') {
            uiWorkspace.openSession(hit.sessionId)
          }
        }

        const binding = await waitForSessionOpen(ctx, hit.sessionId, isCancelled, 4000)
        if (isCancelled()) return false

        const existingTurns = findTurnElements(hit.turn)
        if (
          existingTurns.length === 0
          && binding
          && binding.session
          && typeof binding.session.getSnapshot === 'function'
          && binding.session.getSnapshot().hasMore === true
          && typeof binding.session.loadThrough === 'function'
          && typeof hit.seq === 'number'
        ) {
          try {
            await binding.session.loadThrough(hit.seq)
          } catch {
            // Soft failure: still try matching what is visible.
          }
          if (isCancelled()) return false
          await nextAnimationFrame()
          await nextAnimationFrame()
        }
      }

      const chatRoot = findChatContainer()
      const { candidates: candidateEls, matches: turnMatches } = collectTurnRoleMatches(
        hit.turn,
        hit.role,
        queryOptions,
        document,
        { skipHidden: !shouldScroll },
      )

      let targetMatch = turnMatches.length > 0
        ? (turnMatches[hit.occurrenceIndex] || turnMatches[0])
        : null
      let targetEl = targetMatch ? targetMatch.element : (candidateEls[0] || null)

      if (!targetMatch && chatRoot) {
        const allInChat = findTextRangesInElement(chatRoot, queryOptions.query, queryOptions)
        if (allInChat.length > 0) {
          targetMatch = {
            range: allInChat[0],
            element: allInChat[0].startContainer ? allInChat[0].startContainer.parentElement : chatRoot,
          }
          targetEl = targetMatch.element
        }
      }

      if (shouldScroll && targetEl && revealHiddenAncestors(targetEl)) {
        await nextAnimationFrame()
        if (isCancelled()) return false
      }

      const activeRange = targetMatch ? targetMatch.range : null
      const allVisibleRanges = chatRoot
        ? findTextRangesInElement(chatRoot, queryOptions.query, { ...queryOptions, maxRanges: 300 })
        : turnMatches.map((m) => m.range)

      highlightRanges(allVisibleRanges, activeRange)

      if (shouldScroll) {
        let scrollNode = targetEl
        if (activeRange && activeRange.startContainer) {
          const parent = activeRange.startContainer.parentElement || activeRange.startContainer.parentNode
          if (parent && typeof parent.scrollIntoView === 'function') scrollNode = parent
        }
        if (scrollNode && typeof scrollNode.scrollIntoView === 'function') {
          try {
            scrollNode.scrollIntoView({ behavior: 'smooth', block: 'center' })
          } catch {
            try { scrollNode.scrollIntoView() } catch {}
          }
        }
        flashElement(targetEl || scrollNode)
      }
      return activeRange !== null || targetEl !== null
    }

    // --------------------------------------------------------------- icons

    function glyph(paths) {
      return function Glyph(props) {
        const size = props && typeof props.size === 'number' ? props.size : 14
        const extra = props && typeof props.className === 'string' && props.className !== '' ? ' ' + props.className : ''
        return h('svg', {
          className: 'dcs-icon' + extra,
          width: size,
          height: size,
          viewBox: '0 0 20 20',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.5,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          focusable: false,
        }, paths.map((d, index) => h('path', { key: index, d })))
      }
    }

    const IconSearch = glyph(['M9 15a6 6 0 1 0 0-12 6 6 0 0 0 0 12z', 'M13.5 13.5l3.5 3.5'])
    const IconUp = glyph(['M5.5 12l4.5-4.5 4.5 4.5'])
    const IconDown = glyph(['M5.5 8l4.5 4.5 4.5-4.5'])
    const IconClose = glyph(['M5.5 5.5l9 9M14.5 5.5l-9 9'])
    const IconRefresh = glyph(['M16.2 10a6.2 6.2 0 1 1-1.9-4.5', 'M16.4 3.4v3.4H13'])
    const IconFolder = glyph(['M3.2 6.2h4.6l1.5 1.8h7.5v7.4H3.2z'])

    function ExcerptText({ before, match, after }) {
      return h('span', { className: 'dcs-excerpt' }, [
        before ? h('span', { key: 'b' }, before) : null,
        match ? h('mark', { key: 'm', className: 'dcs-mark' }, match) : null,
        after ? h('span', { key: 'a' }, after) : null,
      ])
    }

    // --------------------------------------------------- header button entry

    function HeaderSearchButton() {
      return h('button', {
        type: 'button',
        className: 'dcs-header-btn',
        title: '搜索对话内容 (Ctrl+F / Ctrl+Shift+F)',
        'aria-label': '搜索对话内容',
        onClick: () => {
          try {
            window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: { mode: 'current' } }))
          } catch {
            // Ignore.
          }
        },
      }, h(IconSearch, { size: 15 }))
    }

    // ------------------------------------------------------- error boundary

    function safe(label, Component) {
      if (typeof React.Component !== 'function') return Component
      class Guard extends React.Component {
        constructor(props) {
          super(props)
          this.state = { error: null }
        }
        static getDerivedStateFromError(error) {
          return { error }
        }
        componentDidCatch(error) {
          try { console.error(`[${PLUGIN_ID}] ${label} crashed:`, error) } catch {}
        }
        render() {
          if (this.state.error !== null) return null
          return h(Component, this.props)
        }
      }
      return Guard
    }

    // ------------------------------------------------------- search overlay

    function createSearchOverlay(ctx) {
      const isMac = isMacPlatform()

      return function SearchOverlay({
        useSessions,
        useWorkspaces,
        usePanelInfo,
      }) {
        const list = useSessions((s) => s)
        const workspacesSnap = useWorkspaces((s) => s)
        const panelActive = usePanelInfo((info) => info.activePanelId !== null)
        const currentSessionId = useMemo(
          () => resolveCurrentSessionId(list, panelActive),
          [list, panelActive],
        )

        const workspaces = workspacesSnap && Array.isArray(workspacesSnap.items)
          ? workspacesSnap.items
          : []
        const archivedIds = workspacesSnap && Array.isArray(workspacesSnap.archivedSessionIds)
          ? workspacesSnap.archivedSessionIds
          : []
        const archivedSet = useMemo(() => new Set(archivedIds), [archivedIds])

        const [open, setOpen] = useState(false)
        const [mode, setMode] = useState('current')
        const [query, setQuery] = useState('')
        const [role, setRole] = useState('all')
        const [caseSensitive, setCaseSensitive] = useState(false)
        const [regex, setRegex] = useState(false)

        // Current session state
        const [curHits, setCurHits] = useState([])
        const [curTotal, setCurTotal] = useState(0)
        const [curTruncated, setCurTruncated] = useState(false)
        const [curIndex, setCurIndex] = useState(-1)
        const [curLoading, setCurLoading] = useState(false)
        const [curError, setCurError] = useState('')
        const [curListOpen, setCurListOpen] = useState(false)
        const [barBounds, setBarBounds] = useState(null)

        // All sessions state
        const [wsFilter, setWsFilter] = useState('')
        const [sinceDays, setSinceDays] = useState(0)
        const [includeArchived, setIncludeArchived] = useState(false)
        const [allSessions, setAllSessions] = useState([])
        const [allTotalSessions, setAllTotalSessions] = useState(0)
        const [allTotalHits, setAllTotalHits] = useState(0)
        const [allIndexed, setAllIndexed] = useState(0)
        const [allHasMore, setAllHasMore] = useState(false)
        const [allLoading, setAllLoading] = useState(false)
        const [allError, setAllError] = useState('')
        const [reindexing, setReindexing] = useState(false)
        const [expandedHits, setExpandedHits] = useState({})
        const [selectedFlatIdx, setSelectedFlatIdx] = useState(0)
        const [statusToast, setStatusToast] = useState('')

        const inputRef = useRef(null)
        const jumpTokenRef = useRef(0)
        const pendingTargetRef = useRef(null)
        const prevSessionIdRef = useRef(currentSessionId)
        const curAbortRef = useRef(null)
        const allAbortRef = useRef(null)
        const toastTimerRef = useRef(null)

        const showHint = useCallback((text) => {
          setStatusToast(text)
          if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
          toastTimerRef.current = setTimeout(() => setStatusToast(''), 2400)
        }, [])

        const currentWorkspaceId = useMemo(() => {
          if (!currentSessionId) return ''
          const hit = workspaces.find((ws) => Array.isArray(ws.sessionIds) && ws.sessionIds.includes(currentSessionId))
          return hit && typeof hit.workspaceId === 'string' ? hit.workspaceId : ''
        }, [workspaces, currentSessionId])

        const effectiveWorkspaceId = wsFilter === '__current__' ? currentWorkspaceId : wsFilter

        const closeOverlay = useCallback(() => {
          jumpTokenRef.current += 1
          if (curAbortRef.current) { curAbortRef.current.abort(); curAbortRef.current = null }
          if (allAbortRef.current) { allAbortRef.current.abort(); allAbortRef.current = null }
          clearHighlights()
          setOpen(false)
          setCurListOpen(false)
        }, [])

        const openOverlay = useCallback((requestedMode) => {
          const nextMode = requestedMode === 'all' || !currentSessionId ? 'all' : 'current'
          setMode(nextMode)
          setOpen(true)
          setTimeout(() => {
            if (inputRef.current && typeof inputRef.current.focus === 'function') {
              inputRef.current.focus()
              if (typeof inputRef.current.select === 'function') inputRef.current.select()
            }
          }, 0)
        }, [currentSessionId])

        // Global shortcut + header button event listeners
        useEffect(() => {
          const onKeyDown = (event) => {
            const action = shouldHandleShortcut(event, isMac)
            if (action === null) return
            if (isEditableSearchBlock(event.target)) return
            event.preventDefault()
            event.stopPropagation()
            openOverlay(action)
          }
          const onOpenEvent = (event) => {
            const detail = event && event.detail ? event.detail : {}
            openOverlay(detail.mode === 'all' ? 'all' : 'current')
          }
          window.addEventListener('keydown', onKeyDown, true)
          window.addEventListener(OPEN_EVENT, onOpenEvent)
          return () => {
            window.removeEventListener('keydown', onKeyDown, true)
            window.removeEventListener(OPEN_EVENT, onOpenEvent)
            if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
            clearHighlights()
          }
        }, [isMac, openOverlay])

        const runLocate = useCallback((hit, qOpts, options) => {
          const token = ++jumpTokenRef.current
          const isCancelled = () => jumpTokenRef.current !== token
          void locateAndHighlightHit(ctx, currentSessionId, hit, qOpts, isCancelled, options)
        }, [currentSessionId])

        // Keep floating bar anchored inside center conversation column, left of any right drawer
        useEffect(() => {
          if (!open || mode !== 'current' || typeof document === 'undefined' || typeof window === 'undefined') {
            return undefined
          }
          let frame = 0
          let disposed = false
          const observedEls = new Set()
          let resizeObserver = null

          const syncBounds = () => {
            if (disposed) return
            const next = computeFloatingBarBounds(document, window)
            setBarBounds((prev) => (
              prev && prev.top === next.top && prev.right === next.right && prev.maxWidth === next.maxWidth
                ? prev
                : next
            ))
            if (resizeObserver) {
              const headerEl = findHeaderElement(document)
              const centerCol = findCenterColumnElement(document, headerEl)
              const rightCol = document.querySelector('[data-rightbar-col]')
              for (const el of [document.documentElement, centerCol, rightCol]) {
                if (el && !observedEls.has(el)) {
                  try {
                    resizeObserver.observe(el)
                    observedEls.add(el)
                  } catch {
                    // Ignore unobservable node.
                  }
                }
              }
            }
          }

          const scheduleSync = () => {
            if (disposed || frame !== 0) return
            if (typeof window.requestAnimationFrame === 'function') {
              frame = window.requestAnimationFrame(() => {
                frame = 0
                syncBounds()
              })
            } else {
              syncBounds()
            }
          }

          if (typeof ResizeObserver === 'function') {
            resizeObserver = new ResizeObserver(scheduleSync)
          }

          syncBounds()

          let mutationObserver = null
          if (typeof MutationObserver === 'function' && document.body) {
            mutationObserver = new MutationObserver((mutations) => {
              const onlySelf = mutations.every((m) => {
                const t = m && m.target
                return t && typeof t.closest === 'function' && Boolean(t.closest('.dcs-bar-wrap'))
              })
              if (onlySelf) return
              scheduleSync()
            })
            mutationObserver.observe(document.body, {
              childList: true,
              subtree: true,
              attributes: true,
              attributeFilter: [
                'data-rightbar-collapsed',
                'data-sidebar-collapsed',
                'data-rightbar-fullscreen',
                'data-dragging',
              ],
            })
          }

          window.addEventListener('resize', scheduleSync)

          return () => {
            disposed = true
            if (frame !== 0 && typeof window.cancelAnimationFrame === 'function') {
              window.cancelAnimationFrame(frame)
            }
            if (resizeObserver) resizeObserver.disconnect()
            if (mutationObserver) mutationObserver.disconnect()
            window.removeEventListener('resize', scheduleSync)
          }
        }, [open, mode, currentSessionId])

        // Hide and clear current-session search when switching sessions (except intentional jumps from "全部会话")
        useEffect(() => {
          const prevSessionId = prevSessionIdRef.current
          prevSessionIdRef.current = currentSessionId
          const pendingTargetSessionId = pendingTargetRef.current ? pendingTargetRef.current.sessionId : undefined
          if (!shouldResetOnSessionChange({
            prevSessionId,
            nextSessionId: currentSessionId,
            open,
            mode,
            pendingTargetSessionId,
          })) {
            return
          }
          jumpTokenRef.current += 1
          if (curAbortRef.current) { curAbortRef.current.abort(); curAbortRef.current = null }
          clearHighlights()
          setOpen(false)
          setCurListOpen(false)
          setQuery('')
          setCurHits([])
          setCurTotal(0)
          setCurTruncated(false)
          setCurIndex(-1)
          setCurError('')
          setCurLoading(false)
        }, [currentSessionId, open, mode])

        // Mode A: search current session
        useEffect(() => {
          if (!open || mode !== 'current') return undefined
          if (pendingTargetRef.current && pendingTargetRef.current.sessionId !== currentSessionId) {
            return undefined
          }
          if (!currentSessionId || query.trim() === '') {
            if (curAbortRef.current) { curAbortRef.current.abort(); curAbortRef.current = null }
            setCurHits([])
            setCurTotal(0)
            setCurTruncated(false)
            setCurIndex(-1)
            setCurError('')
            setCurLoading(false)
            clearHighlights()
            return undefined
          }

          const controller = new AbortController()
          if (curAbortRef.current) curAbortRef.current.abort()
          curAbortRef.current = controller
          setCurLoading(true)
          setCurError('')

          const timer = setTimeout(() => {
            api('search-current', {
              sessionId: currentSessionId,
              query,
              role,
              caseSensitive,
              regex,
            }, controller.signal).then((data) => {
              if (controller.signal.aborted) return
              const hits = Array.isArray(data.hits) ? data.hits : []
              setCurHits(hits)
              setCurTotal(Number.isFinite(data.totalMatches) ? data.totalMatches : hits.length)
              setCurTruncated(data.truncated === true)
              setCurLoading(false)

              if (hits.length === 0) {
                setCurIndex(-1)
                clearHighlights()
                return
              }

              const pending = pendingTargetRef.current
              if (pending && pending.sessionId === currentSessionId) {
                let targetIdx = 0
                const found = hits.findIndex(
                  (item) => item.seq === pending.seq && item.occurrenceIndex === pending.occurrenceIndex,
                )
                const fallback = found !== -1 ? found : hits.findIndex((item) => item.turn === pending.turn)
                if (fallback !== -1) targetIdx = fallback
                pendingTargetRef.current = null
                setCurIndex(targetIdx)
                runLocate({ sessionId: currentSessionId, ...hits[targetIdx] }, { query, caseSensitive, regex }, { scroll: true })
                return
              }

              const visibleIdx = findFirstVisibleHitIndex(
                hits,
                { query, caseSensitive, regex },
                document,
                window,
              )
              if (visibleIdx !== -1) {
                setCurIndex(visibleIdx)
                runLocate({ sessionId: currentSessionId, ...hits[visibleIdx] }, { query, caseSensitive, regex }, { scroll: false })
              } else {
                setCurIndex(0)
                runLocate({ sessionId: currentSessionId, ...hits[0] }, { query, caseSensitive, regex }, { scroll: true })
              }
            }).catch((error) => {
              if (controller.signal.aborted) return
              setCurLoading(false)
              setCurHits([])
              setCurTotal(0)
              setCurIndex(-1)
              setCurError(error && error.message ? error.message : '搜索失败')
              clearHighlights()
            })
          }, 180)

          return () => {
            clearTimeout(timer)
            controller.abort()
          }
        }, [open, mode, currentSessionId, query, role, caseSensitive, regex, runLocate])

        const stepCurrent = useCallback((delta) => {
          if (curHits.length === 0 || !currentSessionId) return
          const next = (curIndex + delta + curHits.length) % curHits.length
          setCurIndex(next)
          runLocate({ sessionId: currentSessionId, ...curHits[next] }, { query, caseSensitive, regex })
        }, [curHits, curIndex, currentSessionId, query, caseSensitive, regex, runLocate])

        // Mode B: search all sessions
        const fetchAllSessions = useCallback((offset, append) => {
          if (query.trim() === '') {
            if (allAbortRef.current) { allAbortRef.current.abort(); allAbortRef.current = null }
            setAllSessions([])
            setAllTotalSessions(0)
            setAllTotalHits(0)
            setAllHasMore(false)
            setAllError('')
            setAllLoading(false)
            return undefined
          }
          const controller = new AbortController()
          if (allAbortRef.current) allAbortRef.current.abort()
          allAbortRef.current = controller
          setAllLoading(true)
          setAllError('')

          api('search-all', {
            query,
            role,
            workspaceId: effectiveWorkspaceId,
            sinceDays,
            excludeSessionIds: includeArchived ? [] : archivedIds,
            limit: PAGE_SIZE,
            offset,
          }, controller.signal).then((data) => {
            if (controller.signal.aborted) return
            const nextSessions = Array.isArray(data.sessions) ? data.sessions : []
            setAllSessions((prev) => (append ? prev.concat(nextSessions) : nextSessions))
            setAllTotalSessions(Number.isFinite(data.totalMatchedSessions) ? data.totalMatchedSessions : nextSessions.length)
            setAllTotalHits(Number.isFinite(data.totalHits) ? data.totalHits : 0)
            setAllIndexed(Number.isFinite(data.indexedSessions) ? data.indexedSessions : 0)
            setAllHasMore(data.hasMore === true)
            setAllLoading(false)
            if (!append) {
              setExpandedHits({})
              setSelectedFlatIdx(0)
            }
          }).catch((error) => {
            if (controller.signal.aborted) return
            setAllLoading(false)
            setAllError(error && error.message ? error.message : '全局搜索失败')
          })
          return controller
        }, [query, role, effectiveWorkspaceId, sinceDays, includeArchived, archivedIds])

        useEffect(() => {
          if (!open || mode !== 'all') return undefined
          if (query.trim() === '') {
            setAllSessions([])
            setAllTotalSessions(0)
            setAllTotalHits(0)
            setAllHasMore(false)
            setAllError('')
            setAllLoading(false)
            return undefined
          }
          const timer = setTimeout(() => {
            fetchAllSessions(0, false)
          }, 220)
          return () => {
            clearTimeout(timer)
            if (allAbortRef.current) { allAbortRef.current.abort(); allAbortRef.current = null }
          }
        }, [open, mode, query, role, effectiveWorkspaceId, sinceDays, includeArchived, fetchAllSessions])

        const expandSessionHits = useCallback(async (sessionId) => {
          setExpandedHits((prev) => ({ ...prev, [sessionId]: { loading: true, hits: [], error: '' } }))
          try {
            const data = await api('session-hits', { sessionId, query, role })
            setExpandedHits((prev) => ({
              ...prev,
              [sessionId]: { loading: false, hits: Array.isArray(data.hits) ? data.hits : [], error: '' },
            }))
          } catch (error) {
            setExpandedHits((prev) => ({
              ...prev,
              [sessionId]: { loading: false, hits: [], error: error && error.message ? error.message : '加载失败' },
            }))
          }
        }, [query, role])

        const handleReindex = useCallback(async () => {
          if (reindexing) return
          setReindexing(true)
          try {
            const data = await api('reindex', {})
            setAllIndexed(Number.isFinite(data.indexedSessions) ? data.indexedSessions : 0)
            showHint(`索引已重建（${data.indexedSessions ?? 0} 个会话）`)
            if (query.trim() !== '') fetchAllSessions(0, false)
          } catch (error) {
            showHint('重建失败：' + (error && error.message ? error.message : '未知错误'))
          } finally {
            setReindexing(false)
          }
        }, [reindexing, query, fetchAllSessions, showHint])

        const jumpFromAll = useCallback((session, hit) => {
          if (archivedSet.has(session.sessionId)) {
            showHint('已归档会话无法直接打开')
            return
          }
          pendingTargetRef.current = {
            sessionId: session.sessionId,
            seq: hit.seq,
            turn: hit.turn,
            role: hit.role,
            occurrenceIndex: hit.occurrenceIndex,
          }
          setCaseSensitive(false)
          setRegex(false)
          setMode('current')
          setCurListOpen(false)
          runLocate({ sessionId: session.sessionId, ...hit }, { query, caseSensitive: false, regex: false })
        }, [archivedSet, showHint, runLocate, query])

        // Flat list for keyboard nav in Mode B
        const flatHits = useMemo(() => {
          const out = []
          for (const session of allSessions) {
            const exp = expandedHits[session.sessionId]
            const hits = exp && !exp.loading && exp.hits.length > 0 ? exp.hits : session.previews
            for (const hit of Array.isArray(hits) ? hits : []) {
              out.push({ session, hit })
            }
          }
          return out
        }, [allSessions, expandedHits])

        if (!open) return null

        // --------------------------------------------- render Mode A bar
        if (mode === 'current') {
          const hasQuery = query.trim() !== ''
          const counterText = curLoading
            ? '搜索中…'
            : (curError !== ''
                ? '错误'
                : (hasQuery
                    ? (curHits.length > 0 ? `${curIndex + 1} / ${curHits.length}${curTruncated ? '+' : ''}` : '无结果')
                    : ''))

          return h('div', {
            className: 'dcs-bar-wrap',
            role: 'search',
            'aria-label': '当前会话搜索',
            style: barBounds
              ? {
                  top: `${barBounds.top}px`,
                  right: `${barBounds.right}px`,
                  width: `${barBounds.maxWidth}px`,
                }
              : undefined,
          }, [
            h('div', { key: 'bar', className: 'dcs-bar' }, [
              h(IconSearch, { key: 'icon', size: 14, className: 'dcs-bar-icon' }),
              h('input', {
                key: 'input',
                ref: inputRef,
                type: 'text',
                className: 'dcs-bar-input',
                value: query,
                placeholder: currentSessionId ? '搜索当前会话…' : '请先打开一个会话',
                'aria-label': '搜索关键词',
                onChange: (event) => setQuery(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    event.stopPropagation()
                    closeOverlay()
                  } else if (event.key === 'Enter') {
                    event.preventDefault()
                    stepCurrent(event.shiftKey ? -1 : 1)
                  }
                },
              }),
              counterText !== ''
                ? h('button', {
                    key: 'counter',
                    type: 'button',
                    className: 'dcs-bar-counter' + (curError !== '' ? ' dcs-bar-counter-err' : ''),
                    disabled: curHits.length === 0,
                    title: curHits.length > 0 ? '展开/收起命中列表' : undefined,
                    onClick: () => setCurListOpen((prev) => !prev),
                  }, counterText)
                : null,
              h('button', {
                key: 'prev',
                type: 'button',
                className: 'dcs-icon-btn',
                disabled: curHits.length === 0,
                title: '上一条 (Shift+Enter)',
                'aria-label': '上一条',
                onClick: () => stepCurrent(-1),
              }, h(IconUp, { size: 14 })),
              h('button', {
                key: 'next',
                type: 'button',
                className: 'dcs-icon-btn',
                disabled: curHits.length === 0,
                title: '下一条 (Enter)',
                'aria-label': '下一条',
                onClick: () => stepCurrent(1),
              }, h(IconDown, { size: 14 })),
              h('span', { key: 'sep1', className: 'dcs-bar-sep' }),
              h('button', {
                key: 'role',
                type: 'button',
                className: 'dcs-toggle-btn' + (role !== 'all' ? ' dcs-toggle-btn-on' : ''),
                title: ROLE_TITLE[role],
                onClick: () => {
                  const idx = ROLE_CYCLE.indexOf(role)
                  setRole(ROLE_CYCLE[(idx + 1) % ROLE_CYCLE.length])
                },
              }, ROLE_SHORT[role]),
              h('button', {
                key: 'case',
                type: 'button',
                className: 'dcs-toggle-btn' + (caseSensitive ? ' dcs-toggle-btn-on' : ''),
                title: '区分大小写',
                'aria-pressed': caseSensitive,
                onClick: () => setCaseSensitive((v) => !v),
              }, 'Aa'),
              h('button', {
                key: 'regex',
                type: 'button',
                className: 'dcs-toggle-btn' + (regex ? ' dcs-toggle-btn-on' : ''),
                title: '正则表达式',
                'aria-pressed': regex,
                onClick: () => setRegex((v) => !v),
              }, '.*'),
              h('span', { key: 'sep2', className: 'dcs-bar-sep' }),
              h('button', {
                key: 'switch-all',
                type: 'button',
                className: 'dcs-link-btn',
                title: '切换到全部会话搜索 (Ctrl+Shift+F)',
                onClick: () => {
                  setCurListOpen(false)
                  setMode('all')
                  setTimeout(() => { if (inputRef.current) inputRef.current.focus() }, 0)
                },
              }, '全部'),
              h('button', {
                key: 'close',
                type: 'button',
                className: 'dcs-icon-btn',
                title: '关闭 (Esc)',
                'aria-label': '关闭搜索',
                onClick: closeOverlay,
              }, h(IconClose, { size: 13 })),
            ]),
            curError !== ''
              ? h('div', { key: 'err', className: 'dcs-bar-error' }, curError)
              : null,
            curListOpen && curHits.length > 0
              ? h('div', { key: 'dropdown', className: 'dcs-bar-dropdown', role: 'listbox', 'aria-label': '当前会话命中列表' },
                  curHits.map((hit, idx) => h('button', {
                    key: `${hit.seq}:${hit.occurrenceIndex}`,
                    type: 'button',
                    role: 'option',
                    'aria-selected': idx === curIndex,
                    className: 'dcs-hit-row' + (idx === curIndex ? ' dcs-hit-row-active' : ''),
                    onClick: () => {
                      setCurIndex(idx)
                      runLocate({ sessionId: currentSessionId, ...hit }, { query, caseSensitive, regex })
                    },
                  }, [
                    h('span', { key: 'badge', className: `dcs-role-badge dcs-role-${hit.role}` }, ROLE_BADGE[hit.role] || '讯'),
                    h('span', { key: 'turn', className: 'dcs-hit-turn' }, `T${hit.turn}`),
                    h(ExcerptText, { key: 'excerpt', before: hit.before, match: hit.match, after: hit.after }),
                  ])))
              : null,
          ])
        }

        // ------------------------------------------- render Mode B modal
        let flatCursor = 0
        return h('div', {
          className: 'dcs-backdrop',
          role: 'dialog',
          'aria-modal': true,
          'aria-label': '全部会话搜索',
          onMouseDown: (event) => {
            if (event.target === event.currentTarget) closeOverlay()
          },
        }, [
          h('div', { key: 'modal', className: 'dcs-modal' }, [
            // Header tabs
            h('div', { key: 'head', className: 'dcs-modal-head' }, [
              h('div', { key: 'tabs', className: 'dcs-tabs' }, [
                h('button', {
                  key: 'tab-cur',
                  type: 'button',
                  className: 'dcs-tab',
                  disabled: !currentSessionId,
                  onClick: () => {
                    if (!currentSessionId) return
                    setMode('current')
                    setTimeout(() => { if (inputRef.current) inputRef.current.focus() }, 0)
                  },
                }, '当前会话'),
                h('button', {
                  key: 'tab-all',
                  type: 'button',
                  className: 'dcs-tab dcs-tab-active',
                }, '全部会话'),
              ]),
              statusToast !== ''
                ? h('span', { key: 'toast', className: 'dcs-modal-toast' }, statusToast)
                : null,
              h('button', {
                key: 'esc',
                type: 'button',
                className: 'dcs-esc-btn',
                onClick: closeOverlay,
              }, 'Esc 关闭'),
            ]),

            // Input bar
            h('div', { key: 'search-row', className: 'dcs-modal-search' }, [
              h(IconSearch, { key: 'icon', size: 16, className: 'dcs-modal-search-icon' }),
              h('input', {
                key: 'input',
                ref: inputRef,
                type: 'text',
                className: 'dcs-modal-input',
                value: query,
                placeholder: '输入中文、英文或代码片段（支持 1-2 字短词及子串）…',
                'aria-label': '全部会话搜索关键词',
                onChange: (event) => setQuery(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    event.stopPropagation()
                    closeOverlay()
                  } else if (event.key === 'ArrowDown') {
                    if (flatHits.length === 0) return
                    event.preventDefault()
                    setSelectedFlatIdx((idx) => (idx + 1) % flatHits.length)
                  } else if (event.key === 'ArrowUp') {
                    if (flatHits.length === 0) return
                    event.preventDefault()
                    setSelectedFlatIdx((idx) => (idx - 1 + flatHits.length) % flatHits.length)
                  } else if (event.key === 'Enter') {
                    if (flatHits.length === 0) return
                    event.preventDefault()
                    const target = flatHits[selectedFlatIdx] || flatHits[0]
                    if (target) jumpFromAll(target.session, target.hit)
                  }
                },
              }),
              query !== ''
                ? h('button', {
                    key: 'clear',
                    type: 'button',
                    className: 'dcs-icon-btn',
                    title: '清空',
                    'aria-label': '清空',
                    onClick: () => {
                      setQuery('')
                      if (inputRef.current) inputRef.current.focus()
                    },
                  }, h(IconClose, { size: 13 }))
                : null,
            ]),

            // Filters
            h('div', { key: 'filters', className: 'dcs-filters' }, [
              h('select', {
                key: 'ws',
                className: 'dcs-select',
                value: wsFilter,
                'aria-label': '筛选工作区',
                onChange: (event) => setWsFilter(event.target.value),
              }, [
                h('option', { key: 'all', value: '' }, '全部工作区'),
                currentWorkspaceId !== '' ? h('option', { key: 'cur', value: '__current__' }, '仅当前工作区') : null,
                ...workspaces.map((ws) => {
                  let wsPath = typeof ws.path === 'string' ? ws.path.trim() : ''
                  if (wsPath === '' && typeof ws.defaultEnvironmentId === 'string' && ws.defaultEnvironmentId !== '') {
                    const environments = workspacesSnap && Array.isArray(workspacesSnap.environments)
                      ? workspacesSnap.environments
                      : []
                    const env = environments.find((entry) => entry && entry.environmentId === ws.defaultEnvironmentId)
                    const firstDir = env && Array.isArray(env.resources)
                      ? env.resources.find((resource) => resource && typeof resource.path === 'string' && resource.path.trim() !== '')
                      : null
                    if (firstDir !== null) wsPath = firstDir.path.trim()
                  }
                  const label = (typeof ws.title === 'string' && ws.title.trim() !== '')
                    ? ws.title.trim()
                    : (basenameOfPath(wsPath) || ws.workspaceId)
                  return h('option', { key: ws.workspaceId, value: ws.workspaceId }, label)
                }),
                h('option', { key: 'ungrouped', value: UNGROUPED_FILTER }, '未分组'),
              ]),
              h('div', { key: 'roles', className: 'dcs-seg' }, [
                [['all', '全部'], ['user', '我的提问'], ['assistant', '助手回答']].map(([val, label]) => h('button', {
                  key: val,
                  type: 'button',
                  className: 'dcs-seg-btn' + (role === val ? ' dcs-seg-btn-active' : ''),
                  onClick: () => setRole(val),
                }, label)),
              ]),
              h('select', {
                key: 'time',
                className: 'dcs-select',
                value: String(sinceDays),
                'aria-label': '筛选时间范围',
                onChange: (event) => setSinceDays(Number(event.target.value) || 0),
              }, [
                h('option', { key: '0', value: '0' }, '全部时间'),
                h('option', { key: '7', value: '7' }, '近 7 天'),
                h('option', { key: '30', value: '30' }, '近 30 天'),
              ]),
              h('label', { key: 'arch', className: 'dcs-check-label' }, [
                h('input', {
                  key: 'cb',
                  type: 'checkbox',
                  checked: includeArchived,
                  onChange: (event) => setIncludeArchived(event.target.checked),
                }),
                '含已归档',
              ]),
              h('button', {
                key: 'reindex',
                type: 'button',
                className: 'dcs-icon-btn dcs-reindex-btn',
                title: '重建全文索引',
                'aria-label': '重建全文索引',
                disabled: reindexing,
                onClick: () => { void handleReindex() },
              }, h(IconRefresh, { size: 13, className: reindexing ? 'dcs-spin' : '' })),
            ]),

            // Results
            h('div', { key: 'body', className: 'dcs-modal-body' }, [
              allError !== ''
                ? h('div', { key: 'err', className: 'dcs-empty dcs-empty-err' }, allError)
                : null,
              query.trim() === ''
                ? h('div', { key: 'hint', className: 'dcs-empty' }, '输入关键词即可在所有工作区的对话记录中搜索（默认仅搜提问与回答）')
                : null,
              query.trim() !== '' && allLoading && allSessions.length === 0
                ? h('div', { key: 'loading', className: 'dcs-empty' }, '正在索引并搜索…')
                : null,
              query.trim() !== '' && !allLoading && allError === '' && allSessions.length === 0
                ? h('div', { key: 'none', className: 'dcs-empty' }, '没有找到匹配的会话记录')
                : null,
              ...allSessions.map((session) => {
                const isArchived = archivedSet.has(session.sessionId)
                const exp = expandedHits[session.sessionId]
                const shownHits = exp && !exp.loading && exp.hits.length > 0 ? exp.hits : session.previews
                const remaining = session.hitCount - (Array.isArray(shownHits) ? shownHits.length : 0)
                return h('div', {
                  key: session.sessionId,
                  className: 'dcs-session-card' + (isArchived ? ' dcs-session-card-archived' : ''),
                }, [
                  h('div', { key: 'hdr', className: 'dcs-session-hdr' }, [
                    h('span', { key: 'ws', className: 'dcs-ws-chip' }, [
                      h(IconFolder, { key: 'fi', size: 11 }),
                      session.workspaceTitle || basenameOfPath(session.cwd) || '未分组',
                    ]),
                    h('span', { key: 'title', className: 'dcs-session-title' }, session.title || session.sessionId),
                    isArchived ? h('span', { key: 'arch', className: 'dcs-arch-badge' }, '已归档') : null,
                    h('span', { key: 'hits', className: 'dcs-hit-count' }, `${session.hitCount} 处`),
                    h('span', { key: 'time', className: 'dcs-time', title: formatFullDateTime(session.updatedAt) }, formatRelativeTime(session.updatedAt)),
                  ]),
                  h('div', { key: 'hits-list', className: 'dcs-session-hits' },
                    (Array.isArray(shownHits) ? shownHits : []).map((hit) => {
                      const thisIdx = flatCursor
                      flatCursor += 1
                      const active = thisIdx === selectedFlatIdx
                      return h('button', {
                        key: `${hit.seq}:${hit.occurrenceIndex}`,
                        type: 'button',
                        className: 'dcs-hit-row' + (active ? ' dcs-hit-row-active' : ''),
                        onMouseEnter: () => setSelectedFlatIdx(thisIdx),
                        onClick: () => jumpFromAll(session, hit),
                      }, [
                        h('span', { key: 'badge', className: `dcs-role-badge dcs-role-${hit.role}` }, ROLE_BADGE[hit.role] || '讯'),
                        h('span', { key: 'turn', className: 'dcs-hit-turn' }, `T${hit.turn}`),
                        h(ExcerptText, { key: 'ex', before: hit.before, match: hit.match, after: hit.after }),
                      ])
                    })),
                  remaining > 0 && !(exp && exp.loading)
                    ? h('button', {
                        key: 'expand',
                        type: 'button',
                        className: 'dcs-expand-hits-btn',
                        onClick: () => { void expandSessionHits(session.sessionId) },
                      }, `查看其余 ${remaining} 处命中`)
                    : null,
                  exp && exp.loading
                    ? h('div', { key: 'exp-loading', className: 'dcs-expand-loading' }, '正在加载该会话的全部命中…')
                    : null,
                  exp && exp.error
                    ? h('div', { key: 'exp-err', className: 'dcs-expand-loading dcs-empty-err' }, exp.error)
                    : null,
                ])
              }),
            ]),

            // Footer
            h('div', { key: 'foot', className: 'dcs-modal-foot' }, [
              h('span', { key: 'stats', className: 'dcs-foot-stats' },
                query.trim() !== ''
                  ? `命中 ${allTotalSessions} 个会话 · 共 ${allTotalHits} 处 · 已索引 ${allIndexed} 个会话`
                  : (allIndexed > 0 ? `已索引 ${allIndexed} 个会话` : '首次搜索时自动构建本地索引')),
              allHasMore
                ? h('button', {
                    key: 'more',
                    type: 'button',
                    className: 'dcs-more-btn',
                    disabled: allLoading,
                    onClick: () => fetchAllSessions(allSessions.length, true),
                  }, allLoading ? '加载中…' : '加载更多')
                : null,
            ]),
          ]),
        ])
      }
    }

    // -------------------------------------------------------------- styles

    const CSS_TEXT = `
    ::highlight(dcs-match) {
      background-color: rgba(250, 204, 21, 0.34);
      color: inherit;
    }
    ::highlight(dcs-active) {
      background-color: rgba(249, 115, 22, 0.52);
      color: inherit;
    }
    .dcs-flash {
      animation: dcs-flash-ring 1.5s ease-out;
    }
    @keyframes dcs-flash-ring {
      0% { box-shadow: 0 0 0 2px rgba(249, 115, 22, 0.72); border-radius: 8px; }
      100% { box-shadow: 0 0 0 0 transparent; border-radius: 8px; }
    }

    .dcs-header-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 28px;
      padding: 0;
      border: none;
      border-radius: var(--dsw-radius-sm, 6px);
      background: transparent;
      color: var(--dsw-alias-label-secondary, #6b7280);
      cursor: pointer;
    }
    @media (hover: hover) {
      .dcs-header-btn:hover {
        background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12));
        color: var(--dsw-alias-label-primary, #1f2329);
      }
    }
    .dcs-header-btn:focus-visible {
      outline: var(--dsw-focus-ring-width, 1.5px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4d6bfe));
      outline-offset: -2px;
    }

    /* Mode A: floating bar */
    .dcs-bar-wrap {
      position: fixed;
      top: calc(var(--dsh-frame-top-clearance, 0px) + 46px);
      right: 16px;
      z-index: 2147482300;
      width: min(476px, calc(100vw - 32px));
      display: flex;
      flex-direction: column;
      gap: 6px;
      pointer-events: auto;
      font-size: 12px;
      color: var(--dsw-alias-label-primary, var(--bt-ink, #1f2329));
    }
    .dcs-bar {
      display: flex;
      align-items: center;
      gap: 4px;
      height: 38px;
      padding: 0 6px 0 10px;
      box-sizing: border-box;
      border-radius: var(--dsw-radius-md, 10px);
      border: 0.5px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.3));
      background: var(--dsw-alias-menu-bg, var(--dsw-alias-bg-layer-1, var(--bt-surface, #ffffff)));
      box-shadow: 0 8px 28px rgba(0, 0, 0, 0.18), 0 2px 6px rgba(0, 0, 0, 0.08);
    }
    .dcs-bar-icon { flex: none; color: var(--dsw-alias-label-tertiary, #81858c); }
    .dcs-bar-input {
      flex: 1 1 auto;
      min-width: 80px;
      border: none;
      outline: none;
      background: transparent;
      color: inherit;
      font: inherit;
      font-size: 13px;
    }
    .dcs-bar-counter {
      flex: none;
      height: 22px;
      padding: 0 6px;
      border: none;
      border-radius: 5px;
      background: transparent;
      color: var(--dsw-alias-label-tertiary, #81858c);
      font: inherit;
      font-size: 11px;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      cursor: pointer;
    }
    .dcs-bar-counter:disabled { cursor: default; }
    .dcs-bar-counter:not(:disabled):hover {
      background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12));
      color: inherit;
    }
    .dcs-bar-counter-err { color: var(--dsw-alias-state-error-primary, #e5534b); }
    .dcs-bar-sep {
      flex: none;
      width: 0.5px;
      height: 16px;
      margin: 0 2px;
      background: var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.24));
    }
    .dcs-icon-btn {
      flex: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      padding: 0;
      border: none;
      border-radius: 5px;
      background: transparent;
      color: var(--dsw-alias-label-secondary, #6b7280);
      cursor: pointer;
    }
    .dcs-icon-btn:disabled { opacity: 0.4; cursor: default; }
    .dcs-icon-btn:not(:disabled):hover {
      background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12));
      color: var(--dsw-alias-label-primary, #1f2329);
    }
    .dcs-toggle-btn {
      flex: none;
      height: 22px;
      min-width: 24px;
      padding: 0 5px;
      border: none;
      border-radius: 5px;
      background: transparent;
      color: var(--dsw-alias-label-tertiary, #81858c);
      font: inherit;
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
    }
    .dcs-toggle-btn:hover {
      background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12));
      color: var(--dsw-alias-label-primary, #1f2329);
    }
    .dcs-toggle-btn-on {
      background: rgba(77, 107, 254, 0.14);
      background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #4d6bfe) 15%, transparent);
      color: var(--dsw-alias-state-business-primary, #4d6bfe);
    }
    .dcs-link-btn {
      flex: none;
      height: 24px;
      padding: 0 6px;
      border: none;
      border-radius: 5px;
      background: transparent;
      color: var(--dsw-alias-state-business-primary, #4d6bfe);
      font: inherit;
      font-size: 11px;
      white-space: nowrap;
      cursor: pointer;
    }
    .dcs-link-btn:hover {
      background: rgba(77, 107, 254, 0.1);
    }
    .dcs-bar-error {
      padding: 6px 10px;
      border-radius: 8px;
      font-size: 12px;
      color: var(--dsw-alias-state-error-primary, #e5534b);
      background: var(--dsw-alias-menu-bg, var(--dsw-alias-bg-layer-1, #ffffff));
      border: 0.5px solid var(--dsw-alias-state-error-primary, #e5534b);
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.12);
    }
    .dcs-bar-dropdown {
      max-height: 300px;
      overflow-y: auto;
      padding: 4px;
      border-radius: var(--dsw-radius-md, 10px);
      border: 0.5px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.28));
      background: var(--dsw-alias-menu-bg, var(--dsw-alias-bg-layer-1, #ffffff));
      box-shadow: 0 8px 28px rgba(0, 0, 0, 0.18);
      display: flex;
      flex-direction: column;
      gap: 1px;
    }

    /* Mode B: centered modal */
    .dcs-backdrop {
      position: fixed;
      inset: 0;
      z-index: 2147482400;
      display: flex;
      align-items: flex-start;
      justify-content: center;
      padding-top: min(10vh, 72px);
      box-sizing: border-box;
      background: rgba(0, 0, 0, 0.36);
      backdrop-filter: blur(2px);
      pointer-events: auto;
    }
    .dcs-modal {
      width: min(740px, calc(100vw - 32px));
      max-height: min(640px, calc(100vh - 104px));
      display: flex;
      flex-direction: column;
      overflow: hidden;
      border-radius: 12px;
      border: 0.5px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.3));
      background: var(--dsw-alias-menu-bg, var(--dsw-alias-bg-layer-1, var(--bt-surface, #ffffff)));
      color: var(--dsw-alias-label-primary, var(--bt-ink, #1f2329));
      box-shadow: 0 18px 54px rgba(0, 0, 0, 0.28);
      font-size: 13px;
    }
    .dcs-modal-head {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 14px 8px;
      border-bottom: 0.5px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.18));
    }
    .dcs-tabs { display: inline-flex; gap: 4px; }
    .dcs-tab {
      height: 26px;
      padding: 0 10px;
      border: none;
      border-radius: 6px;
      background: transparent;
      color: var(--dsw-alias-label-secondary, #6b7280);
      font: inherit;
      font-size: 12px;
      cursor: pointer;
    }
    .dcs-tab:disabled { opacity: 0.45; cursor: default; }
    .dcs-tab-active {
      background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.14));
      color: var(--dsw-alias-label-primary, #1f2329);
      font-weight: 500;
    }
    .dcs-modal-toast {
      margin-left: auto;
      font-size: 11px;
      color: var(--dsw-alias-state-business-primary, #4d6bfe);
    }
    .dcs-esc-btn {
      margin-left: auto;
      height: 24px;
      padding: 0 8px;
      border: 0.5px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.24));
      border-radius: 6px;
      background: transparent;
      color: var(--dsw-alias-label-tertiary, #81858c);
      font: inherit;
      font-size: 11px;
      cursor: pointer;
    }
    .dcs-modal-toast + .dcs-esc-btn { margin-left: 0; }
    .dcs-modal-search {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 14px;
      border-bottom: 0.5px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.16));
    }
    .dcs-modal-search-icon { flex: none; color: var(--dsw-alias-label-tertiary, #81858c); }
    .dcs-modal-input {
      flex: 1 1 auto;
      min-width: 0;
      border: none;
      outline: none;
      background: transparent;
      color: inherit;
      font: inherit;
      font-size: 15px;
      line-height: 22px;
    }
    .dcs-filters {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      padding: 8px 14px;
      border-bottom: 0.5px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.16));
      font-size: 12px;
    }
    .dcs-select {
      height: 26px;
      max-width: 180px;
      padding: 0 6px;
      border: 0.5px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.28));
      border-radius: 6px;
      background: var(--dsw-alias-bg-layer-2, transparent);
      color: inherit;
      font: inherit;
      font-size: 12px;
    }
    .dcs-seg {
      display: inline-flex;
      padding: 2px;
      border-radius: 6px;
      background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.1));
    }
    .dcs-seg-btn {
      height: 22px;
      padding: 0 8px;
      border: none;
      border-radius: 4px;
      background: transparent;
      color: var(--dsw-alias-label-secondary, #6b7280);
      font: inherit;
      font-size: 11px;
      cursor: pointer;
    }
    .dcs-seg-btn-active {
      background: var(--dsw-alias-bg-layer-1, #ffffff);
      color: var(--dsw-alias-label-primary, #1f2329);
      font-weight: 500;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
    }
    .dcs-check-label {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 11px;
      color: var(--dsw-alias-label-secondary, #6b7280);
      cursor: pointer;
      user-select: none;
    }
    .dcs-reindex-btn { margin-left: auto; }
    .dcs-modal-body {
      flex: 1 1 auto;
      min-height: 160px;
      overflow-y: auto;
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .dcs-empty {
      padding: 36px 16px;
      text-align: center;
      color: var(--dsw-alias-label-tertiary, #81858c);
      font-size: 13px;
    }
    .dcs-empty-err { color: var(--dsw-alias-state-error-primary, #e5534b); }
    .dcs-session-card {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 8px 10px;
      border-radius: 10px;
      border: 0.5px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.2));
      background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.04));
    }
    .dcs-session-card-archived { opacity: 0.72; }
    .dcs-session-hdr {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }
    .dcs-ws-chip {
      flex: none;
      display: inline-flex;
      align-items: center;
      gap: 3px;
      max-width: 140px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      padding: 1px 6px;
      border-radius: 4px;
      background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12));
      color: var(--dsw-alias-label-tertiary, #81858c);
      font-size: 11px;
    }
    .dcs-session-title {
      flex: 1 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 600;
      font-size: 13px;
    }
    .dcs-arch-badge {
      flex: none;
      padding: 0 5px;
      border-radius: 4px;
      font-size: 10px;
      color: var(--dsw-alias-label-tertiary, #81858c);
      border: 0.5px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.28));
    }
    .dcs-hit-count {
      flex: none;
      font-size: 11px;
      color: var(--dsw-alias-state-business-primary, #4d6bfe);
      font-variant-numeric: tabular-nums;
    }
    .dcs-time {
      flex: none;
      font-size: 11px;
      color: var(--dsw-alias-label-tertiary, #81858c);
      font-variant-numeric: tabular-nums;
    }
    .dcs-session-hits { display: flex; flex-direction: column; gap: 2px; }
    .dcs-hit-row {
      display: flex;
      align-items: baseline;
      gap: 6px;
      width: 100%;
      padding: 5px 7px;
      box-sizing: border-box;
      border: none;
      border-radius: 6px;
      background: transparent;
      color: inherit;
      font: inherit;
      font-size: 12px;
      line-height: 18px;
      text-align: left;
      cursor: pointer;
    }
    .dcs-hit-row:hover,
    .dcs-hit-row-active {
      background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.14));
    }
    .dcs-role-badge {
      flex: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 18px;
      height: 18px;
      border-radius: 4px;
      font-size: 10px;
      font-weight: 600;
    }
    .dcs-role-user {
      background: rgba(77, 107, 254, 0.14);
      color: var(--dsw-alias-state-business-primary, #4d6bfe);
    }
    .dcs-role-assistant {
      background: rgba(63, 185, 80, 0.14);
      color: var(--dsw-alias-state-success-primary, #3fb950);
    }
    .dcs-hit-turn {
      flex: none;
      font-size: 10px;
      color: var(--dsw-alias-label-tertiary, #81858c);
      font-variant-numeric: tabular-nums;
    }
    .dcs-excerpt {
      flex: 1 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--dsw-alias-label-secondary, #4b5563);
    }
    .dcs-mark {
      background: rgba(250, 204, 21, 0.42);
      color: var(--dsw-alias-label-primary, #1f2329);
      border-radius: 2px;
      padding: 0 1px;
    }
    .dcs-expand-hits-btn {
      align-self: flex-start;
      padding: 2px 8px;
      border: none;
      border-radius: 5px;
      background: transparent;
      color: var(--dsw-alias-state-business-primary, #4d6bfe);
      font: inherit;
      font-size: 11px;
      cursor: pointer;
    }
    .dcs-expand-hits-btn:hover { background: rgba(77, 107, 254, 0.1); }
    .dcs-expand-loading {
      padding: 2px 8px;
      font-size: 11px;
      color: var(--dsw-alias-label-tertiary, #81858c);
    }
    .dcs-modal-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 14px;
      border-top: 0.5px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.18));
      font-size: 11px;
      color: var(--dsw-alias-label-tertiary, #81858c);
    }
    .dcs-foot-stats { font-variant-numeric: tabular-nums; }
    .dcs-more-btn {
      height: 24px;
      padding: 0 10px;
      border: 0.5px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.28));
      border-radius: 6px;
      background: transparent;
      color: var(--dsw-alias-label-primary, #1f2329);
      font: inherit;
      font-size: 11px;
      cursor: pointer;
    }
    .dcs-more-btn:hover:not(:disabled) {
      background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12));
    }
    .dcs-spin { animation: dcs-spin 0.9s linear infinite; }
    @keyframes dcs-spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) {
      .dcs-flash, .dcs-spin { animation: none !important; }
    }
    `

    // --------------------------------------------------------------- apply

    function apply(ctx) {
      try {
        const installStyle = () => {
          const style = document.createElement('style')
          style.setAttribute(STYLE_ATTR, 'style')
          style.textContent = CSS_TEXT
          document.head.appendChild(style)
          return () => {
            try {
              if (style.parentNode) style.parentNode.removeChild(style)
            } catch {
              // Already removed.
            }
          }
        }
        if (ctx && typeof ctx.effect === 'function') ctx.effect(installStyle, `${PLUGIN_ID}: styles`)
        else installStyle()
      } catch {
        // Styling failure is not fatal.
      }

      try {
        ctx.effect(
          () => ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
            name: 'conversation.session.header.utilities',
            id: HEADER_BUTTON_ID,
            order: 35,
          }, safe('HeaderSearchButton', HeaderSearchButton))),
          `${PLUGIN_ID}: header search button`,
        )
      } catch (error) {
        try { console.error(`[${PLUGIN_ID}] header button failed:`, error) } catch {}
      }

      const SearchOverlay = safe('SearchOverlay', createSearchOverlay(ctx))
      try {
        ctx.effect(
          () => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
            name: 'shell.overlay',
            id: OVERLAY_ID,
            order: 55,
          }, SearchOverlay)),
          `${PLUGIN_ID}: search overlay`,
        )
      } catch (error) {
        try { console.error(`[${PLUGIN_ID}] overlay registration failed:`, error) } catch {}
      }
    }

    return {
      inject: ['slots', 'uiWorkspace', 'sessions'],
      apply,
      __test__: {
        PLUGIN_ID,
        API_PREFIX,
        OPEN_EVENT,
        HEADER_BUTTON_ID,
        OVERLAY_ID,
        UNGROUPED_FILTER,
        isEditableSearchBlock,
        shouldHandleShortcut,
        resolveCurrentSessionId,
        shouldResetOnSessionChange,
        basenameOfPath,
        compileClientMatcher,
        findTextRangesInElement,
        highlightRanges,
        clearHighlights,
        computeFloatingBarBounds,
        getChatViewportBounds,
        isRectInViewport,
        findFirstVisibleHitIndex,
        formatRelativeTime,
        formatFullDateTime,
      },
    }
  },
})
