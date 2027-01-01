import {useEffect,useRef,useState} from 'react'
import {normalizePersonPhoto} from './normalizePersonPhoto'

const DB_NAME='family-calendar-home-collage-v1',STORE='household-photos',MAX_PHOTOS=6
// A household key comes only from the currently verified personal account,
// not a selected device avatar, UI input or previous session.
export function collageHouseholdKey(accountKey:string|undefined):string|null{
  const match=accountKey?.match(/^family-calendar\.profile\.v1\.([a-z0-9-]{3,40})\.[a-z0-9._-]{3,40}$/)
  return match&&match[1]!=='legacy'?match[1]:null
}
function openCollageDB():Promise<IDBDatabase>{
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(DB_NAME,1)
    req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains(STORE))req.result.createObjectStore(STORE)}
    req.onsuccess=()=>resolve(req.result)
    req.onerror=()=>reject(req.error??new Error('Photo storage unavailable'))
  })
}
async function loadPhotos(scope:string):Promise<Blob[]>{
  const db=await openCollageDB()
  try{return await new Promise<Blob[]>((resolve,reject)=>{
    const req=db.transaction(STORE,'readonly').objectStore(STORE).get(scope)
    req.onsuccess=()=>resolve(Array.isArray(req.result)?req.result.filter((blob:unknown):blob is Blob=>blob instanceof Blob&&['image/webp','image/jpeg'].includes(blob.type)).slice(0,MAX_PHOTOS):[])
    req.onerror=()=>reject(req.error)
  })}finally{db.close()}
}
async function savePhotos(scope:string,photos:Blob[]):Promise<void>{
  const db=await openCollageDB()
  try{await new Promise<void>((resolve,reject)=>{
    const tx=db.transaction(STORE,'readwrite')
    if(photos.length)tx.objectStore(STORE).put(photos,scope);else tx.objectStore(STORE).delete(scope)
    tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error)
  })}finally{db.close()}
}
export default function HomePhotoCollage({scope,canManage}:{scope:string|null;canManage:boolean}){
  const [photos,setPhotos]=useState<Blob[]>([]),[urls,setUrls]=useState<string[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const input=useRef<HTMLInputElement>(null)
  const activeScope=useRef(scope)
  activeScope.current=scope
  useEffect(()=>{
    let active=true;setPhotos([]);setError('')
    if(scope)void loadPhotos(scope).then(value=>{if(active)setPhotos(value)}).catch(()=>{if(active)setError('Photo storage is unavailable on this device.')})
    return()=>{active=false}
  },[scope])
  useEffect(()=>{
    const next=photos.map(photo=>URL.createObjectURL(photo));setUrls(next)
    return()=>next.forEach(url=>URL.revokeObjectURL(url))
  },[photos])
  async function choose(files:FileList|null){
    if(!scope||!canManage||!files?.length||busy)return
    const currentScope=scope
    setBusy(true);setError('')
    try{
      const selected=Array.from(files)
      if(selected.length>MAX_PHOTOS||selected.some(file=>!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size<=0||file.size>20*1024*1024))
        throw new Error('Choose up to six JPG, PNG or WebP photos, each under 20 MB.')
      // Re-encode only the selected pictures; removes original embedded metadata.
      const next=await Promise.all(selected.map(normalizePersonPhoto))
      if(activeScope.current!==currentScope)return
      await savePhotos(currentScope,next)
      if(activeScope.current===currentScope)setPhotos(next)
    }catch(e){if(activeScope.current===currentScope)setError(e instanceof Error?e.message:'Could not save photos.')}
    finally{if(activeScope.current===currentScope)setBusy(false)}
  }
  async function clear(){
    if(!scope||!canManage||busy)return
    setBusy(true);setError('')
    try{await savePhotos(scope,[]);if(activeScope.current===scope)setPhotos([])}
    catch{setError('Could not clear stored photos.')}
    finally{setBusy(false)}
  }
  return <>
    <div className="home-widget-heading"><span>Photo Collage</span>{scope&&canManage&&<div className="home-photo-actions">
      <button type="button" className="home-widget-link" disabled={busy} onClick={()=>input.current?.click()}>{busy?'Saving…':photos.length?'Replace':'Add Photos'}</button>
      {!!photos.length&&<button type="button" className="home-widget-link" disabled={busy} onClick={()=>void clear()}>Remove Photos</button>}
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden aria-label="Choose collage photos"
        onChange={event=>{void choose(event.currentTarget.files);event.currentTarget.value=''}}/>
    </div>}</div>
    {error&&<p className="home-widget-empty" role="alert">{error}</p>}
    {urls.length?<div className="home-photo-collage" data-photo-count={urls.length}>{urls.map((url,i)=><img key={url} src={url} alt={`Collage photo ${i+1}`} draggable={false}/>)}</div>:
      <div className="home-widget-empty">{!scope?'Sign in to a family account to use the collage.':canManage?'Choose up to six family photos. They stay on this device for this household.':'No family photos have been added on this device.'}</div>}
  </>
}
