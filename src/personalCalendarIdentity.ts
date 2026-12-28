import { profileStorageKey } from './householdProfileSelection.mjs'

/** Identity from one authenticated gateway response, never device storage or an avatar. */
export type PersonalCalendarIdentity = {
  memberType: 'owner' | 'adult' | 'child'
  allowedActions: string[]
  choresEnabled?: boolean
  linkedPersonId: number | null
  linkedPersonName: string | null
  displayName: string
  username: string
  accountKey: string
}

export function parsePersonalCalendarIdentity(value: unknown): PersonalCalendarIdentity | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  if (v.memberType !== 'owner' && v.memberType !== 'adult' && v.memberType !== 'child') return null
  if (!Array.isArray(v.allowedActions) || !v.allowedActions.every(a => typeof a === 'string')) return null
  if (v.linkedPersonId !== null &&
      (typeof v.linkedPersonId !== 'number' || !Number.isSafeInteger(v.linkedPersonId) || v.linkedPersonId < 1)) return null
  if (v.linkedPersonId === null ? v.linkedPersonName !== null :
      typeof v.linkedPersonName !== 'string' || !v.linkedPersonName.trim()) return null
  if (typeof v.displayName !== 'string' || !v.displayName.trim() ||
      typeof v.username !== 'string' || typeof v.householdId !== 'string' ||
      !/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(v.householdId)) return null
  const accountKey = profileStorageKey(v.username, v.householdId)
  if (!accountKey) return null
  return {
    memberType: v.memberType, allowedActions: v.allowedActions, ...(v.choresEnabled===true?{choresEnabled:true}:{}),
    linkedPersonId: v.linkedPersonId as number | null,
    linkedPersonName: v.linkedPersonName as string | null,
    displayName: v.displayName, username: v.username, accountKey,
  }
}
