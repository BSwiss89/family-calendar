// Source-only household task engine. Importing never opens or alters a DB.
// Runtime integration must explicitly install this schema in the verified
// household calendar DB and obtain identity, household and local date from
// the server, NOT the request. No HTTP route is enabled by this module.
import { getVerifiedFamilyMemberAuthorization, canFamilyMemberAct } from './family-member-access.mjs'

const HOUSEHOLD = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/
const DATE = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 86400000
const isId = value => Number.isSafeInteger(value) && value > 0
const MAX_ASSIGNEES = 32
const MAX_SERIES = 500
const MAX_WINDOW = 7

function dateKey(value) {
  if (typeof value !== 'string' || !DATE.test(value) ||
      value < '1900-01-01' || value > '9999-12-31') throw Error('Valid calendar date required.')
  const d = new Date(value + 'T00:00:00Z')
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw Error('Valid calendar date required.')
  return value
}
const dayNumber = value => Date.parse(dateKey(value) + 'T00:00:00Z') / DAY_MS
const keyFromDay = value => new Date(value * DAY_MS).toISOString().slice(0, 10)
const weekDay = value => new Date(value * DAY_MS).getUTCDay()
function assertHome(value) {
  if (typeof value !== 'string' || !HOUSEHOLD.test(value)) throw Error('Trusted household required.')
  return value
}
function requirePermission(actor, action, assignedPersonId = null) {
  if (!canFamilyMemberAct(actor, action, { assignedPersonId })) throw Error('This member cannot perform that task action.')
}
function transaction(db, operation) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = operation()
    db.exec('COMMIT')
    return result
  } catch (error) {
    try { db.exec('ROLLBACK') } catch {}
    throw error
  }
}

// Explicit additive install; no existing calendar or identity rows are changed.
// Scope binding prevents accidental use of another family's initialized DB.
// The scope must be installed with the verified storage ID, never a client ID.
export function createFamilyChoreTables(db, householdId) {
  assertHome(householdId)
  if (!db?.exec || !db?.prepare || !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='people'").get()) {
    throw Error('Trusted household calendar database required.')
  }
  transaction(db, () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS family_chore_scope (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1),
        household_id TEXT NOT NULL UNIQUE
      ) STRICT;
      CREATE TABLE IF NOT EXISTS family_chore_series (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        household_id TEXT NOT NULL REFERENCES family_chore_scope(household_id),
        assigned_person_id INTEGER NOT NULL CHECK(assigned_person_id>0),
        assigned_name TEXT NOT NULL,
        title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 200),
        notes TEXT NOT NULL CHECK(length(notes)<=1000),
        kind TEXT NOT NULL CHECK(kind IN ('chore','routine')),
        start_date TEXT NOT NULL,
        end_date TEXT,
        repeat_rule TEXT NOT NULL CHECK(repeat_rule IN ('once','daily','weekly','monthly')),
        weekdays_mask INTEGER NOT NULL CHECK(weekdays_mask BETWEEN 0 AND 127),
        due_time TEXT,
        routine_slot TEXT CHECK(routine_slot IN ('morning','afternoon','evening')),
        stopped_from TEXT,
        created_by_user_id INTEGER NOT NULL CHECK(created_by_user_id>0),
        created_at INTEGER NOT NULL CHECK(created_at>0),
        UNIQUE(household_id,id),
        UNIQUE(household_id,id,assigned_person_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS family_chore_series_person_day
        ON family_chore_series(household_id, assigned_person_id, start_date);
      CREATE TABLE IF NOT EXISTS family_chore_completion (
        household_id TEXT NOT NULL,
        series_id INTEGER NOT NULL,
        occurrence_date TEXT NOT NULL,
        assigned_person_id INTEGER NOT NULL,
        completed_by_user_id INTEGER NOT NULL CHECK(completed_by_user_id>0),
        completed_by_person_id INTEGER NOT NULL CHECK(completed_by_person_id=assigned_person_id),
        completed_at INTEGER NOT NULL CHECK(completed_at>0),
        PRIMARY KEY(household_id,series_id,occurrence_date),
        FOREIGN KEY(household_id,series_id,assigned_person_id)
          REFERENCES family_chore_series(household_id,id,assigned_person_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS family_chore_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        household_id TEXT NOT NULL,
        series_id INTEGER NOT NULL,
        occurrence_date TEXT NOT NULL,
        action TEXT NOT NULL CHECK(action IN ('complete','reopen','stop')),
        by_user_id INTEGER NOT NULL CHECK(by_user_id>0),
        by_person_id INTEGER,
        at INTEGER NOT NULL CHECK(at>0),
        FOREIGN KEY(household_id,series_id) REFERENCES family_chore_series(household_id,id)
      ) STRICT;
    `)
    db.prepare('INSERT OR IGNORE INTO family_chore_scope(singleton,household_id) VALUES (1,?)').run(householdId)
    assertScope(db, householdId)
  })
}

function assertScope(db, householdId) {
  if (db.prepare('SELECT household_id FROM family_chore_scope WHERE singleton=1').get()?.household_id !== householdId) {
    throw Error('Household chore storage binding mismatch.')
  }
}
function context(input) {
  const { identityDatabase, householdDatabase: db, householdId, serverVerifiedUserId, adultCoAdmin } = input ?? {}
  assertHome(householdId)
  if (!identityDatabase?.prepare || !db?.prepare || identityDatabase === db ||
      !isId(serverVerifiedUserId) || typeof adultCoAdmin !== 'boolean') {
    throw Error('Trusted household task identity and separate calendar database required.')
  }
  assertScope(db, householdId)
  const actor = getVerifiedFamilyMemberAuthorization(identityDatabase, {
    householdId, serverVerifiedUserId, householdDatabase: db, adultCoAdmin,
  })
  if (!actor) throw Error('Active household member required.')
  return { db, householdId, serverVerifiedUserId, actor }
}

function exactObject(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) throw Error('Unexpected task fields.')
}
function seriesInput(input) {
  exactObject(input, ['title','notes','assignedPersonIds','kind','startDate','endDate','repeat','weekdays','dueTime','routineSlot'])
  const { title, notes = '', assignedPersonIds, kind = 'chore',
    startDate, endDate = null, repeat = 'once', weekdays = [], dueTime = null, routineSlot = null } = input
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 200 ||
      typeof notes !== 'string' || notes.length > 1000) throw Error('Valid task title and notes required.')
  if (!Array.isArray(assignedPersonIds) || !assignedPersonIds.length ||
      assignedPersonIds.length > MAX_ASSIGNEES || !assignedPersonIds.every(isId) ||
      new Set(assignedPersonIds).size !== assignedPersonIds.length) throw Error('Choose unique household People.')
  dateKey(startDate)
  if (endDate !== null && dateKey(endDate) < startDate) throw Error('Task end precedes its start.')
  if (!['chore','routine'].includes(kind) || !['once','daily','weekly','monthly'].includes(repeat)) throw Error('Invalid task schedule.')
  if (kind === 'routine' && (!['daily','weekly'].includes(repeat) ||
      !['morning','afternoon','evening'].includes(routineSlot) || dueTime !== null)) throw Error('Routine requires a repeating time-of-day slot.')
  if (kind === 'chore' && routineSlot !== null) throw Error('Only a routine has a time-of-day slot.')
  if (dueTime !== null && (typeof dueTime !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(dueTime))) throw Error('Invalid task time.')
  if (!Array.isArray(weekdays) || weekdays.length > 7 ||
      !weekdays.every(n => Number.isInteger(n) && n >= 0 && n <= 6) ||
      new Set(weekdays).size !== weekdays.length || (repeat !== 'weekly' && weekdays.length)) throw Error('Invalid weekly days.')
  // Sunday=0, Saturday=6. Weekly without explicit days repeats on start day.
  const mask = repeat === 'weekly'
    ? (weekdays.length ? weekdays : [weekDay(dayNumber(startDate))]).reduce((a, n) => a | (1 << n), 0) : 0
  return { title: title.trim(), notes: notes.trim(), assignedPersonIds, kind, startDate, endDate, repeat, mask, dueTime, routineSlot }
}

const SERIES_SELECT = `SELECT id AS seriesId, assigned_person_id AS assignedPersonId,
 assigned_name AS assignedName, title, notes, kind, start_date AS startDate, end_date AS endDate,
 repeat_rule AS repeat, weekdays_mask AS weekdaysMask, due_time AS dueTime,
 routine_slot AS routineSlot, stopped_from AS stoppedFrom FROM family_chore_series`

function occurrenceExists(series, date) {
  if (date < series.startDate || (series.endDate !== null && date > series.endDate) ||
      (series.stoppedFrom !== null && date >= series.stoppedFrom)) return false
  if (series.repeat === 'once') return date === series.startDate
  if (series.repeat === 'daily') return true
  if (series.repeat === 'weekly') return Boolean(series.weekdaysMask & (1 << weekDay(dayNumber(date))))
  // Skip dates that do not exist (e.g. a 31st is absent in April).
  return series.repeat === 'monthly' && date.slice(8) === series.startDate.slice(8)
}
function person(db, id) {
  return db.prepare('SELECT id,name FROM people WHERE id=?').get(id)
}

// Multiple assignees get independent series in one transaction. No checkbox
// or completion row can change another assignee's progress.
export function createVerifiedFamilyChores(input, draft) {
  const { db, householdId, serverVerifiedUserId, actor } = context(input)
  requirePermission(actor, 'tasks.view')
  requirePermission(actor, 'tasks.manage')
  const item = seriesInput(draft)
  return transaction(db, () => {
    // A bounded first version prevents unbounded expanded day/week responses.
    const count = db.prepare('SELECT count(*) AS n FROM family_chore_series WHERE household_id=? AND stopped_from IS NULL AND (end_date IS NULL OR end_date >= ?) AND (repeat_rule<>\'once\' OR start_date>=?)').get(householdId,item.startDate,item.startDate).n
    if (count + item.assignedPersonIds.length > MAX_SERIES) throw Error('Too many active tasks.')
    const people = item.assignedPersonIds.map(id => {
      const row = person(db, id)
      if (!row) throw Error('Assigned Person no longer exists in this household.')
      return row
    })
    const insert = db.prepare(`INSERT INTO family_chore_series
      (household_id,assigned_person_id,assigned_name,title,notes,kind,start_date,end_date,repeat_rule,
       weekdays_mask,due_time,routine_slot,created_by_user_id,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    const now = Date.now()
    return people.map(p => ({ seriesId: Number(insert.run(householdId,p.id,p.name,item.title,
      item.notes,item.kind,item.startDate,item.endDate,item.repeat,item.mask,item.dueTime,
      item.routineSlot,serverVerifiedUserId,now).lastInsertRowid), assignedPersonId:p.id }))
  })
}

export function listVerifiedFamilyChores(input, range) {
  const { db, householdId, actor } = context(input)
  requirePermission(actor, 'tasks.view')
  exactObject(range, ['startDate','endDate'])
  const { startDate, endDate } = range
  const first = dayNumber(startDate), last = dayNumber(endDate)
  if (last < first || last - first >= MAX_WINDOW) throw Error('Choose a day or a seven-day task window.')
  const manager = canFamilyMemberAct(actor, 'tasks.manage')
  if (!manager && !isId(actor.personId)) return []
  const dateFilter = ` WHERE household_id=? AND start_date<=? AND (end_date IS NULL OR end_date>=?)
    AND (stopped_from IS NULL OR stopped_from>?) AND (repeat_rule<>'once' OR start_date>=?)`
  const filter = manager ? '' : ' AND assigned_person_id=?'
  const args = [householdId,endDate,startDate,startDate,startDate,...(manager?[]:[actor.personId])]
  const series = db.prepare(SERIES_SELECT + dateFilter + filter + ' ORDER BY id LIMIT 501').all(...args)
  if (series.length > MAX_SERIES) throw Error('Too many tasks in this window.')
  const completions = db.prepare(`SELECT series_id AS seriesId, occurrence_date AS date, completed_at AS completedAt
    FROM family_chore_completion WHERE household_id=? AND occurrence_date BETWEEN ? AND ?` + filter)
    .all(householdId,startDate,endDate,...(manager?[]:[actor.personId]))
  const byOccurrence = new Map(completions.map(c => [c.seriesId + ':' + c.date,c.completedAt]))
  const rows = []
  for (let day = first; day <= last; day++) {
    const date = keyFromDay(day)
    for (const s of series) {
      if (!occurrenceExists(s,date)) continue
      rows.push({ ...s, date, completedAt: byOccurrence.get(s.seriesId + ':' + date) ?? null,
        canComplete: canFamilyMemberAct(actor,'tasks.completeAssigned',{assignedPersonId:s.assignedPersonId}) })
    }
  }
  return rows
}

function findOccurrence(db, householdId, seriesId, date) {
  if (!isId(seriesId)) throw Error('Valid assigned task required.')
  dateKey(date)
  const row = db.prepare(SERIES_SELECT + ' WHERE household_id=? AND id=?').get(householdId,seriesId)
  if (!row || !occurrenceExists(row,date)) throw Error('Assigned task unavailable.')
  return row
}
function audit(db, c, seriesId, date, action, now) {
  db.prepare(`INSERT INTO family_chore_audit
    (household_id,series_id,occurrence_date,action,by_user_id,by_person_id,at) VALUES(?,?,?,?,?,?,?)`)
    .run(c.householdId,seriesId,date,action,c.serverVerifiedUserId,c.actor.personId,now)
}

export function completeVerifiedFamilyChore(input, occurrence) {
  const c = context(input)
  requirePermission(c.actor, 'tasks.view')
  exactObject(occurrence,['seriesId','date'])
  const { seriesId,date } = occurrence
  // The future HTTP caller derives this civil day from trusted household
  // timezone configuration. A supplied occurrence date is not today's clock.
  if (dateKey(date) > dateKey(input.serverLocalDate)) throw Error('Future tasks cannot be completed early.')
  return transaction(c.db, () => {
    const s = findOccurrence(c.db,c.householdId,seriesId,date)
    if (!person(c.db,s.assignedPersonId)) throw Error('Assigned task unavailable.')
    requirePermission(c.actor,'tasks.completeAssigned',s.assignedPersonId)
    const existing = c.db.prepare(`SELECT completed_by_user_id AS userId FROM family_chore_completion
      WHERE household_id=? AND series_id=? AND occurrence_date=?`).get(c.householdId,seriesId,date)
    if (existing) {
      if (existing.userId !== c.serverVerifiedUserId) throw Error('Assigned task was completed by another account.')
      return {seriesId,date,completed:true,alreadyCompleted:true}
    }
    const now = Date.now()
    c.db.prepare(`INSERT INTO family_chore_completion
      (household_id,series_id,occurrence_date,assigned_person_id,completed_by_user_id,completed_by_person_id,completed_at)
      VALUES(?,?,?,?,?,?,?)`).run(c.householdId,seriesId,date,s.assignedPersonId,c.serverVerifiedUserId,c.actor.personId,now)
    audit(c.db,c,seriesId,date,'complete',now)
    return {seriesId,date,completed:true,alreadyCompleted:false}
  })
}

export function reopenVerifiedFamilyChore(input, occurrence) {
  const c = context(input)
  requirePermission(c.actor,'tasks.view')
  requirePermission(c.actor,'tasks.manage')
  exactObject(occurrence,['seriesId','date'])
  const { seriesId,date } = occurrence
  return transaction(c.db, () => {
    findOccurrence(c.db,c.householdId,seriesId,date)
    const changed = c.db.prepare(`DELETE FROM family_chore_completion
      WHERE household_id=? AND series_id=? AND occurrence_date=?`).run(c.householdId,seriesId,date)
    if (changed.changes) audit(c.db,c,seriesId,date,'reopen',Date.now())
    return {seriesId,date,reopened:changed.changes === 1}
  })
}

// End a series beginning on a selected future day. Today's task and all
// history remain intact; no physical DELETE of tasks or their audit records.
export function stopVerifiedFamilyChore(input, request) {
  const c = context(input)
  requirePermission(c.actor,'tasks.view')
  requirePermission(c.actor,'tasks.manage')
  exactObject(request,['seriesId','fromDate'])
  const {seriesId,fromDate} = request
  if (!isId(seriesId) || dateKey(fromDate) <= dateKey(input.serverLocalDate)) throw Error('Stop date must be after today.')
  return transaction(c.db, () => {
    const s = c.db.prepare(SERIES_SELECT + ' WHERE household_id=? AND id=?').get(c.householdId,seriesId)
    if (!s) throw Error('Assigned task unavailable.')
    if (s.stoppedFrom !== null && s.stoppedFrom <= fromDate) return {seriesId,stopped:false}
    // Never hide an existing completion, even if a clock moved backwards.
    if (c.db.prepare('SELECT 1 FROM family_chore_completion WHERE household_id=? AND series_id=? AND occurrence_date>=? LIMIT 1').get(c.householdId,seriesId,fromDate)) throw Error('Stop date conflicts with task history.')
    c.db.prepare('UPDATE family_chore_series SET stopped_from=? WHERE household_id=? AND id=?').run(fromDate,c.householdId,seriesId)
    audit(c.db,c,seriesId,fromDate,'stop',Date.now())
    return {seriesId,stopped:true}
  })
}
