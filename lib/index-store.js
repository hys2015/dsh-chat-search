/**
 * Disposable SQLite derived full-text index for dsh-chat-search.
 * Uses Node's built-in `node:sqlite` (DatabaseSync) with FTS5 `trigram` for
 * 3+ char queries (great for Chinese & code substrings) and `instr(lower(...))`
 * fallback for 1-2 char queries.
 */
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { compileMatcher, findMatchesInText, searchMessages } from './extract.js'

export const SCHEMA_VERSION = 1
export const APP_ID = 0x44435331 // 'DCS1'
export const UNGROUPED_FILTER = '__ungrouped__'

const CANDIDATE_LIMIT = 2000
const PREVIEW_PER_SESSION = 3

function quoteFtsPhrase(query) {
  return `"${query.replaceAll('"', '""')}"`
}

export class SearchIndexStore {
  constructor(dbPath) {
    this.dbPath = dbPath
    this.db = null
  }

  ensureOpen() {
    if (this.db !== null) return this.db
    if (this.dbPath !== ':memory:') {
      mkdirSync(path.dirname(this.dbPath), { recursive: true })
    }
    const db = new DatabaseSync(this.dbPath)
    try {
      const appId = Number(db.prepare('PRAGMA application_id').get()?.application_id ?? 0)
      const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
      const existingTables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*'")
        .all()
        .map((row) => row.name)

      if (appId !== 0 && appId !== APP_ID) {
        throw new Error(`search index database at "${this.dbPath}" belongs to another application`)
      }
      if (appId === 0 && existingTables.length > 0) {
        throw new Error(`search index database at "${this.dbPath}" is not an empty or recognized index`)
      }
      if (appId === APP_ID && version !== SCHEMA_VERSION) {
        this._dropSchema(db)
      }
      if (this.dbPath !== ':memory:') {
        db.exec('PRAGMA journal_mode = WAL')
      }
      this._ensureSchema(db)
      this.db = db
      return db
    } catch (error) {
      db.close()
      throw error
    }
  }

  _dropSchema(db) {
    db.exec('DROP TRIGGER IF EXISTS messages_ai')
    db.exec('DROP TRIGGER IF EXISTS messages_ad')
    db.exec('DROP TABLE IF EXISTS messages_fts')
    db.exec('DROP TABLE IF EXISTS messages')
    db.exec('DROP TABLE IF EXISTS sessions_meta')
    db.exec('PRAGMA user_version = 0')
  }

  _ensureSchema(db) {
    db.exec(`PRAGMA application_id = ${APP_ID}`)
    db.exec(`
      CREATE TABLE IF NOT EXISTS sessions_meta (
        session_id      TEXT PRIMARY KEY,
        title           TEXT NOT NULL,
        cwd             TEXT NOT NULL,
        workspace_id    TEXT NOT NULL,
        workspace_title TEXT NOT NULL,
        updated_at      INTEGER NOT NULL,
        live            INTEGER NOT NULL,
        fingerprint     TEXT NOT NULL
      ) STRICT
    `)
    db.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        seq        INTEGER NOT NULL,
        turn       INTEGER NOT NULL,
        role       TEXT NOT NULL,
        time       INTEGER NOT NULL,
        text       TEXT NOT NULL
      ) STRICT
    `)
    db.exec('CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, seq)')
    db.exec('CREATE INDEX IF NOT EXISTS idx_messages_time ON messages(time DESC)')
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
        text,
        content='messages',
        content_rowid='id',
        tokenize='trigram'
      )
    `)
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text);
      END
    `)
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, text) VALUES('delete', old.id, old.text);
      END
    `)
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
  }

  close() {
    if (this.db === null) return
    try {
      this.db.close()
    } finally {
      this.db = null
    }
  }

  getSessionMeta(sessionId) {
    const db = this.ensureOpen()
    return db.prepare(
      'SELECT session_id, title, cwd, workspace_id, workspace_title, updated_at, live, fingerprint FROM sessions_meta WHERE session_id = ?',
    ).get(sessionId) ?? null
  }

  listIndexedSessionIds() {
    const db = this.ensureOpen()
    return db.prepare('SELECT session_id FROM sessions_meta').all().map((row) => row.session_id)
  }

  countSessions() {
    const db = this.ensureOpen()
    return Number(db.prepare('SELECT COUNT(*) AS c FROM sessions_meta').get()?.c ?? 0)
  }

  upsertSession(meta, messages) {
    const db = this.ensureOpen()
    db.exec('BEGIN')
    try {
      db.prepare('DELETE FROM messages WHERE session_id = ?').run(meta.sessionId)
      db.prepare(`
        INSERT INTO sessions_meta (
          session_id, title, cwd, workspace_id, workspace_title, updated_at, live, fingerprint
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET
          title = excluded.title,
          cwd = excluded.cwd,
          workspace_id = excluded.workspace_id,
          workspace_title = excluded.workspace_title,
          updated_at = excluded.updated_at,
          live = excluded.live,
          fingerprint = excluded.fingerprint
      `).run(
        meta.sessionId,
        String(meta.title ?? ''),
        String(meta.cwd ?? ''),
        String(meta.workspaceId ?? ''),
        String(meta.workspaceTitle ?? ''),
        Number.isFinite(meta.updatedAt) ? meta.updatedAt : 0,
        meta.live ? 1 : 0,
        String(meta.fingerprint ?? ''),
      )

      const insertMsg = db.prepare(`
        INSERT INTO messages (session_id, seq, turn, role, time, text)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      for (const msg of Array.isArray(messages) ? messages : []) {
        if (!msg || typeof msg.text !== 'string' || msg.text === '') continue
        insertMsg.run(
          meta.sessionId,
          Number.isSafeInteger(msg.seq) ? msg.seq : 0,
          Number.isSafeInteger(msg.turn) ? msg.turn : 0,
          msg.role === 'user' ? 'user' : 'assistant',
          Number.isFinite(msg.time) ? msg.time : 0,
          msg.text,
        )
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  deleteSession(sessionId) {
    const db = this.ensureOpen()
    db.exec('BEGIN')
    try {
      db.prepare('DELETE FROM messages WHERE session_id = ?').run(sessionId)
      db.prepare('DELETE FROM sessions_meta WHERE session_id = ?').run(sessionId)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  reset() {
    const db = this.ensureOpen()
    db.exec('BEGIN')
    try {
      db.exec('DELETE FROM messages')
      db.exec('DELETE FROM sessions_meta')
      db.exec("INSERT INTO messages_fts(messages_fts) VALUES('rebuild')")
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  searchAll(options = {}) {
    const db = this.ensureOpen()
    const rawQuery = typeof options.query === 'string' ? options.query : ''
    const matcher = compileMatcher(rawQuery, { caseSensitive: false, regex: false })
    const trimmed = rawQuery.trim()
    const codePointLen = Array.from(trimmed).length
    const role = options.role === 'user' || options.role === 'assistant' ? options.role : 'all'
    const workspaceId = typeof options.workspaceId === 'string' ? options.workspaceId.trim() : ''
    const cwd = typeof options.cwd === 'string' ? options.cwd.trim() : ''
    const sinceTime = typeof options.sinceTime === 'number' && Number.isFinite(options.sinceTime) && options.sinceTime > 0
      ? options.sinceTime
      : 0
    const excluded = new Set(Array.isArray(options.excludeSessionIds) ? options.excludeSessionIds : [])
    const limit = Number.isSafeInteger(options.limit) && options.limit > 0
      ? Math.min(options.limit, 100)
      : 20
    const offset = Number.isSafeInteger(options.offset) && options.offset >= 0 ? options.offset : 0

    const where = []
    const params = []
    let joinFts = ''

    if (codePointLen >= 3) {
      joinFts = 'JOIN messages_fts ON messages_fts.rowid = m.id'
      where.push('messages_fts MATCH ?')
      params.push(quoteFtsPhrase(trimmed))
    } else {
      where.push('instr(lower(m.text), lower(?)) > 0')
      params.push(trimmed)
    }

    if (role !== 'all') {
      where.push('m.role = ?')
      params.push(role)
    }
    if (workspaceId === UNGROUPED_FILTER) {
      where.push("s.workspace_id = ''")
    } else if (workspaceId !== '') {
      where.push('s.workspace_id = ?')
      params.push(workspaceId)
    }
    if (cwd !== '') {
      where.push('s.cwd = ?')
      params.push(cwd)
    }
    if (sinceTime > 0) {
      where.push('m.time >= ?')
      params.push(sinceTime)
    }

    const sql = `
      SELECT
        m.session_id,
        m.seq,
        m.turn,
        m.role,
        m.time,
        m.text,
        s.title,
        s.cwd,
        s.workspace_id,
        s.workspace_title,
        s.updated_at
      FROM messages m
      ${joinFts}
      JOIN sessions_meta s ON s.session_id = m.session_id
      WHERE ${where.join(' AND ')}
      ORDER BY s.updated_at DESC, m.time DESC, m.seq DESC
      LIMIT ?
    `
    params.push(CANDIDATE_LIMIT)

    const rows = db.prepare(sql).all(...params)
    const groups = new Map()
    const orderedIds = []
    let totalHits = 0

    for (const row of rows) {
      if (excluded.has(row.session_id)) continue
      const matches = findMatchesInText(row.text, matcher)
      if (matches.length === 0) continue

      let group = groups.get(row.session_id)
      if (!group) {
        group = {
          sessionId: row.session_id,
          title: row.title || row.session_id,
          cwd: row.cwd || '',
          workspaceId: row.workspace_id || '',
          workspaceTitle: row.workspace_title || '',
          updatedAt: row.updated_at || 0,
          hitCount: 0,
          previews: [],
        }
        groups.set(row.session_id, group)
        orderedIds.push(row.session_id)
      }

      group.hitCount += matches.length
      totalHits += matches.length

      for (let occurrenceIndex = 0; occurrenceIndex < matches.length; occurrenceIndex += 1) {
        if (group.previews.length >= PREVIEW_PER_SESSION) break
        const m = matches[occurrenceIndex]
        group.previews.push({
          seq: row.seq,
          turn: row.turn,
          role: row.role,
          time: row.time,
          occurrenceIndex,
          matchText: m.matchText,
          before: m.before,
          match: m.match,
          after: m.after,
        })
      }
    }

    const totalMatchedSessions = orderedIds.length
    const pageIds = orderedIds.slice(offset, offset + limit)
    const sessions = pageIds.map((id) => groups.get(id))

    return {
      sessions,
      totalMatchedSessions,
      totalHits,
      hasMore: offset + limit < totalMatchedSessions,
      indexedSessions: this.countSessions(),
    }
  }

  searchSessionHits(options = {}) {
    const db = this.ensureOpen()
    const sessionId = typeof options.sessionId === 'string' ? options.sessionId.trim() : ''
    if (sessionId === '') {
      throw Object.assign(new Error('sessionId is required'), { code: 'bad-session', status: 400 })
    }
    const messages = db
      .prepare('SELECT seq, turn, role, time, text FROM messages WHERE session_id = ? ORDER BY seq ASC')
      .all(sessionId)
    const result = searchMessages(messages, options.query, {
      role: options.role,
      caseSensitive: options.caseSensitive === true,
      regex: options.regex === true,
      maxHits: Number.isSafeInteger(options.maxHits) && options.maxHits > 0 ? options.maxHits : 200,
    })
    return { sessionId, ...result }
  }
}
