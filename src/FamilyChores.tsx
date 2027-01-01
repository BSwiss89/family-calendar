import { useEffect, useRef, useState, type FormEvent, type CSSProperties, type PointerEvent } from 'react'
import CalendarPersonFilterAvatar from './CalendarPersonFilterAvatar'
import { toggleCalendarPersonFilterIds } from './calendarPersonFilter'
import './FamilyChores.css'

type Kind = 'chore' | 'routine'
type Repeat = 'once' | 'daily' | 'weekly' | 'monthly'
type Slot = 'morning' | 'afternoon' | 'evening'
type Profile = { id: number; name: string; color?: string; image?: string | null }
type Row = {
  seriesId: number; assignedPersonId: number; assignedName: string; assignedRetired: number
  title: string; notes: string; kind: Kind; startDate: string; endDate: string | null
  repeat: Repeat; weekdaysMask: number; dueTime: string | null; routineSlot: Slot | null
  stoppedFrom: string | null; date: string; completedAt: number | null; canComplete: boolean; canReopen: boolean
}
type Range = { startDate: string; endDate: string }
type ChoreData = { today: string; range: Range; canManage: boolean; people: Profile[]; rows: Row[] }
type Draft = {
  title: string; notes: string; assignedPersonIds: number[]; kind: Kind
  startDate: string; endDate: string; repeat: Repeat; weekdays: number[]
  dueTime: string; routineSlot: Slot
}
type Editor = { mode: 'create'; draft: Draft } | { mode: 'edit'; row: Row; title: string; notes: string }
  | { mode: 'future'; row: Row; fromDate: string; draft: Draft }
type Props = {
  permissionKey: string; linkedPersonId: number | null; canManage: boolean; canComplete: boolean
  createRequested: boolean; onCreateConsumed: () => void
}
const API = '/api/family-chores'
const dayNames = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat']
const civil = (key: string) => new Date(key + 'T00:00:00Z')
function shift(key: string, days: number) {
  const d = civil(key); d.setUTCDate(d.getUTCDate()+days)
  return d.toISOString().slice(0,10)
}
function rangeFor(date: string, view: 'day'|'week'): Range {
  const startDate=view==='day'?date:shift(date,-civil(date).getUTCDay())
  return {startDate,endDate:view==='day'?startDate:shift(startDate,6)}
}
const dateText = (date: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(undefined,{...options,timeZone:'UTC'}).format(civil(date))
function timeText(value:string) {
  const [hour,minute] = value.split(':').map(Number)
  return new Intl.DateTimeFormat(undefined,{hour:'numeric',minute:'2-digit',timeZone:'UTC'})
    .format(new Date(Date.UTC(2000,0,1,hour,minute)))
}
function validDate(value: unknown): value is string {
  return typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    value>='1900-01-01' && value<='9999-12-31' && Number.isFinite(civil(value).getTime()) &&
    civil(value).toISOString().slice(0,10)===value
}
function readData(value: unknown): ChoreData {
  const v=value as Partial<ChoreData> | null
  if(!v||!validDate(v.today)||!v.range||!validDate(v.range.startDate)||!validDate(v.range.endDate)||
     typeof v.canManage!=='boolean'||!Array.isArray(v.people)||!Array.isArray(v.rows)||
     !v.people.every(p=>Number.isSafeInteger(p.id)&&typeof p.name==='string'&&(p.image===undefined||p.image===null||typeof p.image==='string'))||
     !v.rows.every(r=>Number.isSafeInteger(r.seriesId)&&Number.isSafeInteger(r.assignedPersonId)&&
       typeof r.title==='string'&&typeof r.assignedName==='string'&&typeof r.notes==='string'&&
       validDate(r.date)&&['chore','routine'].includes(r.kind)&&typeof r.canComplete==='boolean'&&typeof r.canReopen==='boolean')) {
    throw new Error('Task service returned an invalid response.')
  }
  return v as ChoreData
}
async function checkedJson(response: Response): Promise<unknown> {
  if(response.status===401){window.location.assign('/login');throw new Error('Sign in again to continue.')}
  const value=await response.json().catch(()=>null)
  if(!response.ok){
    if(response.status===403)window.dispatchEvent(new Event('family-calendar:personal-identity-changed'))
    throw new Error(typeof value?.error==='string'?value.error:'Task service unavailable. Refresh before retrying.')
  }
  return value
}
function emptyDraft(today:string): Draft {
  return {title:'',notes:'',assignedPersonIds:[],kind:'chore',startDate:today,endDate:'',
    repeat:'once',weekdays:[],dueTime:'',routineSlot:'morning'}
}
// Keep the existing weekly/monthly cadence as the initial new start date.
// The selected cutoff may itself be between scheduled occurrences.
function nextFutureOccurrence(row:Row, fromDate:string):string|null {
  if(row.repeat==='once'||row.stoppedFrom||row.assignedRetired)return null
  let date=fromDate<row.startDate?row.startDate:fromDate
  for(let n=0;n<=62&&validDate(date)&&(!row.endDate||date<=row.endDate);n++,date=shift(date,1)){
    if(row.repeat==='daily'||(row.repeat==='weekly'&&Boolean(row.weekdaysMask&(1<<civil(date).getUTCDay())))||
       (row.repeat==='monthly'&&date.slice(8)===row.startDate.slice(8)))return date
  }
  return null
}
function safeColor(color?:string){return typeof color==='string'&&/^#[0-9a-f]{6}$/i.test(color)?color:'#6b7c98'}
function avatarStyle(color?:string): CSSProperties {
  return {'--chore-person-color':safeColor(color)} as CSSProperties
}
function repeatText(row:Row) {
  if(row.repeat==='weekly')return dayNames.filter((_,i)=>Boolean(row.weekdaysMask&(1<<i))).join(', ')
  return row.repeat==='once'?'One time':row.repeat==='daily'?'Daily':'Monthly'
}

export default function FamilyChores({permissionKey,linkedPersonId,canManage,canComplete,createRequested,onCreateConsumed}:Props) {
  const [view,setView]=useState<'day'|'week'>('day')
  const [mobile,setMobile]=useState(()=>window.matchMedia('(max-width: 760px)').matches)
  // null means use the linked profile (or first family member) as the
  // initial phone filter; an explicit [] means All, as on Calendar.
  const [peopleFilter,setPeopleFilter]=useState<{key:string;ids:number[]}|null>(null)
  const pageRef=useRef<HTMLElement>(null)
  const swipeRef=useRef<{id:number;x:number;y:number;horizontal:boolean}|null>(null)
  const suppressSwipeClick=useRef(false)
  const [anchor,setAnchor]=useState<string|null>(null)
  const [revision,setRevision]=useState(0)
  const [snapshot,setSnapshot]=useState<{key:string;data:ChoreData}|null>(null)
  const [loading,setLoading]=useState(true)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [actionError,setActionError]=useState('')
  const [editor,setEditor]=useState<Editor|null>(null)
  const [editorError,setEditorError]=useState('')
  const [openOptions,setOpenOptions]=useState<string|null>(null)
  const mounted=useRef(true)
  const editorRef=useRef<HTMLFormElement>(null)
  const dialogRef=useRef<HTMLDialogElement>(null)
  const backdropPress=useRef(false)
  const range=anchor?rangeFor(anchor,view):null
  const route=range?API+'?startDate='+range.startDate+'&endDate='+range.endDate:API
  const requestKey=permissionKey+'|'+route
  const data=snapshot?.key===requestKey?snapshot.data:null
  const mayManage=canManage&&data?.canManage===true
  const currentPeople=data?.people??[]
  const initialPerson=currentPeople.find(p=>p.id===linkedPersonId)??currentPeople[0]
  const selectedPersonIds=peopleFilter?.key===permissionKey
    ?peopleFilter.ids.filter(id=>currentPeople.some(p=>p.id===id))
    :initialPerson?[initialPerson.id]:[]
  const choosePeople=(ids:number[])=>{setPeopleFilter({key:permissionKey,ids});setOpenOptions(null)}

  useEffect(()=>{
    const page=pageRef.current
    if(!page)return
    // The root padding itself has auto touch-action so the native pill strip
    // can still pan horizontally. Cancel browser handling of a deliberate
    // page swipe there, but never cancel vertical scrolling or pill gestures.
    const guardPageSwipe=(event:TouchEvent)=>{
      const start=swipeRef.current
      if(!start||event.touches.length!==1||!event.cancelable)return
      const point=event.touches[0],dx=Math.abs(point.clientX-start.x),dy=Math.abs(point.clientY-start.y)
      if(dx>12&&dx>dy*1.4)event.preventDefault()
    }
    page.addEventListener('touchmove',guardPageSwipe,{passive:false})
    return()=>page.removeEventListener('touchmove',guardPageSwipe)
  },[])
  useEffect(()=>{
    const query=window.matchMedia('(max-width: 760px)')
    const change=()=>setMobile(query.matches)
    query.addEventListener('change',change)
    return()=>query.removeEventListener('change',change)
  },[])
  useEffect(()=>{
    mounted.current=true
    return()=>{mounted.current=false}
  },[])
  useEffect(()=>{
    const controller=new AbortController()
    setLoading(true)
    setError('')
    void fetch(route,{credentials:'same-origin',cache:'no-store',signal:controller.signal})
      .then(checkedJson).then(readData)
      .then(result=>{
        if(!controller.signal.aborted)setSnapshot({key:requestKey,data:result})
      }).catch(cause=>{
        if(!controller.signal.aborted){
          setSnapshot(null)
          setError(cause instanceof Error?cause.message:'Could not load chores.')
        }
      }).finally(()=>{if(!controller.signal.aborted)setLoading(false)})
    return()=>controller.abort()
  },[route,requestKey,revision])
  useEffect(()=>{
    const refresh=()=>{if(document.visibilityState==='visible')setRevision(n=>n+1)}
    window.addEventListener('focus',refresh)
    document.addEventListener('visibilitychange',refresh)
    return()=>{window.removeEventListener('focus',refresh);document.removeEventListener('visibilitychange',refresh)}
  },[])
  useEffect(()=>{
    if(!canManage){setEditor(null);setOpenOptions(null)}
  },[canManage])
  useEffect(()=>{
    if(!createRequested)return
    if(!canManage||editor||(!loading&&(!data||!mayManage))){onCreateConsumed();return}
    if(data&&mayManage&&!busy){
      setEditor({mode:'create',draft:emptyDraft(anchor??data.today)})
      setEditorError('')
      setOpenOptions(null)
      onCreateConsumed()
    }
  },[createRequested,canManage,data,mayManage,loading,busy,editor,anchor,onCreateConsumed])
  useEffect(()=>{
    const dialog=dialogRef.current
    if(editor&&mayManage&&dialog){
      // Native modal top layer: focus is trapped, the background is inert and
      // the editor is never inserted into the Chores board's layout.
      if(!dialog.open)dialog.showModal()
      editorRef.current?.querySelector<HTMLInputElement>('input[name="chore-title"]')?.focus({preventScroll:true})
      return()=>{if(dialog.open)dialog.close()}
    }
  // Only opening/switching editor mode: never steal focus as someone types.
  },[editor?.mode,mayManage])

  function openEdit(row:Row){
    if(!mayManage)return
    setEditor({mode:'edit',row,title:row.title,notes:row.notes});setEditorError('');setOpenOptions(null)
  }
  function openFuture(row:Row){
    if(!mayManage||!data)return
    const tomorrow=shift(data.today,1),fromDate=row.date>tomorrow?row.date:tomorrow
    const startDate=nextFutureOccurrence(row,fromDate)
    if(!startDate)return
    setEditor({mode:'future',row,fromDate,draft:{title:row.title,notes:row.notes,kind:row.kind,
      assignedPersonIds:[row.assignedPersonId],startDate,endDate:row.endDate??'',repeat:row.repeat,
      weekdays:dayNames.map((_,i)=>i).filter(i=>Boolean(row.weekdaysMask&(1<<i))),
      dueTime:row.dueTime??'',routineSlot:row.routineSlot??'morning'}})
    setEditorError('');setOpenOptions(null)
  }
  function closeEditor(){if(!busy){backdropPress.current=false;setEditor(null);setEditorError('')}}
  function outsideDialog(dialog:HTMLDialogElement,x:number,y:number){
    const rect=dialog.getBoundingClientRect()
    return x<rect.left||x>rect.right||y<rect.top||y>rect.bottom
  }
  function patchDraft(patch:Partial<Draft>){
    setEditor(current=>current&&current.mode!=='edit'?{...current,draft:{...current.draft,...patch}}:current)
  }
  function toggleAssignee(id:number){
    if(!editor||editor.mode==='edit')return
    const ids=editor.draft.assignedPersonIds
    patchDraft({assignedPersonIds:ids.includes(id)?ids.filter(n=>n!==id):[...ids,id]})
  }
  function changeView(next:'day'|'week'){
    if(view===next||!data)return
    setAnchor(anchor??data.today)
    setView(next)
    setOpenOptions(null)
  }
  function navigate(days:number){
    if(!data)return
    setAnchor(shift(anchor??data.today,days));setOpenOptions(null)
  }
  function swipeStart(event:PointerEvent<HTMLElement>){
    suppressSwipeClick.current=false
    if(!event.isPrimary||event.button!==0||!['touch','pen'].includes(event.pointerType))return
    swipeRef.current=null
    // The date gesture belongs to the page, except independently scrollable
    // People pills and the native modal. Taps on normal controls remain taps.
    if((event.target as HTMLElement).closest('.family-chore-people-pills, dialog'))return
    if(!data||busy||loading||editor)return
    swipeRef.current={id:event.pointerId,x:event.clientX,y:event.clientY,horizontal:false}
  }
  function swipeMove(event:PointerEvent<HTMLElement>){
    const start=swipeRef.current
    if(!start||start.id!==event.pointerId||start.horizontal)return
    const dx=Math.abs(event.clientX-start.x),dy=Math.abs(event.clientY-start.y)
    if(dy>12&&dy>=dx){swipeRef.current=null;return}
    if(dx>12&&dx>dy*1.4){
      start.horizontal=true
      // Capture only once a horizontal gesture is established. A normal
      // tap still reaches its task button, and vertical scrolling stays native.
      try{event.currentTarget.setPointerCapture(event.pointerId)}catch{}
    }
  }
  function swipeEnd(event:PointerEvent<HTMLElement>,cancelled=false){
    const start=swipeRef.current
    if(!start||start.id!==event.pointerId)return
    swipeRef.current=null
    if(cancelled)return
    const dx=event.clientX-start.x,dy=Math.abs(event.clientY-start.y)
    if(start.horizontal||Math.abs(dx)>dy*1.4&&Math.abs(dx)>12)suppressSwipeClick.current=true
    if(Math.abs(dx)>=55&&Math.abs(dx)>dy*1.4&&!busy&&!loading&&!editor){
      navigate((dx<0?1:-1)*(view==='day'?1:7))
    }
  }
  async function mutate(path:string,body:object,fromEditor=false) {
    if(busy||loading)return
    setBusy(true);setError('');setActionError('');setEditorError('')
    try{
      const result=await fetch(API+path,{method:'POST',credentials:'same-origin',cache:'no-store',
        headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
      await checkedJson(result)
      if(!mounted.current)return
      if(fromEditor){
        if(editor&&editor.mode!=='edit')setAnchor(editor.draft.startDate)
        setEditor(null)
      }
      setOpenOptions(null)
      // Don't render actionable stale completion state while refreshing.
      setSnapshot(null);setRevision(n=>n+1)
    }catch(cause){
      if(!mounted.current)return
      const message=cause instanceof Error?cause.message:'Could not save task. Refresh before retrying.'
      if(fromEditor)setEditorError(message)
      else{setActionError(message);setSnapshot(null);setRevision(n=>n+1)}
    }finally{if(mounted.current)setBusy(false)}
  }
  function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(!mayManage||!editor)return
    if(editor.mode==='edit'){
      void mutate('/edit',{seriesId:editor.row.seriesId,title:editor.title,notes:editor.notes},true);return
    }
    const d=editor.draft
    if(!d.assignedPersonIds.length){setEditorError('Choose at least one family member.');return}
    if(d.repeat!=='once'&&d.endDate&&d.endDate<d.startDate){setEditorError('End date must follow the start date.');return}
    const draft={title:d.title,notes:d.notes,assignedPersonIds:d.assignedPersonIds,kind:d.kind,
      startDate:d.startDate,endDate:d.repeat==='once'?null:d.endDate||null,repeat:d.repeat,
      weekdays:d.repeat==='weekly'?d.weekdays:[],dueTime:d.kind==='chore'?d.dueTime||null:null,
      routineSlot:d.kind==='routine'?d.routineSlot:null}
    if(editor.mode==='future'){
      if(!data||!validDate(editor.fromDate)||editor.fromDate<=data.today||d.startDate<editor.fromDate){
        setEditorError('Choose a change date after today and a new start on or after that date.');return
      }
      void mutate('/edit-future',{seriesId:editor.row.seriesId,fromDate:editor.fromDate,draft},true)
    }else void mutate('',draft,true)
  }

  const visibleRange=data?.range??range
  const caption=visibleRange?(view==='day'?dateText(visibleRange.startDate,{weekday:'long',month:'long',day:'numeric'}):
    dateText(visibleRange.startDate,{month:'short',day:'numeric'})+' – '+dateText(visibleRange.endDate,{month:'short',day:'numeric'})):''
  // Include retired profiles only for their retained completed history.
  const groups=data?[
    ...data.people
      .map(p=>({...p,retired:false,rows:data.rows.filter(r=>r.assignedPersonId===p.id&&!r.assignedRetired)})),
    ...Array.from(new Map(data.rows.filter(r=>r.assignedRetired).map(r=>[r.seriesId,r])).values()).map(r=>({
      id:r.assignedPersonId,name:r.assignedName,color:undefined,retired:true,rows:data.rows.filter(x=>x.seriesId===r.seriesId&&x.assignedRetired),
    })),
  ]:[]
  const visibleGroups=mobile&&selectedPersonIds.length
    ?groups.filter(group=>!group.retired&&selectedPersonIds.includes(group.id))
    :groups
  function renderRow(row:Row){
    const key=row.seriesId+':'+row.date
    const complete=row.completedAt!==null
    const options=mayManage&&!row.assignedRetired
    const actionable=!!data&&row.date<=data.today&&(canComplete||mayManage)&&(complete?row.canReopen:row.canComplete)
    const timing=row.kind==='routine'?row.routineSlot:row.dueTime?timeText(row.dueTime):null
    const occurrence={seriesId:row.seriesId,date:row.date}
    return <li key={key} className={'family-chore-row'+(complete?' is-complete':'')}>
      <div className="family-chore-row-main">
        {actionable?<button type="button" className={'family-chore-check'+(complete?' done':'')} aria-label={(complete?'Uncheck ':'Complete ')+row.title} aria-pressed={complete} disabled={busy||loading}
          onClick={()=>void mutate(complete?'/reopen':'/complete',occurrence)}><span aria-hidden="true">✓</span></button>:
          <span aria-label={complete?'Completed':'Not completed'} role="img" className={'family-chore-status'+(complete?' done':'')}>{complete?'✓':''}</span>}
        <div className="family-chore-description">
          <strong>{row.title}</strong>
          <div className="family-chore-meta">{timing&&<span>{timing}</span>}{row.kind==='routine'&&<span>Routine</span>}
            <span>{repeatText(row)}</span>{complete&&<span className="family-chore-completed-label">Completed</span>}</div>
          {row.notes&&<p>{row.notes}</p>}
        </div>
        {options&&<button type="button" className="family-chore-more" aria-label={'Manage '+row.title}
          aria-expanded={openOptions===key} disabled={busy||loading}
          onClick={()=>setOpenOptions(value=>value===key?null:key)}>⋯</button>}
      </div>
      {options&&openOptions===key&&<div className="family-chore-row-actions">
        {complete&&row.canReopen&&<button type="button" disabled={busy||loading} onClick={()=>void mutate('/reopen',occurrence)}>Reopen</button>}
        <button type="button" disabled={busy||loading} onClick={()=>openEdit(row)}>Edit details</button>
        {data&&nextFutureOccurrence(row,row.date>data.today?row.date:shift(data.today,1))&&
          <button type="button" disabled={busy||loading} onClick={()=>openFuture(row)}>Edit future repeats</button>}
        {!complete&&<button type="button" className="family-chore-danger" disabled={busy||loading} onClick={()=>{
          if(window.confirm('Remove this occurrence of “'+row.title+'”? Other dates stay unchanged.'))void mutate('/remove',occurrence)
        }}>Remove occurrence</button>}
        {row.repeat!=='once'&&data&&(!row.stoppedFrom||row.stoppedFrom>shift(data.today,1))&&
          <button type="button" disabled={busy||loading} onClick={()=>{
            if(window.confirm('Stop “'+row.title+'” from tomorrow onward? Today and past progress stay unchanged.'))void mutate('/stop',{seriesId:row.seriesId,fromDate:shift(data.today,1)})
          }}>Stop future repeats</button>}
      </div>}
    </li>
  }

  const d=editor&&editor.mode!=='edit'?editor.draft:null
  return <section ref={pageRef} className="people-page family-chores-page" aria-label="Family chores"
    onPointerDown={swipeStart} onPointerMove={swipeMove} onPointerUp={event=>swipeEnd(event)}
    onPointerCancel={event=>swipeEnd(event,true)}
    onClickCapture={event=>{if(suppressSwipeClick.current&&event.detail>0){suppressSwipeClick.current=false;event.preventDefault();event.stopPropagation()}}}>
    <header className="family-chores-heading">
      <div><h2>Chores</h2><p>Family tasks and routines</p></div>
    </header>
    <div className="family-chore-toolbar">
      <div className="family-chore-view" aria-label="Chore view">
        <button type="button" aria-pressed={view==='day'} disabled={!data||busy} onClick={()=>changeView('day')}>Day</button>
        <button type="button" aria-pressed={view==='week'} disabled={!data||busy} onClick={()=>changeView('week')}>Week</button>
      </div>
      <div className="family-chore-date" aria-label="Choose date">
        <button type="button" aria-label="Previous" disabled={!data||busy} onClick={()=>navigate(view==='day'?-1:-7)}>‹</button>
        <span>{caption||'Loading date…'}</span>
        <button type="button" aria-label="Next" disabled={!data||busy} onClick={()=>navigate(view==='day'?1:7)}>›</button>
      </div>
      <div className="family-chore-toolbar-end">
        <button type="button" disabled={!data||busy} onClick={()=>{setAnchor(view==='day'?null:data?.today??null);setRevision(n=>n+1)}}>Today</button>
        <button type="button" disabled={busy||loading} onClick={()=>setRevision(n=>n+1)}>Refresh</button>
      </div>
    </div>
    {mobile&&data&&currentPeople.length>0&&<div className="calendar-mobile-avatar-strip family-chore-people-pills" aria-label="Filter chores by person">
      <button type="button" className={'calendar-mobile-avatar-button'+(!selectedPersonIds.length?' calendar-mobile-avatar-button-active':'')}
        aria-label="All family members" aria-pressed={!selectedPersonIds.length} title="All" onClick={()=>choosePeople([])}>
        <span style={{background:'#647082'}}>All</span>
      </button>
      {currentPeople.map(person=>{
        const selected=selectedPersonIds.includes(person.id),color=safeColor(person.color)
        return <button key={person.id} type="button" className={'calendar-mobile-avatar-button'+(selected?' calendar-mobile-avatar-button-active':'')}
          aria-label={person.name} aria-pressed={selected} title={person.name}
          style={{background:`color-mix(in srgb, ${color} 22%, white)`,borderColor:`color-mix(in srgb, ${color} 42%, white)`}}
          onClick={()=>choosePeople(toggleCalendarPersonFilterIds(selectedPersonIds,person.id))}>
          <CalendarPersonFilterAvatar key={person.image??'no-photo'} initial={person.name.trim().charAt(0).toUpperCase()||'?'} color={color} image={person.image??null}/>
        </button>
      })}
    </div>}
    {error&&<p role="alert" className="family-chore-error">{error}</p>}
    {actionError&&<p role="alert" className="family-chore-error">{actionError} <button type="button" onClick={()=>setActionError('')}>Dismiss</button></p>}
    {editor&&mayManage&&<dialog ref={dialogRef} className="family-chore-dialog" aria-label="Chore editor"
      onCancel={event=>{event.preventDefault();closeEditor()}}
      onPointerDown={event=>{
        backdropPress.current=event.isPrimary&&event.button===0&&event.target===event.currentTarget&&
          outsideDialog(event.currentTarget,event.clientX,event.clientY)
      }}
      onPointerCancel={()=>{backdropPress.current=false}}
      onClick={event=>{
        // A backdrop press and release must both be outside the dialog.
        // Dragging from a form control to the backdrop must not lose a draft.
        const dismiss=backdropPress.current&&event.target===event.currentTarget&&
          outsideDialog(event.currentTarget,event.clientX,event.clientY)
        backdropPress.current=false
        if(dismiss)closeEditor()
      }}>
    <form className="family-chore-editor" ref={editorRef} onSubmit={submit} aria-label={editor.mode==='create'?'New chore':editor.mode==='future'?'Edit future repeats':'Edit chore'}>
      <div className="family-chore-editor-heading"><h3>{editor.mode==='create'?'New chore or routine':editor.mode==='future'?'Edit future repeats':'Edit chore details'}</h3>
        <button type="button" aria-label="Close chore editor" onClick={closeEditor} disabled={busy}>×</button></div>
      <label>Title<input name="chore-title" required maxLength={200} value={editor.mode==='edit'?editor.title:editor.draft.title}
        onChange={e=>editor.mode==='edit'?setEditor({...editor,title:e.target.value}):patchDraft({title:e.target.value})}/></label>
      {editor.mode==='future'&&<>
        <p className="family-chore-edit-notice">Changes replace future repeats for {editor.row.assignedName} only. Today and past progress remain unchanged.</p>
        <label>Changes begin<input type="date" required min={data?shift(data.today,1):undefined} value={editor.fromDate} onChange={e=>{
          const fromDate=e.target.value
          setEditor({...editor,fromDate,draft:{...editor.draft,startDate:editor.draft.startDate<fromDate?fromDate:editor.draft.startDate}})
        }}/></label>
      </>}
      {d&&<>
        <div className="family-chore-form-grid">
          <label>Type<select aria-label="Type" value={d.kind} onChange={e=>{
            const kind=e.target.value as Kind
            patchDraft(kind==='routine'?{kind,repeat:'daily',weekdays:[],dueTime:''}:{kind,repeat:'once',weekdays:[]})
          }}><option value="chore">Chore</option><option value="routine">Routine</option></select></label>
          <label>Repeat<select aria-label="Repeat" value={d.repeat} onChange={e=>patchDraft({repeat:e.target.value as Repeat,weekdays:[]})}>
            {d.kind==='chore'&&<option value="once">One time</option>}<option value="daily">Daily</option>
            <option value="weekly">Weekly</option>{d.kind==='chore'&&<option value="monthly">Monthly</option>}
          </select></label>
          <label>{editor.mode==='future'?'New start date':'Start date'}<input type="date" required min={editor.mode==='future'?editor.fromDate:undefined} value={d.startDate} onChange={e=>patchDraft({startDate:e.target.value})}/></label>
          {d.repeat!=='once'&&<label>End date (optional)<input type="date" min={d.startDate} value={d.endDate} onChange={e=>patchDraft({endDate:e.target.value})}/></label>}
          {d.kind==='routine'?<label>Time of day<select aria-label="Time of day" value={d.routineSlot} onChange={e=>patchDraft({routineSlot:e.target.value as Slot})}>
            <option value="morning">Morning</option><option value="afternoon">Afternoon</option><option value="evening">Evening</option>
          </select></label>:<label>Due time (optional)<input type="time" value={d.dueTime} onChange={e=>patchDraft({dueTime:e.target.value})}/></label>}
        </div>
        {d.repeat==='weekly'&&<fieldset className="family-chore-fieldset"><legend>Repeat on</legend><div className="family-chore-weekdays">
          {dayNames.map((day,i)=><button key={day} type="button" aria-pressed={d.weekdays.includes(i)}
            onClick={()=>patchDraft({weekdays:d.weekdays.includes(i)?d.weekdays.filter(n=>n!==i):[...d.weekdays,i]})}>{day}</button>)}
          </div><small>If no days are selected, repeat on the start-date weekday.</small></fieldset>}
        <fieldset className="family-chore-fieldset"><legend>Assign to</legend>
          {data?.people.length?<div className="family-chore-assignees">{data.people.map(person=><label key={person.id} className="family-chore-assignee" style={avatarStyle(person.color)}>
            <input type="checkbox" checked={d.assignedPersonIds.includes(person.id)} onChange={()=>toggleAssignee(person.id)}/>
            <span>{person.name}</span></label>)}</div>:<p>No family profiles available. Add a Person first.</p>}
          <small>Each person receives their own completion checkbox.</small>
        </fieldset>
      </>}
      <label>Notes (optional)<textarea maxLength={1000} value={editor.mode==='edit'?editor.notes:editor.draft.notes}
        onChange={e=>editor.mode==='edit'?setEditor({...editor,notes:e.target.value}):patchDraft({notes:e.target.value})}/></label>
      {editor.mode==='edit'&&<small>Changes the title and notes of this assignment, not its schedule or completed dates.</small>}
      {editorError&&<p role="alert" className="family-chore-error">{editorError}</p>}
      <div className="family-chore-editor-actions"><button type="button" disabled={busy} onClick={closeEditor}>Cancel</button>
        <button type="submit" className="family-chore-primary" disabled={busy||loading}>{busy?'Saving…':editor.mode==='create'?'Save chore':editor.mode==='future'?'Save future changes':'Save changes'}</button></div>
    </form></dialog>}
    <div className="family-chore-swipe-surface">
    {loading&&!data&&<p role="status" className="family-chore-empty">Loading chores…</p>}
    {data&&visibleGroups.length===0&&<p className="family-chore-empty">{mayManage?'Add family profiles to assign chores.':'No chores to display.'}</p>}
    {data&&visibleGroups.length>0&&<div className="family-chore-board">
      {visibleGroups.map((group,i)=>{
        const completeCount=group.rows.filter(r=>r.completedAt!==null).length
        const dates=[...new Set(group.rows.map(r=>r.date))].sort()
        return <article key={(group.retired?'retired':'person')+':'+group.id+':'+i} className="family-chore-person" style={avatarStyle(group.color)}>
          <div className="family-chore-person-header">
            <span className="family-chore-avatar" aria-hidden="true">{group.name.trim().slice(0,1).toUpperCase()}</span>
            <div><h3>{group.name}{group.retired?' (former profile)':''}</h3><span>{completeCount} of {group.rows.length} complete</span></div>
          </div>
          <progress max={Math.max(1,group.rows.length)} value={completeCount} aria-label={group.name+' progress'}/>
          {!group.rows.length&&<p className="family-chore-empty-card">No chores for this {view}.</p>}
          {dates.map(date=><div key={date}>
            {view==='week'&&<h4 className="family-chore-day-heading">{dateText(date,{weekday:'short',month:'short',day:'numeric'})}</h4>}
            <ul className="family-chore-list">{group.rows.filter(r=>r.date===date).sort((a,b)=>{
              const rank=(r:Row)=>r.routineSlot==='morning'?'07:00':r.routineSlot==='afternoon'?'13:00':r.routineSlot==='evening'?'19:00':r.dueTime??'99:99'
              return rank(a).localeCompare(rank(b))||a.title.localeCompare(b.title)
            }).map(renderRow)}</ul></div>)}
        </article>
      })}
    </div>}
    </div>
  </section>
}
