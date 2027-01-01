export type CalendarAppearance = { baseColor: string; mode: 'light' | 'dark' }
const STORAGE_KEY='family-calendar-appearance-v1'
export const DEFAULT_CALENDAR_APPEARANCE:CalendarAppearance={baseColor:'#efe7da',mode:'light'}

export function normalizeCalendarAppearance(value:unknown):CalendarAppearance{
  const v=value&&typeof value==='object'&&!Array.isArray(value)?value as Partial<CalendarAppearance>:{}
  return {baseColor:typeof v.baseColor==='string'&&/^#[0-9a-f]{6}$/i.test(v.baseColor)?v.baseColor.toLowerCase():DEFAULT_CALENDAR_APPEARANCE.baseColor,
    mode:v.mode==='dark'?'dark':'light'}
}
function appearanceStorageKey(accountKey?:string){return accountKey?STORAGE_KEY+'.'+accountKey:STORAGE_KEY}
export function readCalendarAppearance(accountKey?:string,inheritDeviceDefault=true):CalendarAppearance{
  try{const value=window.localStorage.getItem(appearanceStorageKey(accountKey))??(inheritDeviceDefault?window.localStorage.getItem(STORAGE_KEY):null)
    return normalizeCalendarAppearance(JSON.parse(value??'null'))}
  catch{return {...DEFAULT_CALENDAR_APPEARANCE}}
}
export function saveCalendarAppearance(value:CalendarAppearance,accountKey?:string):void{
  try{window.localStorage.setItem(appearanceStorageKey(accountKey),JSON.stringify(normalizeCalendarAppearance(value)))}catch{}
}
function blend(a:string,b:string,amount:number){
  return '#'+[1,3,5].map(i=>Math.round(parseInt(a.slice(i,i+2),16)*(1-amount)+parseInt(b.slice(i,i+2),16)*amount).toString(16).padStart(2,'0')).join('')
}
function luminance(hex:string){
  const values=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4)
  return values[0]*.2126+values[1]*.7152+values[2]*.0722
}
export function calendarAppearancePalette(input:unknown){
  const v=normalizeCalendarAppearance(input)
  let light=v.baseColor
  // A dark custom base is still usable in light mode; lift the canvas until
  // dark labels retain strong contrast rather than inverting their colors.
  while(luminance(light)<.53)light=blend(light,'#ffffff',.18)
  return v.mode==='dark'
    ?{mode:v.mode,base:v.baseColor,canvas:blend('#141922',v.baseColor,.14),surface:blend('#202733',v.baseColor,.10),
      raised:blend('#2a3442',v.baseColor,.09),widget:blend('#28303b',v.baseColor,.27),widgetBorder:blend('#10141a',v.baseColor,.24),ink:'#f1f5f9',muted:'#bdc9d6',border:'#465567'}
    :{mode:v.mode,base:v.baseColor,canvas:light,surface:blend(light,'#ffffff',.88),raised:blend(light,'#ffffff',.45),
      widget:blend(light,'#ffffff',.25),widgetBorder:blend(light,'#334155',.35),ink:'#263144',muted:'#59677a',border:blend(light,'#8794a4',.35)}
}
export function applyCalendarAppearance(input:CalendarAppearance){
  const p=calendarAppearancePalette(input),root=document.documentElement
  root.dataset.calendarAppearance=p.mode
  root.style.setProperty('--fc-base-color',p.base)
  root.style.setProperty('--fc-canvas',p.canvas)
  root.style.setProperty('--fc-surface',p.surface)
  root.style.setProperty('--fc-raised',p.raised)
  root.style.setProperty('--fc-ink',p.ink)
  root.style.setProperty('--fc-muted',p.muted)
  root.style.setProperty('--fc-border',p.border)
  root.style.setProperty('--fc-widget',p.widget)
  root.style.setProperty('--fc-widget-border',p.widgetBorder)
}

export const DEFAULT_HOME_NOTE_COLOR='#f4cf63'
const NOTE_COLOR_KEY='family-calendar-home-note-color-v1'
export function normalizeHomeNoteColor(value:unknown):string{
  return typeof value==='string'&&/^#[0-9a-f]{6}$/i.test(value)?value.toLowerCase():DEFAULT_HOME_NOTE_COLOR
}
function noteColorKey(accountKey?:string){return accountKey?NOTE_COLOR_KEY+'.'+accountKey:NOTE_COLOR_KEY}
export function readHomeNoteColor(accountKey?:string):string{
  try{return normalizeHomeNoteColor(window.localStorage.getItem(noteColorKey(accountKey)))}catch{return DEFAULT_HOME_NOTE_COLOR}
}
export function saveHomeNoteColor(value:string,accountKey?:string):void{
  try{window.localStorage.setItem(noteColorKey(accountKey),normalizeHomeNoteColor(value))}catch{}
}
export function homeNotePalette(value:unknown){
  const background=normalizeHomeNoteColor(value)
  const light=luminance(background)
  // Select the stronger of black and white contrast to accommodate all hex
  // colors, including saturated hues and near-black.
  const ink=(light+.05)/.05>=1.05/(light+.05)?'#000000':'#ffffff'
  return {background,ink,border:blend(background,light>.25?'#000000':'#ffffff',.22),raised:blend(background,ink,.12)}
}
