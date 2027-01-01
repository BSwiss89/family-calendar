import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createFamilyMemberAccessTables, setFamilyMemberType,
  setFamilyMemberPermission, setFamilyMemberPersonLink,
} from '../Server/family-member-access.mjs'
import { registerHousehold, grantHouseholdMembership } from '../Server/household-memberships.mjs'
import {
  createFamilyChoreTables, createVerifiedFamilyChores, listVerifiedFamilyChores,
  completeVerifiedFamilyChore, reopenVerifiedFamilyChore, stopVerifiedFamilyChore,
  skipVerifiedFamilyChore,editVerifiedFamilyChoreDetails,replaceVerifiedFamilyChoreFuture,familyChoreStorageReady,
} from '../Server/private-family-chores.mjs'
import { installPrivateFamilyChoreHttp, serverChoreDate } from '../Server/private-family-chores-http.mjs'
import { classifyPrivatePhase1PilotRoute } from '../Server/private-phase1-owner-pilot-gate.mjs'
import { requiredFamilyMemberActions } from '../Server/family-member-route-enforcement.mjs'

function fixture(t) {
  const identity = new DatabaseSync(':memory:')
  const familyA = new DatabaseSync(':memory:')
  const familyB = new DatabaseSync(':memory:')
  t.after(() => { familyB.close(); familyA.close(); identity.close() })
  createFamilyMemberAccessTables(identity)
  const seedUser = identity.prepare(
    'INSERT INTO family_users(username,display_name,password_hash) VALUES (?,?,?)'
  )
  const add = name => Number(seedUser.run(name, name, 'not-a-real-login').lastInsertRowid)
  const ownerA = add('owner-a')
  const adultA = add('adult-a')
  const childA = add('child-a')
  const ownerB = add('owner-b')
  const childB = add('child-b')
  const outsider = add('outsider')
  registerHousehold(identity, { householdId: 'family-a', displayName: 'Family A' })
  registerHousehold(identity, { householdId: 'family-b', displayName: 'Family B' })
  for (const [user, home, role] of [
    [ownerA, 'family-a', 'owner'], [adultA, 'family-a', 'member'],
    [childA, 'family-a', 'member'], [ownerB, 'family-b', 'owner'],
    [childB, 'family-b', 'member'],
  ]) grantHouseholdMembership(identity, {
    serverVerifiedUserId: user, householdId: home, role,
  })
  for (const [owner, user, home, type] of [
    [ownerA, adultA, 'family-a', 'adult'],
    [ownerA, childA, 'family-a', 'child'],
    [ownerB, childB, 'family-b', 'child'],
  ]) setFamilyMemberType(identity, {
    householdId: home, serverVerifiedOwnerUserId: owner,
    targetUserId: user, memberType: type,
  })
  familyA.exec([
    'CREATE TABLE people(id INTEGER PRIMARY KEY,name TEXT NOT NULL);',
    "INSERT INTO people VALUES(11,'A Owner'),(12,'A Child'),(13,'A Adult');",
  ].join(' '))
  familyB.exec([
    'CREATE TABLE people(id INTEGER PRIMARY KEY,name TEXT NOT NULL);',
    "INSERT INTO people VALUES(11,'B Owner'),(12,'B Child');",
  ].join(' '))
  // The owner must link to an EXISTING Person from their own verified house.
  for (const [db, home, owner, user, personId] of [
    [familyA, 'family-a', ownerA, ownerA, 11],
    [familyA, 'family-a', ownerA, adultA, 13],
    [familyA, 'family-a', ownerA, childA, 12],
    [familyB, 'family-b', ownerB, ownerB, 11],
    [familyB, 'family-b', ownerB, childB, 12],
  ]) setFamilyMemberPersonLink(identity, {
    householdId: home, serverVerifiedOwnerUserId: owner,
    targetUserId: user, personId, householdDatabase: db,
  })
  const a = userId => ({
    identityDatabase: identity, householdDatabase: familyA,
    householdId: 'family-a', serverVerifiedUserId: userId, adultCoAdmin:true, serverLocalDate:'2026-12-27',
  })
  const b = userId => ({
    identityDatabase: identity, householdDatabase: familyB,
    householdId: 'family-b', serverVerifiedUserId: userId, adultCoAdmin:true, serverLocalDate:'2026-12-27',
  })
  return { identity, familyA, familyB, ownerA, adultA, childA,
    ownerB, childB, outsider, a, b }
}


function install(x) {
  createFamilyChoreTables(x.familyA,'family-a')
  createFamilyChoreTables(x.familyB,'family-b')
}
const daily = {
  title:'Feed the pets',assignedPersonIds:[12],startDate:'2026-12-24',repeat:'daily',
}
const today = '2026-12-27'
const day = date => ({startDate:date,endDate:date})
const grant = (x,action,enabled) => setFamilyMemberPermission(x.identity,{
  householdId:'family-a',serverVerifiedOwnerUserId:x.ownerA,targetUserId:x.childA,action,enabled,
})
const count = (db,table) => db.prepare('SELECT count(*) AS n FROM '+table).get().n

test('explicit additive calendar schema remains off until called and is scoped to one household',t=>{
  const x=fixture(t)
  const has=db=>db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'family_chore_%'").get().n
  assert.equal(has(x.familyA),0)
  assert.equal(has(x.identity),0)
  createFamilyChoreTables(x.familyA,'family-a')
  createFamilyChoreTables(x.familyA,'family-a')
  assert.ok(has(x.familyA)>0)
  assert.equal(has(x.familyB),0)
  assert.equal(has(x.identity),0)
  assert.throws(()=>createFamilyChoreTables(x.identity,'family-a'),/calendar database/)
  assert.throws(()=>createFamilyChoreTables(x.familyA,'family-b'),/binding mismatch/)
  assert.equal(x.familyA.prepare('SELECT household_id FROM family_chore_scope').get().household_id,'family-a')
  assert.equal(requiredFamilyMemberActions('POST','/api/tasks/1/complete'),null)
  assert.equal(requiredFamilyMemberActions('GET','/api/family-chores'),null)
})

test('Owner and Adult assign tasks; Child sees the whole household but acts only on own',t=>{
  const x=fixture(t);install(x)
  // Adult overrides from the former restricted model cannot reduce their
  // reviewed co-administrator authority.
  setFamilyMemberPermission(x.identity,{householdId:'family-a',serverVerifiedOwnerUserId:x.ownerA,
    targetUserId:x.adultA,action:'tasks.manage',enabled:false})
  const created=createVerifiedFamilyChores(x.a(x.adultA),{...daily,assignedPersonIds:[11,12,13]})
  assert.deepEqual(created.map(s=>s.assignedPersonId),[11,12,13])
  assert.equal(listVerifiedFamilyChores(x.a(x.ownerA),day(today)).length,3)
  assert.equal(listVerifiedFamilyChores(x.a(x.adultA),day(today)).length,3)
  const childRows=listVerifiedFamilyChores(x.a(x.childA),day(today))
  assert.equal(childRows.length,3)
  assert.deepEqual(childRows.map(r=>r.assignedPersonId),[11,12,13])
  assert.ok(childRows.every(r=>r.title==='Feed the pets'))
  assert.deepEqual(childRows.map(r=>r.canComplete),[false,true,false])
  assert.ok(childRows.filter(r=>r.assignedPersonId!==12).every(r=>!r.canReopen))
  assert.equal(listVerifiedFamilyChores(x.a(x.ownerA),day(today)).find(r=>r.assignedPersonId===12).canComplete,true)
  assert.throws(()=>createVerifiedFamilyChores(x.a(x.childA),daily),/cannot perform/)
})

test('Owner and Adult can check or uncheck another assigned profile; legacy completion rows survive actor migration',t=>{
  const x=fixture(t);install(x)
  const original=x.familyA.prepare("SELECT sql FROM sqlite_master WHERE name='family_chore_completion'").get().sql
  const legacy=original.replace('completed_by_person_id INTEGER CHECK(completed_by_person_id IS NULL OR completed_by_person_id>0)',
    'completed_by_person_id INTEGER NOT NULL CHECK(completed_by_person_id=assigned_person_id)')
  assert.notEqual(legacy,original)
  x.familyA.exec('DROP TABLE family_chore_completion; '+legacy+'; CREATE INDEX family_chore_completion_date ON family_chore_completion(household_id,occurrence_date);')
  const [child,adult]=createVerifiedFamilyChores(x.a(x.ownerA),{...daily,assignedPersonIds:[12,13]})
  const [{seriesId: routineId}]=createVerifiedFamilyChores(x.a(x.ownerA),{...daily,title:'Morning cleanup',kind:'routine',routineSlot:'morning'})
  const own={seriesId:child.seriesId,date:today},other={seriesId:adult.seriesId,date:today},routine={seriesId:routineId,date:today}
  completeVerifiedFamilyChore(x.a(x.childA),own)
  const before=x.familyA.prepare('SELECT * FROM family_chore_completion WHERE series_id=?').get(child.seriesId)
  assert.equal(completeVerifiedFamilyChore(x.a(x.ownerA),other).completed,true)
  assert.deepEqual(x.familyA.prepare('SELECT * FROM family_chore_completion WHERE series_id=?').get(child.seriesId),before)
  const actor=x.familyA.prepare('SELECT completed_by_user_id AS userId,completed_by_person_id AS personId,assigned_person_id AS assigned FROM family_chore_completion WHERE series_id=?').get(adult.seriesId)
  assert.deepEqual({...actor},{userId:x.ownerA,personId:11,assigned:13})
  assert.equal(completeVerifiedFamilyChore(x.a(x.adultA),routine).completed,true)
  const credited=x.familyA.prepare('SELECT completed_by_user_id AS userId,completed_by_person_id AS personId FROM family_chore_completion WHERE series_id=?').get(routineId)
  assert.deepEqual({...credited},{userId:x.adultA,personId:13})
  const row=listVerifiedFamilyChores(x.a(x.childA),day(today)).find(r=>r.seriesId===routineId)
  assert.ok(row.completedAt);assert.equal(row.canReopen,false)
  assert.throws(()=>reopenVerifiedFamilyChore(x.a(x.childA),routine),/unavailable/)
  assert.throws(()=>completeVerifiedFamilyChore(x.a(x.childA),other),/cannot perform/)
  assert.equal(reopenVerifiedFamilyChore(x.a(x.adultA),other).reopened,true)
  assert.equal(reopenVerifiedFamilyChore(x.a(x.ownerA),routine).reopened,true)
  assert.equal(count(x.familyA,'family_chore_completion'),1)
  assert.ok(listVerifiedFamilyChores(x.a(x.ownerA),day(today)).find(r=>r.seriesId===child.seriesId).completedAt)
  assert.equal(listVerifiedFamilyChores(x.a(x.ownerA),day('2026-12-28')).filter(r=>r.completedAt!==null).length,0)
  assert.deepEqual(x.familyA.prepare('PRAGMA foreign_key_check').all(),[])
  assert.equal(familyChoreStorageReady(x.familyA,'family-a'),true)
  assert.equal(count(x.familyB,'family_chore_completion'),0)
})

test('completion belongs to individual occurrence and verified linked account; retries idempotent',t=>{
  const x=fixture(t);install(x)
  const [child,adult]=createVerifiedFamilyChores(x.a(x.ownerA),{...daily,assignedPersonIds:[12,13]})
  const occurrence={seriesId:child.seriesId,date:today}
  assert.throws(()=>completeVerifiedFamilyChore({...x.a(x.childA),selectedPersonId:13,actor:'owner'},
    {seriesId:adult.seriesId,date:today}),/cannot perform/)
  assert.throws(()=>completeVerifiedFamilyChore(x.a(x.childA),{...occurrence,assignedPersonId:13}),/Unexpected/)
  assert.equal(completeVerifiedFamilyChore(x.a(x.childA),occurrence).alreadyCompleted,false)
  assert.equal(completeVerifiedFamilyChore(x.a(x.childA),occurrence).alreadyCompleted,true)
  assert.equal(count(x.familyA,'family_chore_completion'),1)
  assert.equal(count(x.familyA,'family_chore_audit'),1)
  assert.equal(x.familyA.prepare('SELECT completed_by_user_id FROM family_chore_completion').get().completed_by_user_id,x.childA)
  assert.equal(x.familyA.prepare('SELECT completed_by_person_id FROM family_chore_completion').get().completed_by_person_id,12)
  const rows=listVerifiedFamilyChores(x.a(x.ownerA),{startDate:'2026-12-26',endDate:'2026-12-28'})
  assert.equal(rows.length,6)
  assert.equal(rows.filter(r=>r.completedAt!==null).length,1)
  assert.ok(rows.find(r=>r.seriesId===child.seriesId&&r.date===today).completedAt)
  assert.equal(rows.find(r=>r.seriesId===child.seriesId&&r.date==='2026-12-28').completedAt,null)
  assert.equal(rows.find(r=>r.seriesId===adult.seriesId&&r.date===today).completedAt,null)
  assert.throws(()=>completeVerifiedFamilyChore(x.a(x.childA),{seriesId:child.seriesId,date:'2026-12-28'}),/Future/)
  assert.throws(()=>reopenVerifiedFamilyChore(x.a(x.childA),{seriesId:adult.seriesId,date:today}),/cannot perform/)
  grant(x,'tasks.completeAssigned',false)
  assert.throws(()=>reopenVerifiedFamilyChore(x.a(x.childA),occurrence),/cannot perform/)
  grant(x,'tasks.completeAssigned',true)
  assert.equal(reopenVerifiedFamilyChore(x.a(x.childA),occurrence).reopened,true)
  assert.equal(reopenVerifiedFamilyChore(x.a(x.childA),occurrence).reopened,false)
  assert.equal(completeVerifiedFamilyChore(x.a(x.childA),occurrence).completed,true)
  assert.equal(reopenVerifiedFamilyChore(x.a(x.adultA),occurrence).reopened,true)
  assert.equal(reopenVerifiedFamilyChore(x.a(x.ownerA),occurrence).reopened,false)
  assert.equal(count(x.familyA,'family_chore_completion'),0)
  assert.deepEqual(x.familyA.prepare('SELECT action,by_user_id AS user FROM family_chore_audit ORDER BY id').all().map(r=>[r.action,r.user]),[['complete',x.childA],['reopen',x.childA],['complete',x.childA],['reopen',x.adultA]])
})

test('one-off, daily, chosen weekly days, monthly, and morning routine date rules',t=>{
  const x=fixture(t);install(x)
  const create=(title,data)=>createVerifiedFamilyChores(x.a(x.ownerA),{...daily,title,...data})[0].seriesId
  const dailyId=create('Daily',{startDate:'2026-12-25',endDate:'2026-12-28'})
  const once=create('Once',{repeat:'once',startDate:'2026-12-26',dueTime:'18:30'})
  const weekly=create('Weekly',{repeat:'weekly',startDate:'2026-12-24',weekdays:[1,5]})
  const anchored=create('Anchor',{repeat:'weekly',startDate:'2026-12-24'})
  const monthly=create('Monthly',{repeat:'monthly',startDate:'2026-01-31'})
  const routine=create('Morning routine',{kind:'routine',repeat:'daily',routineSlot:'morning',startDate:today})
  const days=(id,startDate,endDate)=>listVerifiedFamilyChores(x.a(x.ownerA),{startDate,endDate}).filter(r=>r.seriesId===id).map(r=>r.date)
  assert.deepEqual(days(dailyId,'2026-12-24','2026-12-30'),['2026-12-25','2026-12-26','2026-12-27','2026-12-28'])
  assert.deepEqual(days(once,'2026-12-24','2026-12-30'),['2026-12-26'])
  assert.deepEqual(days(weekly,'2026-12-24','2026-12-30'),['2026-12-25','2026-12-28'])
  assert.deepEqual(days(anchored,'2026-12-24','2026-12-30'),['2026-12-24'])
  assert.deepEqual(days(monthly,'2026-02-24','2026-02-28'),[])
  assert.deepEqual(days(monthly,'2026-03-28','2026-04-03'),['2026-03-31'])
  assert.deepEqual(days(routine,'2026-12-24','2026-12-30'),['2026-12-27','2026-12-28','2026-12-29','2026-12-30'])
  const row=listVerifiedFamilyChores(x.a(x.childA),day('2026-12-26')).find(r=>r.seriesId===once)
  assert.equal(row.dueTime,'18:30')
  assert.throws(()=>completeVerifiedFamilyChore(x.a(x.childA),{seriesId:weekly,date:today}),/unavailable/)
  assert.throws(()=>completeVerifiedFamilyChore(x.a(x.childA),{seriesId:once,date:today}),/unavailable/)
  const leap=create('February',{repeat:'monthly',startDate:'2024-02-29'})
  assert.deepEqual(days(leap,'2024-02-25','2024-03-02'),['2024-02-29'])
  assert.deepEqual(days(leap,'2025-02-25','2025-03-02'),[])
})

test('stop upcoming recurrence without deleting prior completion or audit',t=>{
  const x=fixture(t);install(x)
  const [{seriesId}]=createVerifiedFamilyChores(x.a(x.ownerA),daily)
  completeVerifiedFamilyChore(x.a(x.childA),{seriesId,date:today})
  assert.throws(()=>stopVerifiedFamilyChore(x.a(x.childA),{seriesId,fromDate:'2026-12-28'}),/cannot perform/)
  assert.throws(()=>stopVerifiedFamilyChore(x.a(x.ownerA),{seriesId,fromDate:today}),/after today/)
  assert.equal(stopVerifiedFamilyChore(x.a(x.adultA),{seriesId,fromDate:'2026-12-28'}).stopped,true)
  assert.equal(stopVerifiedFamilyChore(x.a(x.ownerA),{seriesId,fromDate:'2026-12-30'}).stopped,false)
  assert.ok(listVerifiedFamilyChores(x.a(x.childA),day(today))[0].completedAt)
  assert.deepEqual(listVerifiedFamilyChores(x.a(x.childA),day('2026-12-28')),[])
  assert.equal(count(x.familyA,'family_chore_series'),1)
  assert.equal(count(x.familyA,'family_chore_audit'),2)
})

test('same IDs in two households cannot read, complete or write across storage binding',t=>{
  const x=fixture(t);install(x)
  const a=createVerifiedFamilyChores(x.a(x.ownerA),{...daily,title:'A only'})[0]
  const b=createVerifiedFamilyChores(x.b(x.ownerB),{...daily,title:'B only'})[0]
  assert.equal(a.seriesId,b.seriesId)
  assert.equal(a.assignedPersonId,b.assignedPersonId)
  assert.equal(listVerifiedFamilyChores(x.a(x.childA),day(today))[0].title,'A only')
  assert.equal(listVerifiedFamilyChores(x.b(x.childB),day(today))[0].title,'B only')
  assert.throws(()=>listVerifiedFamilyChores(x.a(x.childB),day(today)),/Active household/)
  assert.throws(()=>completeVerifiedFamilyChore({...x.b(x.childB),householdDatabase:x.familyA},{seriesId:a.seriesId,date:today}),/binding mismatch/)
  assert.throws(()=>createVerifiedFamilyChores({...x.b(x.ownerB),householdDatabase:x.familyA},daily),/binding mismatch/)
  assert.equal(count(x.familyA,'family_chore_series'),1)
  completeVerifiedFamilyChore(x.b(x.childB),{seriesId:b.seriesId,date:today})
  assert.equal(count(x.familyA,'family_chore_completion'),0)
  assert.equal(count(x.familyB,'family_chore_completion'),1)
})

test('revocation of completion or viewing, stale membership, deleted or unlinked Person fails closed',t=>{
  const x=fixture(t);install(x)
  const [{seriesId}]=createVerifiedFamilyChores(x.a(x.ownerA),daily)
  const occurrence={seriesId,date:today}
  grant(x,'tasks.completeAssigned',false)
  assert.equal(listVerifiedFamilyChores(x.a(x.childA),day(today))[0].canComplete,false)
  assert.throws(()=>completeVerifiedFamilyChore(x.a(x.childA),occurrence),/cannot perform/)
  grant(x,'tasks.completeAssigned',true)
  grant(x,'tasks.view',false)
  assert.throws(()=>listVerifiedFamilyChores(x.a(x.childA),day(today)),/cannot perform/)
  assert.throws(()=>completeVerifiedFamilyChore(x.a(x.childA),occurrence),/cannot perform/)
  grant(x,'tasks.view',true)
  x.identity.prepare('UPDATE household_memberships SET disabled=1 WHERE user_id=?').run(x.childA)
  assert.throws(()=>completeVerifiedFamilyChore(x.a(x.childA),occurrence),/Active household/)
  x.identity.prepare('UPDATE household_memberships SET disabled=0 WHERE user_id=?').run(x.childA)
  setFamilyMemberPersonLink(x.identity,{householdId:'family-a',serverVerifiedOwnerUserId:x.ownerA,
    targetUserId:x.childA,personId:null,householdDatabase:x.familyA})
  const unlinkedRows=listVerifiedFamilyChores(x.a(x.childA),day(today))
  assert.equal(unlinkedRows.length,1);assert.equal(unlinkedRows[0].canComplete,false)
  assert.throws(()=>completeVerifiedFamilyChore(x.a(x.childA),occurrence),/cannot perform/)
  setFamilyMemberPersonLink(x.identity,{householdId:'family-a',serverVerifiedOwnerUserId:x.ownerA,
    targetUserId:x.childA,personId:12,householdDatabase:x.familyA})
  x.familyA.prepare('DELETE FROM people WHERE id=12').run()
  assert.deepEqual(listVerifiedFamilyChores(x.a(x.childA),day(today)),[])
  assert.throws(()=>completeVerifiedFamilyChore(x.a(x.childA),occurrence),/unavailable/)
  assert.equal(count(x.familyA,'family_chore_completion'),0)
})

test('malformed input, duplicate or missing person, spoofed actor and excessive range leave no partial writes',t=>{
  const x=fixture(t);install(x)
  for (const item of [{title:''},{title:'a'.repeat(201)},{notes:'x'.repeat(1001)},{assignedPersonIds:[12,12]},
    {assignedPersonIds:[12,999]},{assignedPersonIds:[0]},{startDate:'2026-02-29'},
    {startDate:'2026-13-01'},{startDate:'2026-12-25',endDate:'2026-12-24'},
    {repeat:'yearly'},{repeat:'weekly',weekdays:[7]},{repeat:'weekly',weekdays:[1,1]},
    {weekdays:[1]},{kind:'routine',repeat:'once',routineSlot:'morning'},{kind:'routine',routineSlot:null},
    {dueTime:'24:00'},{actor:'owner'},{householdId:'family-b'}]) {
    assert.throws(()=>createVerifiedFamilyChores(x.a(x.ownerA),{...daily,...item}))
    assert.equal(count(x.familyA,'family_chore_series'),0)
  }
  assert.throws(()=>createVerifiedFamilyChores(x.a(x.outsider),daily),/Active household/)
  assert.throws(()=>listVerifiedFamilyChores(x.a(x.ownerA),{startDate:'2026-12-20',endDate:'2026-12-27'}),/seven-day/)
  assert.throws(()=>listVerifiedFamilyChores(x.a(x.ownerA),{startDate:today,endDate:'2026-12-26'}),/seven-day/)
  assert.throws(()=>listVerifiedFamilyChores(x.a(x.ownerA),{...day(today),personId:12}),/Unexpected/)
  assert.equal(count(x.familyA,'family_chore_audit'),0)
})

test('removed occurrence preserves other dates; editing details never changes completion',t=>{
  const x=fixture(t);install(x)
  const [{seriesId}]=createVerifiedFamilyChores(x.a(x.ownerA),daily)
  const occurrence={seriesId,date:today}
  assert.throws(()=>skipVerifiedFamilyChore(x.a(x.childA),occurrence),/cannot perform/)
  assert.throws(()=>editVerifiedFamilyChoreDetails(x.a(x.childA),{seriesId,title:'Wrong',notes:''}),/cannot perform/)
  completeVerifiedFamilyChore(x.a(x.childA),occurrence)
  assert.throws(()=>skipVerifiedFamilyChore(x.a(x.ownerA),occurrence),/Reopen/)
  editVerifiedFamilyChoreDetails(x.a(x.adultA),{seriesId,title:'Feed cats',notes:'One scoop'})
  const read=listVerifiedFamilyChores(x.a(x.childA),day(today))[0]
  assert.equal(read.title,'Feed cats');assert.equal(read.notes,'One scoop');assert.ok(read.completedAt)
  reopenVerifiedFamilyChore(x.a(x.adultA),occurrence)
  skipVerifiedFamilyChore(x.a(x.ownerA),occurrence)
  assert.equal(listVerifiedFamilyChores(x.a(x.childA),day(today)).length,0)
  assert.equal(listVerifiedFamilyChores(x.a(x.childA),day('2026-12-28')).length,1)
  assert.throws(()=>completeVerifiedFamilyChore(x.a(x.childA),occurrence),/unavailable/)
  assert.equal(count(x.familyA,'family_chore_series'),1)
  assert.deepEqual(x.familyA.prepare('SELECT action FROM family_chore_audit ORDER BY id').all().map(r=>r.action),['complete','edit','reopen','skip'])
})

test('edit future recurring assignments atomically preserves prior completion, original assignment and other People',t=>{
  const x=fixture(t);install(x)
  const [child,sibling]=createVerifiedFamilyChores(x.a(x.ownerA),{...daily,assignedPersonIds:[12,13]})
  const beforeDate='2026-12-26',tomorrow='2026-12-28'
  completeVerifiedFamilyChore(x.a(x.childA),{seriesId:child.seriesId,date:beforeDate})
  completeVerifiedFamilyChore(x.a(x.ownerA),{seriesId:child.seriesId,date:today})
  const before=x.familyA.prepare('SELECT * FROM family_chore_completion ORDER BY occurrence_date').all()
  const originalAudit=x.familyA.prepare('SELECT * FROM family_chore_audit ORDER BY id').all()
  const request={seriesId:child.seriesId,fromDate:tomorrow,draft:{...daily,title:'Evening routine',kind:'routine',
    routineSlot:'evening',repeat:'weekly',weekdays:[1,3],startDate:tomorrow,assignedPersonIds:[11,13]}}
  assert.throws(()=>replaceVerifiedFamilyChoreFuture(x.a(x.childA),request),/cannot perform/)
  assert.throws(()=>replaceVerifiedFamilyChoreFuture({...x.b(x.ownerB),householdDatabase:x.familyA},request),/binding mismatch/)
  assert.throws(()=>replaceVerifiedFamilyChoreFuture(x.a(x.ownerA),{...request,fromDate:today}),/after today/)
  assert.throws(()=>replaceVerifiedFamilyChoreFuture(x.a(x.ownerA),{...request,draft:{...request.draft,startDate:today}}),/before the change date/)
  assert.throws(()=>replaceVerifiedFamilyChoreFuture(x.a(x.ownerA),{...request,draft:{...request.draft,assignedPersonIds:[999]}}),/no longer exists/)
  assert.equal(x.familyA.prepare('SELECT stopped_from FROM family_chore_series WHERE id=?').get(child.seriesId).stopped_from,null)
  assert.equal(count(x.familyA,'family_chore_series'),2)
  const replacement=replaceVerifiedFamilyChoreFuture(x.a(x.adultA),request)
  assert.deepEqual(replacement.created.map(s=>s.assignedPersonId),[11,13])
  assert.deepEqual(x.familyA.prepare('SELECT * FROM family_chore_completion ORDER BY occurrence_date').all(),before)
  assert.deepEqual(x.familyA.prepare('SELECT * FROM family_chore_audit ORDER BY id').all().slice(0,originalAudit.length),originalAudit)
  const previous=listVerifiedFamilyChores(x.a(x.childA),day(today))
  assert.equal(previous[0].title,'Feed the pets');assert.ok(previous[0].completedAt)
  assert.equal(previous[0].seriesId,child.seriesId)
  const next=listVerifiedFamilyChores(x.a(x.ownerA),day(tomorrow))
  assert.equal(next.length,3)
  assert.ok(next.find(r=>r.seriesId===sibling.seriesId))
  assert.equal(next.filter(r=>r.seriesId===child.seriesId).length,0)
  assert.deepEqual(next.filter(r=>r.title==='Evening routine').map(r=>[r.assignedPersonId,r.completedAt,r.routineSlot]),[[11,null,'evening'],[13,null,'evening']])
  const childFuture=listVerifiedFamilyChores(x.a(x.childA),day(tomorrow))
  assert.equal(childFuture.length,3);assert.ok(childFuture.every(r=>!r.canComplete&&!r.canReopen))
  assert.equal(listVerifiedFamilyChores(x.a(x.ownerA),day('2026-12-29')).filter(r=>r.title==='Evening routine').length,0)
  assert.throws(()=>replaceVerifiedFamilyChoreFuture(x.a(x.ownerA),request),/Future repeats unavailable/)
  assert.equal(count(x.familyA,'family_chore_series'),4)
  assert.equal(count(x.familyB,'family_chore_series'),0)
  assert.deepEqual(x.familyA.prepare('PRAGMA foreign_key_check').all(),[])
})
test('future edit rejects completed future history and existing stopped/one-time series',t=>{
  const x=fixture(t);install(x)
  const [{seriesId}]=createVerifiedFamilyChores(x.a(x.ownerA),daily)
  const tomorrow='2026-12-28'
  completeVerifiedFamilyChore({...x.a(x.childA),serverLocalDate:tomorrow},{seriesId,date:tomorrow})
  const request={seriesId,fromDate:tomorrow,draft:{...daily,startDate:tomorrow,assignedPersonIds:[11]}}
  assert.throws(()=>replaceVerifiedFamilyChoreFuture(x.a(x.ownerA),request),/conflicts with task history/)
  assert.equal(count(x.familyA,'family_chore_completion'),1)
  assert.equal(x.familyA.prepare('SELECT stopped_from FROM family_chore_series WHERE id=?').get(seriesId).stopped_from,null)
  const [once]=createVerifiedFamilyChores(x.a(x.ownerA),{...daily,repeat:'once',startDate:tomorrow})
  assert.throws(()=>replaceVerifiedFamilyChoreFuture(x.a(x.ownerA),{...request,seriesId:once.seriesId}),/Future repeats unavailable/)
  const [stopped]=createVerifiedFamilyChores(x.a(x.ownerA),daily)
  stopVerifiedFamilyChore(x.a(x.ownerA),{seriesId:stopped.seriesId,fromDate:tomorrow})
  assert.throws(()=>replaceVerifiedFamilyChoreFuture(x.a(x.ownerA),{...request,seriesId:stopped.seriesId}),/Future repeats unavailable/)
})

test('a replacement People ID never inherits retired assignments or completion history',t=>{
  const x=fixture(t);install(x)
  const [{seriesId}]=createVerifiedFamilyChores(x.a(x.ownerA),daily)
  completeVerifiedFamilyChore(x.a(x.childA),{seriesId,date:today})
  x.familyA.exec("DELETE FROM people WHERE id=12; INSERT INTO people VALUES(12,'Replacement');")
  assert.deepEqual(listVerifiedFamilyChores(x.a(x.childA),day(today)),[])
  const old=listVerifiedFamilyChores(x.a(x.ownerA),day(today))[0]
  assert.equal(old.assignedName,'A Child');assert.equal(old.assignedRetired,1);assert.equal(old.canComplete,false)
  assert.equal(listVerifiedFamilyChores(x.a(x.ownerA),day('2026-12-28')).length,0)
  assert.throws(()=>completeVerifiedFamilyChore(x.a(x.childA),{seriesId,date:today}),/unavailable/)
  assert.throws(()=>reopenVerifiedFamilyChore(x.a(x.ownerA),{seriesId,date:today}),/unavailable/)
  assert.equal(count(x.familyA,'family_chore_completion'),1)
})

test('partial task storage and a missing retirement trigger fail closed without repair',t=>{
  const x=fixture(t)
  assert.equal(familyChoreStorageReady(x.familyA,'family-a'),false)
  install(x)
  assert.equal(familyChoreStorageReady(x.familyA,'family-a'),true)
  x.familyA.exec('DROP TRIGGER family_chore_retire_deleted_person')
  assert.throws(()=>familyChoreStorageReady(x.familyA,'family-a'),/reviewed migration/)
  assert.throws(()=>createFamilyChoreTables(x.familyA,'family-a'),/reviewed migration/)
  x.familyB.exec('DROP TABLE family_chore_audit')
  assert.throws(()=>familyChoreStorageReady(x.familyB,'family-b'),/Incomplete/)
})

test('only reviewed dashboard personal routes pass Phase 1; never proxy these or grant Home actions',()=>{
  for(const [method,route] of [['GET','/api/family-chores'],['GET','/api/family-chores?startDate=2026-12-27&endDate=2026-12-27'],
      ...['','/complete','/reopen','/edit','/edit-future','/remove','/stop'].map(suffix=>['POST','/api/family-chores'+suffix])]){
    for(const role of ['owner','adult','member']){
      assert.equal(classifyPrivatePhase1PilotRoute(method,route,role,{ownerDashboard:true}),'allowed')
      assert.equal(classifyPrivatePhase1PilotRoute(method,route,role,{ownerDashboard:false}),'denied')
    }
    assert.equal(classifyPrivatePhase1PilotRoute(method,route,'operator',{ownerDashboard:true}),'denied')
    assert.equal(requiredFamilyMemberActions(method,route),null)
  }
  for(const route of ['/api/family-chores/','/api/family-chores/unknown','/API/family-chores','/api/family-chores/%63omplete'])
    assert.equal(classifyPrivatePhase1PilotRoute('POST',route,'owner',{ownerDashboard:true}),'denied')
})

test('task HTTP handler revalidates session, scope, permissions and supervisor; empty GET never creates schema',async t=>{
  const x=fixture(t)
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fc-chore-http-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  for(const [db,slug] of [[x.familyA,'family-a'],[x.familyB,'family-b']]){
    db.exec("ALTER TABLE people ADD COLUMN color TEXT NOT NULL DEFAULT '#123456'; ALTER TABLE people ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0; ALTER TABLE people ADD COLUMN image TEXT;")
    db.prepare('VACUUM INTO ?').run(path.join(root,slug+'.db'))
  }
  x.identity.exec('CREATE TABLE private_home_kiosk_sessions(session_id INTEGER PRIMARY KEY)')
  for(const user of [x.ownerA,x.adultA,x.childA,x.ownerB,x.childB,x.outsider]){
    x.identity.prepare(`INSERT INTO family_sessions(id,user_id,token_hash,device_label,created_at,last_seen_at,expires_at) VALUES(?,?,?,?,?,?,?)`)
      .run(user,user,'test-session-'+user,'fixture',1,1,Date.now()+120000)
  }
  let admitted=true, revokeDuringProbe=false
  const gets=new Map(),posts=new Map(),blocks=[]
  const app={get:(route,fn)=>gets.set(route,fn),post:(route,_parse,fn)=>posts.set(route,fn),use:(route,fn)=>blocks.push([route,fn])}
  const parseJson=()=>{}
  installPrivateFamilyChoreHttp(app,{
    enabled:true,identityDatabase:x.identity,operatorUserIds:[x.outsider],
    trustedHousehold:(req,_res)=>({householdId:[x.ownerB,x.childB].includes(req.familyAccount.user_id)?'family-b':'family-a'}),
    resolveStorage:slug=>({databasePath:path.join(root,slug+'.db')}),
    admitted:()=>admitted,verifyBinding:async()=>{
      if(revokeDuringProbe)x.identity.prepare('UPDATE family_sessions SET revoked_at=? WHERE user_id=?').run(Date.now(),x.childA)
    },parseJson,
  })
  const api='/api/family-chores'
  async function call(user,method,route,body){
    const req={originalUrl:route,familyAccount:{user_id:user,id:user},is:type=>type==='application/json',body}
    const res={code:200,set(){return this},status(code){this.code=code;return this},json(data){this.data=data;return this}}
    const fn=(method==='GET'?gets:posts).get(route.split('?')[0])
    assert.ok(fn);await fn(req,res);return res
  }
  const date=serverChoreDate()
  const dbHas=slug=>{const db=new DatabaseSync(path.join(root,slug+'.db'),{readOnly:true});try{return familyChoreStorageReady(db,slug)}finally{db.close()}}
  assert.equal((await call(x.ownerA,'GET',api)).code,200)
  assert.equal(dbHas('family-a'),false)
  assert.equal((await call(x.ownerA,'GET',api+'?startDate=2026-12-25&endDate=2027-01-02')).code,400)
  assert.equal((await call(x.childA,'POST',api,{...daily,startDate:date})).code,403)
  assert.equal((await call(x.ownerA,'POST',api,{...daily,startDate:date,assignedPersonIds:[123456]})).code,400)
  assert.equal(dbHas('family-a'),false)
  const created=await call(x.adultA,'POST',api,{...daily,startDate:date,assignedPersonIds:[12,13]})
  assert.equal(created.code,201);assert.equal(dbHas('family-a'),true);assert.equal(dbHas('family-b'),false)
  const [child,adult]=created.data.created
  assert.equal((await call(x.ownerA,'GET',api)).data.rows.length,2)
  const familyView=(await call(x.childA,'GET',api)).data
  assert.equal(familyView.rows.length,2);assert.equal(familyView.people.length,3)
  assert.deepEqual(familyView.rows.map(r=>r.canComplete),[true,false]);assert.equal(familyView.rows[1].canReopen,false)
  assert.equal((await call(x.ownerB,'GET',api)).data.rows.length,0)
  assert.equal((await call(x.outsider,'GET',api)).code,403)
  assert.equal((await call(x.childA,'POST',api+'/complete',{seriesId:adult.seriesId,date})).code,404)
  assert.equal((await call(x.ownerA,'POST',api+'/complete',{seriesId:child.seriesId,date})).data.completed,true)
  assert.equal((await call(x.childA,'GET',api)).data.rows[0].canReopen,false)
  assert.equal((await call(x.childA,'POST',api+'/reopen',{seriesId:child.seriesId,date})).code,404)
  assert.equal((await call(x.adultA,'POST',api+'/reopen',{seriesId:child.seriesId,date})).data.reopened,true)
  const completed=await call(x.childA,'POST',api+'/complete',{seriesId:child.seriesId,date})
  assert.equal(completed.code,200);assert.equal(completed.data.completed,true)
  assert.equal((await call(x.childA,'POST',api+'/reopen',{seriesId:adult.seriesId,date})).code,404)
  assert.equal((await call(x.childA,'POST',api+'/reopen',{seriesId:child.seriesId,date})).data.reopened,true)
  assert.equal((await call(x.childA,'POST',api+'/complete',{seriesId:child.seriesId,date})).data.completed,true)
  assert.equal((await call(x.childA,'POST',api+'/remove',{seriesId:child.seriesId,date})).code,403)
  const tomorrow=serverChoreDate(new Date(Date.now()+24*60*60*1000))
  const replace={seriesId:child.seriesId,fromDate:tomorrow,draft:{...daily,startDate:tomorrow,assignedPersonIds:[13],title:'Updated pets'}}
  assert.equal((await call(x.childA,'POST',api+'/edit-future',replace)).code,403)
  assert.equal((await call(x.ownerB,'POST',api+'/edit-future',replace)).code,404)
  assert.equal((await call(x.outsider,'POST',api+'/edit-future',replace)).code,403)
  const replaced=await call(x.adultA,'POST',api+'/edit-future',replace)
  assert.equal(replaced.code,200);assert.equal(replaced.data.created[0].assignedPersonId,13)
  assert.equal((await call(x.ownerA,'GET',api)).data.rows.find(r=>r.seriesId===child.seriesId).completedAt!==null,true)
  assert.equal((await call(x.ownerA,'GET',api+'?startDate='+tomorrow+'&endDate='+tomorrow)).data.rows.find(r=>r.title==='Updated pets').assignedPersonId,13)
  const childTomorrow=(await call(x.childA,'GET',api+'?startDate='+tomorrow+'&endDate='+tomorrow)).data.rows
  assert.equal(childTomorrow.length,2);assert.ok(childTomorrow.every(r=>!r.canComplete&&!r.canReopen))

  grant(x,'tasks.completeAssigned',false)
  assert.equal((await call(x.childA,'POST',api+'/complete',{seriesId:child.seriesId,date})).code,403)
  assert.equal((await call(x.childA,'POST',api+'/reopen',{seriesId:child.seriesId,date})).code,403)
  grant(x,'tasks.completeAssigned',true)
  x.identity.prepare('INSERT INTO private_home_kiosk_sessions VALUES(?)').run(x.ownerA)
  assert.equal((await call(x.ownerA,'GET',api)).code,403)
  x.identity.prepare('DELETE FROM private_home_kiosk_sessions WHERE session_id=?').run(x.ownerA)
  admitted=false;assert.equal((await call(x.ownerA,'GET',api)).code,503);admitted=true
  revokeDuringProbe=true
  assert.equal((await call(x.childA,'GET',api)).code,403)
  assert.equal((await call(x.ownerA,'GET',api)).code,200)
})
