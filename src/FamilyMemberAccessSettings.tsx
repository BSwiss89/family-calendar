import { useCallback, useEffect, useState } from 'react'
import './FamilyMemberAccessSettings.css'
import SharedHomePinSettings from './SharedHomePinSettings'

type MemberType = 'owner' | 'adult' | 'child' | null
type AccessMember = {
  userId: number
  username: string
  displayName: string
  memberType: MemberType
  linkedPersonId: number | null
  linkedPersonName: string | null
  allowedActions: string[]
}
type Person = { id: number; name: string; memberType?: 'adult'|'child'|null; allowedActions?: string[] }
type AccessResponse = { members: AccessMember[]; availablePeople: Person[] }
type Permission = { action: string; label: string; adultOnly?: boolean }

const PERMISSIONS: Permission[] = [
  { action: 'calendar.view', label: 'View calendar' },
  { action: 'events.create', label: 'Create events' },
  { action: 'events.edit', label: 'Edit events' },
  { action: 'events.delete', label: 'Delete events' },
  { action: 'lists.view', label: 'View household lists' },
  { action: 'lists.addItems', label: 'Add items to shopping lists' },
  { action: 'lists.edit', label: 'Edit shopping lists' },
  { action: 'tasks.view', label: 'View tasks' },
  { action: 'tasks.completeAssigned', label: 'Complete assigned tasks' },
  { action: 'tasks.manage', label: 'Manage family tasks' },
  { action: 'recipes.view', label: 'View meals and recipes' },
  { action: 'recipes.edit', label: 'Edit recipes' },
  { action: 'settings.manage', label: 'Manage routine settings', adultOnly: true },
  { action: 'members.invite', label: 'Invite members', adultOnly: true },
]

function canConfigure(memberType: MemberType, permission: Permission, adultCoAdmin=false): boolean {
  if(adultCoAdmin && memberType !== 'child') return false
  if (permission.action === 'lists.addItems') return memberType === 'child'
  return memberType === 'adult' || (memberType === 'child' && !permission.adultOnly)
}

function validResponse(value: unknown): value is AccessResponse {
  if (!value || typeof value !== 'object') return false
  const payload = value as Record<string, unknown>
  if (!Array.isArray(payload.members) || !Array.isArray(payload.availablePeople)) return false
  return payload.members.every((item: unknown) => {
    if (!item || typeof item !== 'object') return false
    const m = item as Record<string, unknown>
    return Number.isSafeInteger(m.userId) && (m.userId as number) > 0 &&
      typeof m.username === 'string' && typeof m.displayName === 'string' &&
      (m.memberType === null || ['owner', 'adult', 'child'].includes(String(m.memberType))) &&
      (m.linkedPersonId === null || Number.isSafeInteger(m.linkedPersonId)) &&
      (m.linkedPersonName === null || typeof m.linkedPersonName === 'string') &&
      Array.isArray(m.allowedActions) && m.allowedActions.every(a => typeof a === 'string')
  }) && payload.availablePeople.every((item: unknown) => {
    if (!item || typeof item !== 'object') return false
    const p = item as Record<string, unknown>
    return Number.isSafeInteger(p.id) && (p.id as number) > 0 && typeof p.name === 'string'
  })
}

async function requestJson(path: string, init: RequestInit = {}): Promise<unknown> {
  const response = await fetch(path, {
    ...init, credentials: 'same-origin', cache: 'no-store',
    headers: {
      ...(init.method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const error = payload && typeof payload === 'object' && 'error' in payload &&
      typeof payload.error === 'string'
      ? payload.error : 'The family account change could not be saved.'
    throw Object.assign(new Error(error), { status: response.status })
  }
  return payload
}

type PermissionDraft = { action: string; enabled: boolean }

/**
 * Existing account/People information is displayed only on a private
 * authenticated household gateway. A 404 means the public legacy calendar
 * does not yet support this safe Owner management experience: stay hidden.
 * This page NEVER grants authority itself; the server checks the identity,
 * household membership, Owner password and requested action on each write.
 */
export default function FamilyMemberAccessSettings({settingsToken,onPeopleChanged,onDirectory,adultCoAdmin=false,canEditOwnerLink=true}: {
  settingsToken?:string
  onPeopleChanged?:()=>void
  onDirectory?:(members:AccessMember[])=>void
  adultCoAdmin?:boolean
  canEditOwnerLink?:boolean
} = {}) {
  const settingsHeaders=useCallback(() => settingsToken ? {'x-family-settings-visit':settingsToken} : undefined,[settingsToken])
  const [state, setState] = useState<'loading' | 'ready' | 'hidden' | 'error'>('loading')
  const [data, setData] = useState<AccessResponse | null>(null)
  const [ownerPassword, setOwnerPassword] = useState('')
  const [roleDrafts, setRoleDrafts] = useState<Record<number, string>>({})
  const [personDrafts, setPersonDrafts] = useState<Record<number, string>>({})
  const [permissionDrafts, setPermissionDrafts] = useState<Record<number, PermissionDraft>>({})
  const [names, setNames] = useState<Record<number,string>>({})
  const [busyId, setBusyId] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [profileActions,setProfileActions]=useState<Record<number,string>>({})

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const result = await requestJson('/api/households/member-access', { signal,headers:settingsHeaders() })
      if (signal?.aborted) return
      if (!validResponse(result)) throw new Error('The household member response was invalid.')
      setData(result)
      onDirectory?.(result.members)
      setNames(Object.fromEntries(result.members.map(m => [m.userId, m.displayName])))
      setRoleDrafts(Object.fromEntries(result.members.map(m => [m.userId, m.memberType ?? ''])))
      setPersonDrafts(Object.fromEntries(result.members.map(m => [
        m.userId, m.linkedPersonId !== null ? String(m.linkedPersonId)
          : settingsToken && m.memberType === null ? 'new' : '',
      ])))
      setPermissionDrafts(Object.fromEntries(result.members.flatMap(member => {
        const first = PERMISSIONS.find(p => canConfigure(member.memberType, p, adultCoAdmin))
        return first ? [[member.userId, {
          action: first.action, enabled: member.allowedActions.includes(first.action),
        }]] : []
      })))
      setState('ready')
    } catch (problem) {
      if (signal?.aborted) return
      if (problem && typeof problem === 'object' && 'status' in problem && problem.status === 404) {
        setState('hidden')
      } else {
        setState('error')
        setError(problem instanceof Error ? problem.message : 'Member access is unavailable.')
      }
    }
  }, [settingsHeaders, settingsToken, onDirectory, adultCoAdmin])

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load])

  async function save(member: AccessMember, kind: 'type' | 'permission') {
    if (busyId !== null) return
    if (!settingsToken && !ownerPassword) {
      setError('Enter your Owner account password before saving changes.')
      return
    }
    let body: Record<string, unknown> = settingsToken ? {} : { ownerPassword }
    if (kind === 'type') {
      const memberType = roleDrafts[member.userId]
      if (memberType !== 'adult' && memberType !== 'child') return
      body = { ...body, memberType }
    } else {
      const permission = permissionDrafts[member.userId]
      if (!permission || (adultCoAdmin && member.memberType!=='child')) return
      body = { ...body, action: permission.action, enabled: permission.enabled }
    }
    setBusyId(member.userId)
    setError('')
    setNotice('')
    try {
      await requestJson('/api/households/members/' + encodeURIComponent(String(member.userId)) +
        '/' + kind, { method: 'POST', body: JSON.stringify(body),headers:settingsHeaders() })
      setOwnerPassword('')
      await load()
      setNotice('Account setting saved for ' + member.displayName + '.')
      if(kind==='type')window.dispatchEvent(new Event('family-calendar:personal-identity-changed'))
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not save member setting.')
    } finally {
      setBusyId(null)
    }
  }

  async function saveProfile(person:Person,body:Record<string,unknown>){
    if(!settingsToken||busyId!==null)return
    setBusyId(-person.id);setError('');setNotice('')
    try{
      await requestJson('/api/households/people/'+person.id+'/role',{method:'POST',headers:settingsHeaders(),body:JSON.stringify(body)})
      await load()
      setNotice('Role settings saved for '+person.name+'.')
    }catch(problem){setError(problem instanceof Error?problem.message:'Could not save profile role.')}
    finally{setBusyId(null)}
  }
  async function saveLink(member:AccessMember) {
    if (busyId !== null || !data || (member.memberType==='owner' && !canEditOwnerLink)) return
    const id = member.userId
    const selection = personDrafts[id]
    const profile = data.availablePeople.find(row => String(row.id) === selection)
    const create = selection === 'new'
    const first = member.memberType === null
    const role = roleDrafts[id]
    if (first && (!settingsToken || !selection || !['adult','child'].includes(role))) return
    if (!settingsToken && !ownerPassword) return setError('Enter your Owner account password.')
    const name = names[id]?.trim()
    if (create && (!settingsToken || !name || name.length > 50)) return setError('Choose a profile name up to 50 characters.')
    if (selection && !create && !profile) return
    const preset = member.memberType === 'owner' ? null : profile?.memberType ?? null
    if (first && preset && preset !== role) return setError('Choose the same role as the saved profile.')
    const destination = create ? 'Create “'+name+'” and link it to ' : profile ? 'Link “'+profile.name+'” to ' : 'Unlink the profile from '
    const warning = preset ? ' This applies the saved '+preset+' role and replaces account permissions with the profile settings.' : ''
    if (!window.confirm(destination+'@'+member.username+(first ? ' as '+role : '')+'?'+warning)) return
    setBusyId(id)
    setError('')
    setNotice('')
    let created = false
    try {
      let personId = profile?.id ?? null
      if (create) {
        const form = new FormData()
        form.set('name',name)
        form.set('color','#64748b')
        const response = await fetch('/api/people',{method:'POST',credentials:'same-origin',cache:'no-store',body:form})
        const person = await response.json()
        if (!response.ok || !Number.isSafeInteger(person.id)) throw new Error(person.error || 'Could not create the profile.')
        personId = person.id
        created = true
      }
      await requestJson('/api/households/members/'+id+'/person', {
        method:'POST',headers:settingsHeaders(),
        body:JSON.stringify({personId, expectedPersonId:member.linkedPersonId, expectedPreset:preset,
          ...(first ? {initialRole:role} : {}), ...(!settingsToken ? {ownerPassword} : {})}),
      })
      setOwnerPassword('')
      await load()
      setNotice('Profile setting saved for @'+member.username+'.')
      window.dispatchEvent(new Event('family-calendar:personal-identity-changed'))
    } catch (problem) {
      await load()
      setError(created ? 'Profile created. Check the current link before retrying. Choose the existing profile if it is still unlinked.'
        : problem instanceof Error ? problem.message : 'Could not save the profile link.')
    } finally {
      if (created) onPeopleChanged?.()
      setBusyId(null)
    }
  }

  if (state === 'hidden' || state === 'loading') return null
  if (state === 'error') return (
    <div className="household-settings-card" role="status">
      <h2>Family account permissions</h2>
      <p>{error}</p>
      <button type="button" className="household-settings-primary"
        onClick={() => { setError(''); setState('loading'); void load() }}>Retry</button>
    </div>
  )
  if (!data) return null

  return (
    <div className="household-settings-card family-member-access" aria-label="Family member account permissions">
      <h2>People roles and permissions</h2>
      <p>{settingsToken?'Household settings are unlocked for this visit.':'Only your Owner account can change these settings. Your password is checked for each saved change.'} Personal phones do not need a four-digit Calendar PIN.</p>
      {!settingsToken && <label className="family-member-access-password">
        Owner account password
        <input type="password" autoComplete="current-password" value={ownerPassword}
          onChange={event => setOwnerPassword(event.target.value)}
          placeholder="Required to save changes" maxLength={200} />
      </label>}
      {!settingsToken && <SharedHomePinSettings ownerPassword={ownerPassword}
        clearOwnerPassword={() => setOwnerPassword('')} />}
      {settingsToken && <div>
        {adultCoAdmin && <p>Adults have full household access. Configure individual permissions only for Child accounts.</p>}
        <p>Choose a role and a calendar profile for each new login. Profiles can also be used without a login. Selecting an avatar never changes account permissions.</p>
        {data.availablePeople.some(person => !data.members.some(m => m.linkedPersonId === person.id)) &&
          <h3>Profiles without a login</h3>}
        {data.availablePeople.filter(person=>!data.members.some(member=>member.linkedPersonId===person.id)).map(person=>{
          const kind=person.memberType??null
          const choices=PERMISSIONS.filter(permission=>canConfigure(kind,permission,adultCoAdmin))
          const selected=choices.find(permission=>permission.action===profileActions[person.id])??choices[0]
          return <section className="family-member-access-member" key={person.id} aria-label={'Profile role for '+person.name}>
            <div className="family-member-access-heading"><strong>{person.name}</strong><span>No login · {kind??'Not configured'}</span></div>
            <div className="family-member-access-field">
              <label htmlFor={'profile-role-'+person.id}>Role</label>
              <select id={'profile-role-'+person.id} value={kind??''} disabled={busyId!==null} onChange={event=>void saveProfile(person,{memberType:event.target.value||null})}>
                <option value="">Not configured</option><option value="adult">Adult</option><option value="child">Child</option>
              </select>
            </div>
            {selected&&<div className="family-member-access-field">
              <label htmlFor={'profile-permission-'+person.id}>Permission</label>
              <select id={'profile-permission-'+person.id} value={selected.action} disabled={busyId!==null} onChange={event=>setProfileActions(previous=>({...previous,[person.id]:event.target.value}))}>
                {choices.map(permission=><option key={permission.action} value={permission.action}>{permission.label}</option>)}
              </select>
              <select aria-label={'Permission for '+person.name} value={person.allowedActions?.includes(selected.action)?'allow':'restrict'} disabled={busyId!==null} onChange={event=>void saveProfile(person,{action:selected.action,enabled:event.target.value==='allow'})}><option value="allow">Allow</option><option value="restrict">Restrict</option></select>
            </div>}
          </section>
        })}
        <h3>Linked and invited accounts</h3>
      </div>}
      {data.members.map(member => {
        const kind = member.memberType
        const chosen = permissionDrafts[member.userId]
        const configured = PERMISSIONS.filter(permission => canConfigure(kind, permission, adultCoAdmin))
        const role = roleDrafts[member.userId] ?? ''
        const person = personDrafts[member.userId] ?? ''
        const isBusy = busyId !== null
        const setup = !!settingsToken && kind === null
        const selected = data.availablePeople.find(p => String(p.id) === person)
        const name = names[member.userId]?.trim() ?? ''
        const duplicate = person === 'new' && data.availablePeople.some(p =>
          p.name.trim().normalize().toLowerCase() === name.normalize().toLowerCase())
        const conflict = setup && selected?.memberType && selected.memberType !== role
        const unchanged = person === (member.linkedPersonId === null ? '' : String(member.linkedPersonId))
        return (
          <section className="family-member-access-member" key={member.userId} id={"account-profile-"+member.userId}
            aria-label={'Account settings for ' + member.displayName}>
            <div className="family-member-access-heading">
              <strong>{member.displayName}</strong>
              <span>@{member.username} · {kind ?? 'Not configured'}</span>
            </div>
            <div className="account-profile-status">
              {member.linkedPersonName ? 'Calendar profile · '+member.linkedPersonName : 'No calendar profile linked'}
            </div>
            {kind !== 'owner' && (
              <div className="family-member-access-field">
                <label htmlFor={'family-member-role-' + member.userId}>Account type</label>
                <select id={'family-member-role-' + member.userId}
                  value={role} disabled={isBusy}
                  onChange={event => setRoleDrafts(previous => ({
                    ...previous, [member.userId]: event.target.value,
                  }))}>
                  <option value="" disabled>Choose Adult or Child</option>
                  <option value="adult">Adult</option>
                  <option value="child">Child</option>
                </select>
                {!setup && <button type="button" disabled={isBusy || !role || role === kind}
                  onClick={() => void save(member, 'type')}>Save type</button>}
              </div>
            )}
            {kind==='owner'&&!canEditOwnerLink?<p>The Owner controls their own linked profile.</p>:<div className="family-member-access-field">
              <label htmlFor={'family-member-person-' + member.userId}>Linked Person</label>
              <select id={'family-member-person-' + member.userId}
                value={person} disabled={isBusy || (!setup && kind === null)}
                onChange={event => setPersonDrafts(previous => ({
                  ...previous, [member.userId]: event.target.value,
                }))}>
                {!setup && <option value="">Not linked</option>}
                {settingsToken && <option value="new">Create a new profile</option>}
                {data.availablePeople.map(profile => {
                  const linked = data.members.find(other => other.linkedPersonId === profile.id)
                  return <option key={profile.id} value={profile.id}
                    disabled={!!linked && linked.userId !== member.userId}>
                    {profile.name}{linked ? ' · @'+linked.username : profile.memberType ? ' · '+profile.memberType : ''}
                  </option>
                })}
              </select>
              {person === 'new' && <>
                <label htmlFor={'new-person-'+member.userId}>Profile name</label>
                <input id={'new-person-'+member.userId} maxLength={50} value={names[member.userId] ?? ''}
                  disabled={isBusy} onChange={event => setNames({...names,[member.userId]:event.target.value})}/>
                {duplicate && <small>This name already exists. Select the existing profile or choose a different name.</small>}
              </>}
              {conflict && role && <small>This profile is set to {selected?.memberType}. Match the role or choose another profile.</small>}
              <button type="button" disabled={isBusy || unchanged || (setup && (!role || !!conflict)) ||
                  (person === 'new' && (!name || name.length > 50 || duplicate))}
                onClick={() => void saveLink(member)}>
                {setup ? 'Finish setup' : person === 'new' ? 'Create linked profile' : person ? 'Save Person' : 'Unlink profile'}
              </button>
            </div>}
            {adultCoAdmin&&kind==='adult'&&<p>Full household access</p>}
            {(kind === 'adult' || kind === 'child') && chosen && configured.length>0 && (
              <div className="family-member-access-field">
                <label htmlFor={'family-member-action-' + member.userId}>Permission</label>
                <select id={'family-member-action-' + member.userId} disabled={isBusy}
                  value={chosen.action}
                  onChange={event => setPermissionDrafts(previous => ({
                    ...previous,
                    [member.userId]: {
                      action: event.target.value,
                      enabled: member.allowedActions.includes(event.target.value),
                    },
                  }))}>
                  {configured.map(permission => (
                    <option key={permission.action} value={permission.action}>
                      {permission.label}
                    </option>
                  ))}
                </select>
                <select disabled={isBusy} aria-label={'Permission setting for ' + member.displayName}
                  value={chosen.enabled ? 'allowed' : 'blocked'}
                  onChange={event => setPermissionDrafts(previous => ({
                    ...previous, [member.userId]: { ...chosen, enabled: event.target.value === 'allowed' },
                  }))}>
                  <option value="allowed">Allow</option>
                  <option value="blocked">Restrict</option>
                </select>
                <button type="button" disabled={isBusy ||
                    member.allowedActions.includes(chosen.action) === chosen.enabled}
                  onClick={() => void save(member, 'permission')}>Save permission</button>
              </div>
            )}
          </section>
        )
      })}
      {error && <p role="alert" className="household-settings-message is-error">{error}</p>}
      {notice && <p role="status" className="household-settings-message">{notice}</p>}
    </div>
  )
}
