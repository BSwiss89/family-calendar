import { getHouseholdAdministrator } from './household-memberships.mjs'
// Central-identity-only revocation. Never delete logins, People, calendar data,
// uploads, or access belonging to another household.
export function revokeHouseholdMemberAccess(identityDatabase, {
  householdId, serverVerifiedOwnerUserId, targetUserId, adultCoAdmin=false,
}) {
  if (typeof householdId !== 'string' ||
      !/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(householdId) ||
      !Number.isSafeInteger(serverVerifiedOwnerUserId) ||
      serverVerifiedOwnerUserId < 1) {
    throw new Error('Active household owner permission required.')
  }
  if (!Number.isSafeInteger(targetUserId) || targetUserId < 1) {
    throw new Error('Invalid member.')
  }
  identityDatabase.exec('BEGIN IMMEDIATE')
  try {
    const owner = getHouseholdAdministrator(identityDatabase,householdId,serverVerifiedOwnerUserId,{adultCoAdmin})
    if (!owner) throw new Error('Active household owner permission required.')

    // Scope the update to the specific household and an active person member.
    // Owners/hubs cannot be removed through this endpoint.
    const removed = identityDatabase.prepare(`
      UPDATE household_memberships SET disabled = 1
      WHERE household_id = ? AND user_id = ? AND role = 'member' AND disabled = 0
        AND user_id IN (SELECT id FROM family_users
          WHERE account_kind = 'person' AND disabled = 0)
    `).run(owner.householdKey, targetUserId).changes === 1
    identityDatabase.exec('COMMIT')
    return removed
  } catch (error) {
    identityDatabase.exec('ROLLBACK')
    throw error
  }
}
