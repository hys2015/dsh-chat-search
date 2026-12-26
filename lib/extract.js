/**
 * Pure message extraction, matching, and excerpt utilities for dsh-chat-search.
 * Only plain text blocks of real `user/message` and `assistant/message` events
 * are indexed or searched (no reasoning, tool calls, or tool results).
 */

export const MAX_QUERY_LENGTH = 200
export const DEFAULT_MAX_PER_MESSAGE = 50
export const DEFAULT_MAX_HITS = 500

export function basenameOfPath(input) {
  if (typeof input !== 'string') return ''
  const trimmed = input.trim()
  if (trimmed === '') return ''
  const normalized = trimmed.replaceAll('\\', '/').replace(/\/+$/, '')
  if (normalized === '') return trimmed
  const slash = normalized.lastIndexOf('/')
  const base = slash === -1 ? normalized : normalized.slice(slash + 1)
  return base !== '' ? base : trimmed
}

function extractPlainText(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (
      block !== null
      && typeof block === 'object'
      && block.type === 'text'
      && typeof block.text === 'string'
    ) {
      const trimmed = block.text.trim()
      if (trimmed !== '') parts.push(trimmed)
    }
  }
  return parts.join('\n')
}

/**
 * Extract searchable user/assistant plain text messages from a session event log.
 * Tracks `turn` from `turn/start` events (or event payload when present).
 */
export function extractMessagesFromEvents(events) {
  if (!Array.isArray(events) || events.length === 0) return []
  const messages = []
  let currentTurn = 0

  for (let i = 0; i < events.length; i += 1) {
    const event = events[i]
    if (event === null || typeof event !== 'object') continue

    if (event.type === 'turn/start') {
      if (Number.isSafeInteger(event.data?.turn)) currentTurn = event.data.turn
      continue
    }

    if (event.type === 'user/message') {
      const sourceKind = event.data?.source?.kind
      if (typeof sourceKind === 'string' && sourceKind !== '' && sourceKind !== 'user') continue
      const text = extractPlainText(event.data?.content)
      if (text === '') continue
      const turn = Number.isSafeInteger(event.data?.turn) ? event.data.turn : currentTurn
      const seq = Number.isSafeInteger(event.seq) ? event.seq : i
      const time = typeof event.time === 'number' && Number.isFinite(event.time) ? event.time : 0
      messages.push({ seq, turn, role: 'user', time, text })
      continue
    }

    if (event.type === 'assistant/message') {
      const content = event.data?.message?.content ?? event.data?.content
      const text = extractPlainText(content)
      if (text === '') continue
      const turn = Number.isSafeInteger(event.data?.turn) ? event.data.turn : currentTurn
      const seq = Number.isSafeInteger(event.seq) ? event.seq : i
      const time = typeof event.time === 'number' && Number.isFinite(event.time) ? event.time : 0
      messages.push({ seq, turn, role: 'assistant', time, text })
    }
  }

  return messages
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function compileMatcher(query, options = {}) {
  if (typeof query !== 'string') {
    throw Object.assign(new Error('搜索关键词必须是字符串'), { code: 'bad-query', status: 400 })
  }
  if (query.includes('\0')) {
    throw Object.assign(new Error('搜索关键词不能包含空字符'), { code: 'bad-query', status: 400 })
  }
  const trimmed = query.trim()
  if (trimmed === '') {
    throw Object.assign(new Error('请输入搜索关键词'), { code: 'bad-query', status: 400 })
  }
  if (query.length > MAX_QUERY_LENGTH) {
    throw Object.assign(new Error(`搜索关键词不能超过 ${MAX_QUERY_LENGTH} 个字符`), { code: 'bad-query', status: 400 })
  }
  const caseSensitive = options.caseSensitive === true
  const regex = options.regex === true
  const flags = caseSensitive ? 'g' : 'gi'
  if (regex) {
    try {
      return new RegExp(query, flags)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw Object.assign(new Error(`无效的正则表达式：${detail}`), { code: 'bad-regex', status: 400 })
    }
  }
  return new RegExp(escapeRegExp(trimmed), flags)
}

export function buildExcerpt(text, start, end, options = {}) {
  const beforeChars = Number.isSafeInteger(options.beforeChars) ? options.beforeChars : 44
  const afterChars = Number.isSafeInteger(options.afterChars) ? options.afterChars : 84
  const sliceStart = Math.max(0, start - beforeChars)
  const sliceEnd = Math.min(text.length, end + afterChars)

  let before = text.slice(sliceStart, start).replace(/\s+/g, ' ').trimStart()
  if (sliceStart > 0) before = '…' + before

  const match = text.slice(start, end).replace(/\s+/g, ' ')

  let after = text.slice(end, sliceEnd).replace(/\s+/g, ' ').trimEnd()
  if (sliceEnd < text.length) after = after + '…'

  return { before, match, after }
}

export function findMatchesInText(text, matcher, options = {}) {
  if (typeof text !== 'string' || text === '' || !(matcher instanceof RegExp)) return []
  const maxPerMessage = Number.isSafeInteger(options.maxPerMessage) && options.maxPerMessage > 0
    ? options.maxPerMessage
    : DEFAULT_MAX_PER_MESSAGE
  const hits = []
  matcher.lastIndex = 0
  let match
  while ((match = matcher.exec(text)) !== null) {
    const matchText = match[0]
    if (matchText.length === 0) {
      matcher.lastIndex += 1
      if (matcher.lastIndex > text.length) break
      continue
    }
    const start = match.index
    const end = start + matchText.length
    const excerpt = buildExcerpt(text, start, end, options)
    hits.push({
      start,
      end,
      matchText,
      before: excerpt.before,
      match: excerpt.match,
      after: excerpt.after,
    })
    if (hits.length >= maxPerMessage) break
  }
  return hits
}

export function searchMessages(messages, query, options = {}) {
  const role = options.role === 'user' || options.role === 'assistant' ? options.role : 'all'
  const maxHits = Number.isSafeInteger(options.maxHits) && options.maxHits > 0
    ? options.maxHits
    : DEFAULT_MAX_HITS
  const matcher = compileMatcher(query, options)
  const hits = []
  let totalMatches = 0
  let truncated = false

  if (!Array.isArray(messages) || messages.length === 0) {
    return { hits, totalMatches, truncated }
  }

  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue
    if (role !== 'all' && msg.role !== role) continue
    const matches = findMatchesInText(msg.text, matcher, options)
    if (matches.length === 0) continue
    totalMatches += matches.length
    for (let occurrenceIndex = 0; occurrenceIndex < matches.length; occurrenceIndex += 1) {
      if (hits.length >= maxHits) {
        truncated = true
        break
      }
      const m = matches[occurrenceIndex]
      hits.push({
        seq: msg.seq,
        turn: msg.turn,
        role: msg.role,
        time: msg.time,
        occurrenceIndex,
        matchText: m.matchText,
        before: m.before,
        match: m.match,
        after: m.after,
      })
    }
  }

  return { hits, totalMatches, truncated }
}
