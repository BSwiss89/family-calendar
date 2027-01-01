// Household task engine. Importing never opens or alters a DB.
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

export class FamilyChoreError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

// A complete schema is required once installed. Never silently re-create a
// partially restored task store or bind it to a different household.
const CHORE_TABLES = ['family_chore_scope','family_chore_series','family_chore_completion','family_chore_audit']
const COMPLETION_LEGACY_ACTOR = 'completed_by_person_id INTEGER NOT NULL CHECK(completed_by_person_id=assigned_person_id)'
const COMPLETION_CURRENT_ACTOR = 'completed_by_person_id INTEGER CHECK(completed_by_person_id IS NULL OR completed_by_person_id>0)'
function completionSchemaVersion(db) {
  const sql=db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='family_chore_completion'").get()?.sql
  if(sql?.includes(COMPLETION_LEGACY_ACTOR))return 1
  if(sql?.includes(COMPLETION_CURRENT_ACTOR))return 2
  throw new FamilyChoreError('Household completion storage requires reviewed migration.',503)
}
export function canManageFamilyChoreCompletion(actor) {
  return ['owner','adult'].includes(actor?.role) && canFamilyMemberAct(actor,'tasks.manage')
}
// Within the caller's existing transaction, preserve every completion and
// actor before relaxing the old self-only Person constraint. No change to
// audit history, series, identity, or other household databases.
function upgradeCompletionActorSchema(db) {
  if(completionSchemaVersion(db)===2)return
  const sql=db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='family_chore_completion'").get().sql
  const name='family_chore_completion_actor_upgrade'
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(name))throw new FamilyChoreError('Unexpected completion migration table.',503)
  const replacement=sql.replace(/CREATE TABLE(?: IF NOT EXISTS)? family_chore_completion\b/i,'CREATE TABLE '+name)
    .replace(COMPLETION_LEGACY_ACTOR,COMPLETION_CURRENT_ACTOR)
  if(replacement===sql||!replacement.includes('CREATE TABLE '+name))throw new FamilyChoreError('Completion schema migration refused.',503)
  const columns='household_id,series_id,occurrence_date,assigned_person_id,completed_by_user_id,completed_by_person_id,completed_at'
  db.exec(replacement)
  db.exec(`INSERT INTO ${name} (${columns}) SELECT ${columns} FROM family_chore_completion`)
  const before=db.prepare('SELECT COUNT(*) AS n FROM family_chore_completion').get().n
  const after=db.prepare('SELECT COUNT(*) AS n FROM '+name).get().n
  if(before!==after||db.prepare(`SELECT ${columns} FROM family_chore_completion EXCEPT SELECT ${columns} FROM ${name}`).get())
    throw new FamilyChoreError('Completion migration did not preserve existing rows.',503)
  db.exec('DROP TABLE family_chore_completion; ALTER TABLE '+name+' RENAME TO family_chore_completion; CREATE INDEX family_chore_completion_date ON family_chore_completion(household_id,occurrence_date);')
  if(db.prepare('PRAGMA foreign_key_check(family_chore_completion)').all().length)throw new FamilyChoreError('Completion migration integrity check failed.',503)
}
export function familyChoreStorageReady(db, householdId) {
  assertHome(householdId)
  const names = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'family_chore_%'").all().map(row => row.name))
  if (names.size === 0) return false
  if (CHORE_TABLES.some(table => !names.has(table))) throw new FamilyChoreError('Incomplete household task storage.',503)
  assertScope(db,householdId)
  completionSchemaVersion(db)
  if (!db.prepare('PRAGMA table_info(family_chore_series)').all().some(c=>c.name==='assigned_retired') ||
      db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='trigger' AND name IN ('family_chore_retire_deleted_person','family_chore_retire_changed_person_id')").get().n!==2) {
    throw new FamilyChoreError('Household task storage requires reviewed migration.',503)
  }
  return true
}

function dateKey(value) {
  if (typeof value !== 'string' || !DATE.test(value) ||
      value < '1900-01-01' || value > '9999-12-31') throw new FamilyChoreError('Valid calendar date required.')
  const d = new Date(value + 'T00:00:00Z')
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw new FamilyChoreError('Valid calendar date required.')
  return value
}
const dayNumber = value => Date.parse(dateKey(value) + 'T00:00:00Z') / DAY_MS
const keyFromDay = value => new Date(value * DAY_MS).toISOString().slice(0, 10)
const weekDay = value => new Date(value * DAY_MS).getUTCDay()
function assertHome(value) {
  if (typeof value !== 'string' || !HOUSEHOLD.test(value)) throw new FamilyChoreError('Trusted household required.',503)
  return value
}
function requirePermission(actor, action, assignedPersonId = null) {
  if (!canFamilyMemberAct(actor, action, { assignedPersonId })) throw new FamilyChoreError('This member cannot perform that task action.',403)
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
    throw new FamilyChoreError('Trusted household calendar database required.',503)
  }
  if (familyChoreStorageReady(db, householdId)) return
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
        assigned_retired INTEGER NOT NULL DEFAULT 0 CHECK(assigned_retired IN (0,1)),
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
        completed_by_person_id INTEGER CHECK(completed_by_person_id IS NULL OR completed_by_person_id>0),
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
        action TEXT NOT NULL CHECK(action IN ('complete','reopen','stop','skip','edit')),
        by_user_id INTEGER NOT NULL CHECK(by_user_id>0),
        by_person_id INTEGER,
        at INTEGER NOT NULL CHECK(at>0),
        FOREIGN KEY(household_id,series_id) REFERENCES family_chore_series(household_id,id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS family_chore_completion_date ON family_chore_completion(household_id,occurrence_date);
      CREATE INDEX IF NOT EXISTS family_chore_audit_occurrence ON family_chore_audit(household_id,series_id,occurrence_date,action);
      -- Existing People IDs are INTEGER PRIMARY KEY (not AUTOINCREMENT). A
      -- deleted profile's ID may be reused; retire its tasks in the SAME DB
      -- transaction so a new person cannot inherit that profile's chores.
      CREATE TRIGGER IF NOT EXISTS family_chore_retire_deleted_person
        AFTER DELETE ON people BEGIN
          UPDATE family_chore_series SET assigned_retired=1 WHERE assigned_person_id=OLD.id;
        END;
      CREATE TRIGGER IF NOT EXISTS family_chore_retire_changed_person_id
        AFTER UPDATE OF id ON people WHEN OLD.id<>NEW.id BEGIN
          UPDATE family_chore_series SET assigned_retired=1 WHERE assigned_person_id=OLD.id;
        END;
    `)
    db.prepare('INSERT OR IGNORE INTO family_chore_scope(singleton,household_id) VALUES (1,?)').run(householdId)
    assertScope(db, householdId)
  })
}

function assertScope(db, householdId) {
  if (db.prepare('SELECT household_id FROM family_chore_scope WHERE singleton=1').get()?.household_id !== householdId) {
    throw new FamilyChoreError('Household chore storage binding mismatch.',503)
  }
}
function context(input) {
  const { identityDatabase, householdDatabase: db, householdId, serverVerifiedUserId, adultCoAdmin } = input ?? {}
  assertHome(householdId)
  if (!identityDatabase?.prepare || !db?.prepare || identityDatabase === db ||
      !isId(serverVerifiedUserId) || typeof adultCoAdmin !== 'boolean') {
    throw new FamilyChoreError('Trusted household task identity and separate calendar database required.',503)
  }
  if (!familyChoreStorageReady(db,householdId)) throw new FamilyChoreError('Household task storage not initialized.',503)
  const actor = getVerifiedFamilyMemberAuthorization(identityDatabase, {
    householdId, serverVerifiedUserId, householdDatabase: db, adultCoAdmin,
  })
  if (!actor) throw new FamilyChoreError('Active household member required.',403)
  return { db, householdId, serverVerifiedUserId, actor }
}

function exactObject(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) throw new FamilyChoreError('Unexpected task fields.')
}
export function validateFamilyChoreDraft(input) {
  exactObject(input, ['title','notes','assignedPersonIds','kind','startDate','endDate','repeat','weekdays','dueTime','routineSlot'])
  const { title, notes = '', assignedPersonIds, kind = 'chore',
    startDate, endDate = null, repeat = 'once', weekdays = [], dueTime = null, routineSlot = null } = input
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 200 ||
      typeof notes !== 'string' || notes.length > 1000) throw new FamilyChoreError('Valid task title and notes required.')
  if (!Array.isArray(assignedPersonIds) || !assignedPersonIds.length ||
      assignedPersonIds.length > MAX_ASSIGNEES || !assignedPersonIds.every(isId) ||
      new Set(assignedPersonIds).size !== assignedPersonIds.length) throw new FamilyChoreError('Choose unique household People.')
  dateKey(startDate)
  if (endDate !== null && dateKey(endDate) < startDate) throw new FamilyChoreError('Task end precedes its start.')
  if (!['chore','routine'].includes(kind) || !['once','daily','weekly','monthly'].includes(repeat)) throw new FamilyChoreError('Invalid task schedule.')
  if (kind === 'routine' && (!['daily','weekly'].includes(repeat) ||
      !['morning','afternoon','evening'].includes(routineSlot) || dueTime !== null)) throw new FamilyChoreError('Routine requires a repeating time-of-day slot.')
  if (kind === 'chore' && routineSlot !== null) throw new FamilyChoreError('Only a routine has a time-of-day slot.')
  if (dueTime !== null && (typeof dueTime !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(dueTime))) throw new FamilyChoreError('Invalid task time.')
  if (!Array.isArray(weekdays) || weekdays.length > 7 ||
      !weekdays.every(n => Number.isInteger(n) && n >= 0 && n <= 6) ||
      new Set(weekdays).size !== weekdays.length || (repeat !== 'weekly' && weekdays.length)) throw new FamilyChoreError('Invalid weekly days.')
  // Sunday=0, Saturday=6. Weekly without explicit days repeats on start day.
  const mask = repeat === 'weekly'
    ? (weekdays.length ? weekdays : [weekDay(dayNumber(startDate))]).reduce((a, n) => a | (1 << n), 0) : 0
  return { title: title.trim(), notes: notes.trim(), assignedPersonIds, kind, startDate, endDate, repeat, mask, dueTime, routineSlot }
}

const SERIES_SELECT = `SELECT id AS seriesId, assigned_person_id AS assignedPersonId,
 assigned_name AS assignedName, assigned_retired AS assignedRetired, title, notes, kind, start_date AS startDate, end_date AS endDate,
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
  const item = validateFamilyChoreDraft(draft)
  return transaction(db, () => insertValidatedFamilyChores({db,householdId,serverVerifiedUserId},item))
}

// Caller owns the transaction; reuse the same assignment validation/capacity
// checks for new tasks and atomic future replacements.
function insertValidatedFamilyChores({db,householdId,serverVerifiedUserId},item) {
  // A bounded first version prevents unbounded expanded day/week responses.
  const count = db.prepare('SELECT count(*) AS n FROM family_chore_series WHERE household_id=? AND assigned_retired=0 AND stopped_from IS NULL AND (end_date IS NULL OR end_date >= ?) AND (repeat_rule<>\'once\' OR start_date>=?)').get(householdId,item.startDate,item.startDate).n
  if (count + item.assignedPersonIds.length > MAX_SERIES) throw new FamilyChoreError('Too many active tasks.')
  const people = item.assignedPersonIds.map(id => {
    const row = person(db, id)
    if (!row) throw new FamilyChoreError('Assigned Person no longer exists in this household.')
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
}

export function listVerifiedFamilyChores(input, range) {
  const { db, householdId, actor, serverVerifiedUserId } = context(input)
  requirePermission(actor, 'tasks.view')
  exactObject(range, ['startDate','endDate'])
  const { startDate, endDate } = range
  const first = dayNumber(startDate), last = dayNumber(endDate)
  if (last < first || last - first >= MAX_WINDOW) throw new FamilyChoreError('Choose a day or a seven-day task window.')
  const manager = canFamilyMemberAct(actor, 'tasks.manage')
  const managesCompletion=canManageFamilyChoreCompletion(actor)
  // tasks.view is family-wide within the verified household. Completion and
  // management remain independently scoped to the server-verified actor;
  // never expose an author account ID or retired profiles to non-managers.
  const dateFilter = ` WHERE household_id=? AND start_date<=? AND (end_date IS NULL OR end_date>=?)
    AND (stopped_from IS NULL OR stopped_from>?) AND (repeat_rule<>'once' OR start_date>=?)`
  const series = db.prepare(SERIES_SELECT + dateFilter + (manager?'':' AND assigned_retired=0') + ' ORDER BY id LIMIT 501').all(householdId,endDate,startDate,startDate,startDate)
  if (series.length > MAX_SERIES) throw new FamilyChoreError('Too many tasks in this window.')
  const completions = db.prepare(`SELECT series_id AS seriesId, occurrence_date AS date, completed_at AS completedAt, completed_by_user_id AS userId
    FROM family_chore_completion WHERE household_id=? AND occurrence_date BETWEEN ? AND ?`).all(householdId,startDate,endDate)
  const byOccurrence = new Map(completions.map(c => [c.seriesId + ':' + c.date,c]))
  const skipped = new Set(db.prepare("SELECT series_id AS seriesId, occurrence_date AS date FROM family_chore_audit WHERE household_id=? AND action='skip' AND occurrence_date BETWEEN ? AND ?").all(householdId,startDate,endDate).map(r=>r.seriesId+':'+r.date))
  const rows = []
  for (let day = first; day <= last; day++) {
    const date = keyFromDay(day)
    for (const s of series) {
      if (!occurrenceExists(s,date)) continue
      const occurrenceKey = s.seriesId + ':' + date
      const completion=byOccurrence.get(occurrenceKey)
      const completedAt=completion?.completedAt??null
      if (skipped.has(occurrenceKey) || (s.assignedRetired && completedAt === null)) continue
      const own=canFamilyMemberAct(actor,'tasks.completeAssigned',{assignedPersonId:s.assignedPersonId})
      rows.push({ ...s, date, completedAt,
        canComplete: !s.assignedRetired && (managesCompletion || own),
        canReopen: !s.assignedRetired && (managesCompletion || (own && completion?.userId===serverVerifiedUserId)) })
    }
  }
  return rows
}

function findOccurrence(db, householdId, seriesId, date) {
  if (!isId(seriesId)) throw new FamilyChoreError('Valid assigned task required.')
  dateKey(date)
  const row = db.prepare(SERIES_SELECT + ' WHERE household_id=? AND id=?').get(householdId,seriesId)
  if (!row || row.assignedRetired || !occurrenceExists(row,date) ||
      db.prepare("SELECT 1 FROM family_chore_audit WHERE household_id=? AND series_id=? AND occurrence_date=? AND action='skip' LIMIT 1").get(householdId,seriesId,date)) throw new FamilyChoreError('Assigned task unavailable.',404)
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
  const manager=canManageFamilyChoreCompletion(c.actor)
  exactObject(occurrence,['seriesId','date'])
  const { seriesId,date } = occurrence
  // The future HTTP caller derives this civil day from trusted household
  // timezone configuration. A supplied occurrence date is not today's clock.
  if (dateKey(date) > dateKey(input.serverLocalDate)) throw new FamilyChoreError('Future tasks cannot be completed early.')
  return transaction(c.db, () => {
    const s = findOccurrence(c.db,c.householdId,seriesId,date)
    if (!person(c.db,s.assignedPersonId)) throw new FamilyChoreError('Assigned task unavailable.',404)
    if(!manager)requirePermission(c.actor,'tasks.completeAssigned',s.assignedPersonId)
    const existing = c.db.prepare(`SELECT completed_by_user_id AS userId FROM family_chore_completion
      WHERE household_id=? AND series_id=? AND occurrence_date=?`).get(c.householdId,seriesId,date)
    if (existing) {
      if (!manager && existing.userId !== c.serverVerifiedUserId) throw new FamilyChoreError('Assigned task was completed by another account.',409)
      return {seriesId,date,completed:true,alreadyCompleted:true}
    }
    if(manager&&c.actor.personId!==s.assignedPersonId)upgradeCompletionActorSchema(c.db)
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
  const manager=canManageFamilyChoreCompletion(c.actor)
  exactObject(occurrence,['seriesId','date'])
  const { seriesId,date } = occurrence
  return transaction(c.db, () => {
    const task=findOccurrence(c.db,c.householdId,seriesId,date)
    if(!manager){
      if(!person(c.db,task.assignedPersonId))throw new FamilyChoreError('Assigned task unavailable.',404)
      requirePermission(c.actor,'tasks.completeAssigned',task.assignedPersonId)
      const completion=c.db.prepare(`SELECT completed_by_user_id AS userId FROM family_chore_completion
        WHERE household_id=? AND series_id=? AND occurrence_date=?`).get(c.householdId,seriesId,date)
      if(completion&&completion.userId!==c.serverVerifiedUserId)throw new FamilyChoreError('Assigned task unavailable.',404)
    }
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
  if (!isId(seriesId) || dateKey(fromDate) <= dateKey(input.serverLocalDate)) throw new FamilyChoreError('Stop date must be after today.')
  return transaction(c.db, () => {
    const s = c.db.prepare(SERIES_SELECT + ' WHERE household_id=? AND id=?').get(c.householdId,seriesId)
    if (!s || s.assignedRetired) throw new FamilyChoreError('Assigned task unavailable.',404)
    if (s.stoppedFrom !== null && s.stoppedFrom <= fromDate) return {seriesId,stopped:false}
    // Never hide an existing completion, even if a clock moved backwards.
    if (c.db.prepare('SELECT 1 FROM family_chore_completion WHERE household_id=? AND series_id=? AND occurrence_date>=? LIMIT 1').get(c.householdId,seriesId,fromDate)) throw new FamilyChoreError('Stop date conflicts with task history.',409)
    c.db.prepare('UPDATE family_chore_series SET stopped_from=? WHERE household_id=? AND id=?').run(fromDate,c.householdId,seriesId)
    audit(c.db,c,seriesId,fromDate,'stop',Date.now())
    return {seriesId,stopped:true}
  })
}

// Remove one incomplete occurrence without deleting the series or history.
// Explicitly reopen a completed task before removing it.
export function skipVerifiedFamilyChore(input, occurrence) {
  const c = context(input)
  requirePermission(c.actor,'tasks.view')
  requirePermission(c.actor,'tasks.manage')
  exactObject(occurrence,['seriesId','date'])
  const {seriesId,date} = occurrence
  return transaction(c.db, () => {
    findOccurrence(c.db,c.householdId,seriesId,date)
    if (c.db.prepare('SELECT 1 FROM family_chore_completion WHERE household_id=? AND series_id=? AND occurrence_date=?').get(c.householdId,seriesId,date)) {
      throw new FamilyChoreError('Reopen this completed task before removing it.',409)
    }
    audit(c.db,c,seriesId,date,'skip',Date.now())
    return {seriesId,date,removed:true}
  })
}

// Change the assignment's display details without moving or reassigning any
// occurrences (especially those already completed). Schedule changes use a
// new series; completed occurrences and prior audit records remain intact.
export function editVerifiedFamilyChoreDetails(input, request) {
  const c = context(input)
  requirePermission(c.actor,'tasks.view')
  requirePermission(c.actor,'tasks.manage')
  exactObject(request,['seriesId','title','notes'])
  const {seriesId,title,notes} = request
  if (!isId(seriesId) || typeof title !== 'string' || !title.trim() || title.trim().length>200 ||
      typeof notes !== 'string' || notes.length>1000) throw new FamilyChoreError('Valid task title and notes required.')
  return transaction(c.db, () => {
    const row=c.db.prepare(SERIES_SELECT+' WHERE household_id=? AND id=?').get(c.householdId,seriesId)
    if (!row || row.assignedRetired || (row.stoppedFrom!==null && row.stoppedFrom<=dateKey(input.serverLocalDate))) {
      throw new FamilyChoreError('Assigned task unavailable.',404)
    }
    c.db.prepare('UPDATE family_chore_series SET title=?,notes=? WHERE household_id=? AND id=?').run(title.trim(),notes.trim(),c.householdId,seriesId)
    audit(c.db,c,seriesId,dateKey(input.serverLocalDate),'edit',Date.now())
    return {seriesId,updated:true}
  })
}

// Replace only the selected assignment's future schedule. Keep its original
// series ID, past dates, completion rows and audit trail. Reassignment creates
// independent new series; never change an existing completion's Person key.
export function replaceVerifiedFamilyChoreFuture(input, request) {
  const c=context(input)
  requirePermission(c.actor,'tasks.view')
  requirePermission(c.actor,'tasks.manage')
  exactObject(request,['seriesId','fromDate','draft'])
  const {seriesId,fromDate,draft}=request
  if(!isId(seriesId)||dateKey(fromDate)<=dateKey(input.serverLocalDate)) throw new FamilyChoreError('Changes must begin after today.')
  const item=validateFamilyChoreDraft(draft)
  if(item.startDate<fromDate) throw new FamilyChoreError('New schedule cannot start before the change date.')
  return transaction(c.db,()=>{
    const row=c.db.prepare(SERIES_SELECT+' WHERE household_id=? AND id=?').get(c.householdId,seriesId)
    if(!row||row.assignedRetired||row.repeat==='once'||row.stoppedFrom!==null||
      (row.endDate!==null&&row.endDate<fromDate)||!person(c.db,row.assignedPersonId))
      throw new FamilyChoreError('Future repeats unavailable. Refresh before editing.',409)
    if(c.db.prepare('SELECT 1 FROM family_chore_completion WHERE household_id=? AND series_id=? AND occurrence_date>=? LIMIT 1').get(c.householdId,seriesId,fromDate))
      throw new FamilyChoreError('Change date conflicts with task history.',409)
    // Stop the old series and create replacements in ONE transaction. If a
    // Person disappeared or capacity is exceeded, rollback the stop as well.
    c.db.prepare('UPDATE family_chore_series SET stopped_from=? WHERE household_id=? AND id=?').run(fromDate,c.householdId,seriesId)
    const created=insertValidatedFamilyChores(c,item)
    const now=Date.now()
    audit(c.db,c,seriesId,fromDate,'stop',now)
    for(const next of created)audit(c.db,c,next.seriesId,item.startDate,'edit',now)
    return {seriesId,fromDate,created}
  })
}
