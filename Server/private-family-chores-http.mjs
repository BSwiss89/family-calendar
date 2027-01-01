// Personal-account task HTTP surface for the explicitly reviewed TEST gateway.
// Mounted AFTER central authentication, phase gate and shared-Home denial,
// BEFORE generic member/proxy routing. Never forwarded to a family backend.
import { DatabaseSync } from 'node:sqlite'
import { getVerifiedFamilyMemberAuthorization, canFamilyMemberAct } from './family-member-access.mjs'
import {
  FamilyChoreError, familyChoreStorageReady, validateFamilyChoreDraft,
  createFamilyChoreTables, createVerifiedFamilyChores, listVerifiedFamilyChores,
  completeVerifiedFamilyChore, reopenVerifiedFamilyChore, stopVerifiedFamilyChore, canManageFamilyChoreCompletion,
  editVerifiedFamilyChoreDetails, skipVerifiedFamilyChore, replaceVerifiedFamilyChoreFuture,
} from './private-family-chores.mjs'

const ROOT = '/api/family-chores'
const METHODS = new Map([
  [ROOT,createVerifiedFamilyChores],
  [ROOT+'/complete',completeVerifiedFamilyChore],
  [ROOT+'/reopen',reopenVerifiedFamilyChore],
  [ROOT+'/stop',stopVerifiedFamilyChore],
  [ROOT+'/edit',editVerifiedFamilyChoreDetails],
  [ROOT+'/edit-future',replaceVerifiedFamilyChoreFuture],
  [ROOT+'/remove',skipVerifiedFamilyChore],
])
// A civil day in the calendar server's configured local timezone (not a
// browser timestamp, UTC date or arbitrary request parameter).
export function serverChoreDate(now = new Date()) {
  return now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0')+'-'+String(now.getDate()).padStart(2,'0')
}
function rangeFor(originalUrl,today) {
  if (originalUrl===ROOT) return {startDate:today,endDate:today}
  const match=/^\/api\/family-chores\?startDate=(\d{4}-\d{2}-\d{2})&endDate=(\d{4}-\d{2}-\d{2})$/.exec(originalUrl)
  if (!match) throw new FamilyChoreError('Choose a start and end date.')
  return {startDate:match[1],endDate:match[2]}
}
function verifiedSession(identityDatabase, request) {
  const session=request.familyAccount
  if (!Number.isSafeInteger(session?.id) || !Number.isSafeInteger(session?.user_id)) return false
  return Boolean(identityDatabase.prepare(`SELECT 1 FROM family_sessions s JOIN family_users u ON u.id=s.user_id
    WHERE s.id=? AND s.user_id=? AND s.revoked_at IS NULL AND s.expires_at>?
    AND u.disabled=0 AND u.account_kind='person'
    AND NOT EXISTS (SELECT 1 FROM private_home_kiosk_sessions k WHERE k.session_id=s.id)`)
    .get(session.id, session.user_id, Date.now()))
}

export function installPrivateFamilyChoreHttp(app, {
  enabled, identityDatabase, trustedHousehold, resolveStorage, admitted, verifyBinding, parseJson, operatorUserIds,
}) {
  // Block the namespace even when disabled or for non-reviewed contexts.
  if (enabled !== true) {
    app.use(ROOT,(_request,response)=>response.set('Cache-Control','no-store').status(404).json({error:'Not available.'}))
    return
  }
  if (!identityDatabase?.prepare || typeof trustedHousehold!=='function' || typeof resolveStorage!=='function' ||
      typeof admitted!=='function' || typeof verifyBinding!=='function' || typeof parseJson!=='function' ||
      !Array.isArray(operatorUserIds)) throw Error('Trusted reviewed task gateway required.')

  async function handle(request,response,operation) {
    response.set('Cache-Control','no-store')
    let db
    try {
      if (!admitted()) throw new FamilyChoreError('Calendar temporarily unavailable.',503)
      if (!verifiedSession(identityDatabase,request)) throw new FamilyChoreError('Personal sign-in required.',403)
      const userId=request.familyAccount.user_id
      if (operatorUserIds.includes(userId)) throw new FamilyChoreError('Household task access required.',403)
      const initial=trustedHousehold(request,response)
      if (!initial) return
      await verifyBinding(initial.householdId)
      // An awaited backend probe and JSON body parsing must never authorize
      // a revoked session, moved household or withdrawn supervisor admission.
      if (!admitted()) throw new FamilyChoreError('Calendar temporarily unavailable.',503)
      if (!verifiedSession(identityDatabase,request)) throw new FamilyChoreError('Personal sign-in required.',403)
      const household=trustedHousehold(request,response)
      if (!household) return
      if (household.householdId!==initial.householdId) throw new FamilyChoreError('Household access changed. Refresh.',409)
      const storage=resolveStorage(household.householdId)
      const write=operation!==null
      db=new DatabaseSync(storage.databasePath,{readOnly:!write})
      db.exec('PRAGMA busy_timeout=1500')
      const today=serverChoreDate()
      const context={identityDatabase,householdDatabase:db,householdId:household.householdId,
        serverVerifiedUserId:userId,adultCoAdmin:true,serverLocalDate:today}
      const actor=getVerifiedFamilyMemberAuthorization(identityDatabase,context)
      if (!canFamilyMemberAct(actor,'tasks.view')) throw new FamilyChoreError('This member cannot view tasks.',403)
      const manager=canFamilyMemberAct(actor,'tasks.manage')
      const ready=familyChoreStorageReady(db,household.householdId)
      if (!write) {
        const range=rangeFor(request.originalUrl,today)
        // Validate the date window even in a new household with no chores.
        const parse=value=>{
          const d=new Date(value+'T00:00:00Z')
          if(value<'1900-01-01'||value>'9999-12-31'||!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==value) throw new FamilyChoreError('Valid calendar date required.')
          return d.getTime()
        }
        const days=(parse(range.endDate)-parse(range.startDate))/86400000
        if(days<0||days>6)throw new FamilyChoreError('Choose a day or a seven-day task window.')
        // Household task viewing includes all current People, even for an
        // unlinked or read-only member. Mutations still enforce role/grants.
        const profiles=db.prepare('SELECT id,name,color,image FROM people ORDER BY sort_order,id').all()
        // Read-only even for an empty household; no DDL on browsing.
        return response.json({today,range,canManage:manager,people:profiles,
          rows:ready?listVerifiedFamilyChores(context,range):[]})
      }
      const assignedCompletion=(operation===completeVerifiedFamilyChore || operation===reopenVerifiedFamilyChore) && !canManageFamilyChoreCompletion(actor)
      if (!assignedCompletion && !manager) throw new FamilyChoreError('This member cannot manage tasks.',403)
      if (assignedCompletion && !actor.permissions.includes('tasks.completeAssigned')) throw new FamilyChoreError('This member cannot complete tasks.',403)
      if (operation===createVerifiedFamilyChores) {
        const draft=validateFamilyChoreDraft(request.body)
        for (const id of draft.assignedPersonIds) {
          if(!db.prepare('SELECT 1 FROM people WHERE id=?').get(id))throw new FamilyChoreError('Assigned Person no longer exists in this household.')
        }
        // First valid management write only. Additive tables in this one
        // already-provisioned calendar DB, guarded by existing writer lock.
        if(!ready)createFamilyChoreTables(db,household.householdId)
        return response.status(201).json({created:operation(context,request.body)})
      }
      if(!ready)throw new FamilyChoreError('Assigned task unavailable.',404)
      try {
        return response.json(operation(context,request.body))
      } catch(error) {
        // Do not reveal whether guessed series IDs belong to another Person.
        if(assignedCompletion && error instanceof FamilyChoreError &&
            [403,404].includes(error.status)) throw new FamilyChoreError('Assigned task unavailable.',404)
        throw error
      }
    } catch (error) {
      if (error instanceof FamilyChoreError) return response.status(error.status).json({error:error.message})
      // Never serialize SQLite file paths, exception queries or private IDs.
      console.error('Private chore operation unavailable:',error?.code||error?.name)
      return response.status(503).json({error:'Task service temporarily unavailable. Refresh before retrying.'})
    } finally { db?.close() }
  }

  app.get(ROOT,(request,response)=>handle(request,response,null))
  for(const [route,operation] of METHODS) app.post(route,parseJson,(request,response)=>{
    if(request.originalUrl!==route||!request.is('application/json'))return response.set('Cache-Control','no-store').status(400).json({error:'Valid JSON task request required.'})
    return handle(request,response,operation)
  })
  app.use(ROOT,(_request,response)=>response.set('Cache-Control','no-store').status(404).json({error:'Not found.'}))
}
