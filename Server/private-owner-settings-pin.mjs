import {hashFamilyPassword,verifyFamilyPassword} from './family-auth.mjs'

// Separate from shared-device actor authentication. A PIN never grants a login.
export function createOwnerSettingsPinTables(db){
 db.exec(`CREATE TABLE IF NOT EXISTS private_owner_settings_pin (
   household_id TEXT PRIMARY KEY REFERENCES household_registry(storage_id) ON DELETE CASCADE,
   pin_hash TEXT NOT NULL,
   failure_count INTEGER NOT NULL DEFAULT 0,
   window_started INTEGER NOT NULL DEFAULT 0
 ) STRICT`)
}
export function ownerSettingsPinEnabled(db,householdId){
 return Boolean(db.prepare('SELECT 1 FROM private_owner_settings_pin WHERE household_id=?').get(householdId))
}
export function setOwnerSettingsPin(db,householdId,pin){
 if(pin===null){db.prepare('DELETE FROM private_owner_settings_pin WHERE household_id=?').run(householdId);return}
 if(typeof pin!=='string'||!/^\d{4}$/.test(pin))throw Error('Choose exactly four digits.')
 const hash=hashFamilyPassword('settings-pin:'+pin)
 db.prepare(`INSERT INTO private_owner_settings_pin(household_id,pin_hash) VALUES(?,?)
 ON CONFLICT(household_id) DO UPDATE SET pin_hash=excluded.pin_hash,failure_count=0,window_started=0`).run(householdId,hash)
}
export async function verifyOwnerSettingsPin(db,householdId,pin,now=Date.now()){
 const row=db.prepare('SELECT * FROM private_owner_settings_pin WHERE household_id=?').get(householdId)
 if(!row)return {status:'denied'}
 const started=now-row.window_started>=900000?now:row.window_started
 const count=started===row.window_started?row.failure_count:0
 if(count>=5)return {status:'limited',retryAfter:Math.max(1,Math.ceil((started+900000-now)/1000))}
 db.prepare('UPDATE private_owner_settings_pin SET failure_count=?,window_started=? WHERE household_id=?').run(count+1,started,householdId)
 if(typeof pin!=='string'||!/^\d{4}$/.test(pin))return {status:'denied'}
 const verified=await verifyFamilyPassword('settings-pin:'+pin,row.pin_hash)
 const current=db.prepare('SELECT pin_hash FROM private_owner_settings_pin WHERE household_id=?').get(householdId)
 if(!verified||current?.pin_hash!==row.pin_hash)return {status:'denied'}
 db.prepare('UPDATE private_owner_settings_pin SET failure_count=0,window_started=0 WHERE household_id=? AND pin_hash=?').run(householdId,row.pin_hash)
 return {status:'verified'}
}
