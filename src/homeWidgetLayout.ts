export const HOME_WIDGET_IDS = [
  'weather',
  'today',
  'upcoming',
  'notes',
  'meals',
  'lists',
  'week',
  'photos',
] as const
export const CORE_HOME_WIDGET_IDS=HOME_WIDGET_IDS.slice(0,6)
export const OPTIONAL_HOME_WIDGET_IDS=['week','photos'] as const

export type HomeWidgetId = (typeof HOME_WIDGET_IDS)[number]
export type HomeWidgetSize = 'small' | 'medium' | 'large'
export type HomeWidgetWidth = 'half' | 'full'
export type DesktopHomeWidgetWidth = 'third' | 'half' | 'full'

export type HomeWidgetLayout = {
  order: HomeWidgetId[]
  sizes: Record<HomeWidgetId, HomeWidgetSize>
  widths: Record<HomeWidgetId, HomeWidgetWidth>
  desktopSizes: Record<HomeWidgetId, HomeWidgetSize>
  desktopWidths: Record<HomeWidgetId, DesktopHomeWidgetWidth>
  hidden: HomeWidgetId[]
  desktopRects?: DesktopHomeRects
}

const STORAGE_KEY = 'family-calendar-home-widget-layout-v2'
const LEGACY_STORAGE_KEY = 'family-calendar-home-widget-layout-v1'
const DEFAULT_SIZES: Record<HomeWidgetId, HomeWidgetSize> = {
  weather: 'medium',
  today: 'medium',
  upcoming: 'small',
  notes: 'medium',
  meals: 'medium',
  lists: 'large',
  week:'large',photos:'medium',
}

// Preserve the established initial full-width / compact Home arrangement.
// Width can now be changed independently of the vertical height.
const DEFAULT_WIDTHS: Record<HomeWidgetId, HomeWidgetWidth> = {
  weather: 'full',
  today: 'full',
  upcoming: 'half',
  notes: 'full',
  meals: 'full',
  lists: 'full',
  week:'full',photos:'full',
}

const DEFAULT_DESKTOP_SIZES: Record<HomeWidgetId, HomeWidgetSize> = {
  weather:'medium',today:'medium',upcoming:'medium',notes:'medium',meals:'medium',lists:'medium',week:'medium',photos:'medium',
}
const DEFAULT_DESKTOP_WIDTHS: Record<HomeWidgetId, DesktopHomeWidgetWidth> = {
  weather:'third',today:'third',upcoming:'third',notes:'third',meals:'third',lists:'third',week:'half',photos:'third',
}

export function normalizeHomeWidgetLayout(value: unknown): HomeWidgetLayout {
  const source = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
  const proposedOrder = source.order
  const validOrder=Array.isArray(proposedOrder)&&
    CORE_HOME_WIDGET_IDS.every(id=>proposedOrder.includes(id))&&
    proposedOrder.every(id=>HOME_WIDGET_IDS.includes(id as HomeWidgetId))&&
    new Set(proposedOrder).size===proposedOrder.length
  const savedOrder=validOrder?proposedOrder as HomeWidgetId[]:[...CORE_HOME_WIDGET_IDS]
  const order=[...savedOrder,...HOME_WIDGET_IDS.filter(id=>!savedOrder.includes(id))]
  const storedSizes = source.sizes && typeof source.sizes === 'object' && !Array.isArray(source.sizes)
    ? source.sizes as Record<string, unknown>
    : {}
  const storedWidths = source.widths && typeof source.widths === 'object' && !Array.isArray(source.widths)
    ? source.widths as Record<string, unknown>
    : {}

  const sizes = { ...DEFAULT_SIZES }
  const widths = { ...DEFAULT_WIDTHS }
  for (const id of HOME_WIDGET_IDS) {
    const size = storedSizes[id]
    if (size === 'small' || size === 'medium' || size === 'large') {
      sizes[id] = size
    }
    const width = storedWidths[id]
    if (width === 'half' || width === 'full') {
      widths[id] = width
    } else if (source.sizes && !source.widths) {
      // A v1 size controlled horizontal span; maintain its prior mobile width.
      widths[id] = sizes[id] === 'small' ? 'half' : 'full'
    }
  }
  const desktopSizes={...DEFAULT_DESKTOP_SIZES}
  const desktopWidths={...DEFAULT_DESKTOP_WIDTHS}
  const rawDesktopSizes=source.desktopSizes&&typeof source.desktopSizes==='object'?source.desktopSizes as Record<string,unknown>:{}
  const rawDesktopWidths=source.desktopWidths&&typeof source.desktopWidths==='object'?source.desktopWidths as Record<string,unknown>:{}
  for(const id of HOME_WIDGET_IDS){
    const height=rawDesktopSizes[id],width=rawDesktopWidths[id]
    if(height==='small'||height==='medium'||height==='large')desktopSizes[id]=height
    if(width==='third'||width==='half'||width==='full')desktopWidths[id]=width
  }
  const storedHidden=Array.isArray(source.hidden)?source.hidden:[]
  const hidden=HOME_WIDGET_IDS.filter(id=>storedHidden.includes(id)||(!savedOrder.includes(id)&&OPTIONAL_HOME_WIDGET_IDS.some(optional=>optional===id)))
  return { order: [...order], sizes, widths,desktopSizes,desktopWidths,hidden:[...hidden],desktopRects:normalizeDesktopRects(source.desktopRects) }
}

export function readHomeWidgetLayout(): HomeWidgetLayout {
  try {
    const latest = window.localStorage.getItem(STORAGE_KEY)
    const legacy = latest === null
      ? window.localStorage.getItem(LEGACY_STORAGE_KEY)
      : null
    return normalizeHomeWidgetLayout(latest || legacy ? JSON.parse(latest ?? legacy ?? '') : null)
  } catch {
    return normalizeHomeWidgetLayout(null)
  }
}

export function saveHomeWidgetLayout(layout: HomeWidgetLayout): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(layout))
  } catch {
    // Layout customization should remain usable when storage is unavailable.
  }
}


export type DesktopWidgetPlacement = {column:number;row:number;columns:number;rows:number}
export function layoutDesktopHomeWidgets(layout:HomeWidgetLayout):{
  rows:number;placements:Partial<Record<HomeWidgetId,DesktopWidgetPlacement>>
}{
  // Deterministic first-fit on a 12-column unit grid. User width/height
  // choices change the shape, not the total viewport height. A hidden
  // widget takes no cells; moving it never loses its saved preferences.
  const occupied:boolean[][]=[]
  const placements:Partial<Record<HomeWidgetId,DesktopWidgetPlacement>>={}
  let usedRows=0
  for(const id of layout.order){
    if(layout.hidden.includes(id))continue
    const columns=layout.desktopWidths[id]==='full'?12:layout.desktopWidths[id]==='half'?6:4
    const rows=layout.desktopSizes[id]==='large'?4:layout.desktopSizes[id]==='small'?2:3
    let found:DesktopWidgetPlacement|undefined
    for(let row=0;!found;row++){
      for(let column=0;column+columns<=12;column++){
        let free=true
        for(let y=row;y<row+rows;y++)for(let x=column;x<column+columns;x++)if(occupied[y]?.[x])free=false
        if(free){found={column:column+1,row:row+1,columns,rows};break}
      }
    }
    if(!found)throw new Error('Cannot place Home widget')
    for(let y=found.row-1;y<found.row-1+rows;y++){
      occupied[y]??=Array(12).fill(false)
      for(let x=found.column-1;x<found.column-1+columns;x++)occupied[y][x]=true
    }
    usedRows=Math.max(usedRows,found.row-1+rows)
    placements[id]=found
  }
  return {rows:Math.max(1,usedRows),placements}
}

/** Fixed, fine-grained desktop board. Grid tracks stay the same size while
 * dragging; only the chosen rectangle and colliding neighbors change. */
export const DESKTOP_HOME_UNITS=24
const MIN_COLUMNS=3,MIN_ROWS=4
export type DesktopHomeRects=Partial<Record<HomeWidgetId,DesktopWidgetPlacement>>
function normalizeDesktopRects(value:unknown):DesktopHomeRects|undefined{
  if(!value||typeof value!=='object'||Array.isArray(value))return undefined
  const result:DesktopHomeRects={}
  for(const id of HOME_WIDGET_IDS){
    const r=(value as Record<string,unknown>)[id]
    if(!r||typeof r!=='object')continue
    const {column,row,columns,rows}=r as DesktopWidgetPlacement
    if([column,row,columns,rows].every(Number.isInteger)&&column>=1&&row>=1&&columns>=MIN_COLUMNS&&rows>=MIN_ROWS&&column+columns-1<=DESKTOP_HOME_UNITS&&row+rows-1<=DESKTOP_HOME_UNITS)
      result[id]={column,row,columns,rows}
  }
  return Object.keys(result).length?result:undefined
}
const overlaps=(a:DesktopWidgetPlacement,b:DesktopWidgetPlacement)=>
  a.column<b.column+b.columns&&b.column<a.column+a.columns&&a.row<b.row+b.rows&&b.row<a.row+a.rows
function seedDesktopRects(layout:HomeWidgetLayout):DesktopHomeRects{
  const old=layoutDesktopHomeWidgets({...layout,hidden:[...OPTIONAL_HOME_WIDGET_IDS]})
  const result:DesktopHomeRects={}
  for(const id of HOME_WIDGET_IDS){
    const r=old.placements[id]
    if(!r){result[id]={column:1,row:1,columns:id==='week'?12:8,rows:8};continue}
    const row=Math.round((r.row-1)*DESKTOP_HOME_UNITS/old.rows)+1
    const bottom=Math.round((r.row+r.rows-1)*DESKTOP_HOME_UNITS/old.rows)
    result[id]={column:(r.column-1)*2+1,row,columns:r.columns*2,rows:Math.max(MIN_ROWS,bottom-row+1)}
  }
  return result
}
function packRects(order:HomeWidgetId[],source:DesktopHomeRects,priority?:{id:HomeWidgetId;rect:DesktopWidgetPlacement},reorder=false):DesktopHomeRects|null{
  const placed:DesktopHomeRects={}
  const used:DesktopWidgetPlacement[]=[]
  if(priority){placed[priority.id]=priority.rect;used.push(priority.rect)}
  function find(columns:number,rows:number,preferred?:DesktopWidgetPlacement){
    let winner:DesktopWidgetPlacement|undefined,best=Infinity
    for(let row=1;row+rows-1<=DESKTOP_HOME_UNITS;row++)for(let column=1;column+columns-1<=DESKTOP_HOME_UNITS;column++){
      const r={column,row,columns,rows}
      if(used.some(other=>overlaps(other,r)))continue
      if(!preferred)return r
      const distance=Math.abs(row-preferred.row)+Math.abs(column-preferred.column)
      if(distance<best){winner=r;best=distance;if(!distance)return winner}
    }
    return winner
  }
  for(const id of order){
    if(id===priority?.id)continue
    const tile=source[id]??{column:1,row:1,columns:8,rows:12}
    const width=Math.max(MIN_COLUMNS,tile.columns),height=Math.max(MIN_ROWS,tile.rows)
    const preferred=reorder?undefined:tile
    let found=find(width,height,preferred)
    if(!found){
      // Move at full dimensions first. Only if there is no contiguous
      // space, try the largest smaller rectangle that can fit.
      const choices:{columns:number;rows:number;loss:number}[]=[]
      for(let columns=width;columns>=MIN_COLUMNS;columns--)for(let rows=height;rows>=MIN_ROWS;rows--){
        if(columns===width&&rows===height)continue
        choices.push({columns,rows,loss:width*height-columns*rows})
      }
      choices.sort((a,b)=>a.loss-b.loss||Math.abs(a.columns/width-a.rows/height)-Math.abs(b.columns/width-b.rows/height))
      for(const {columns,rows} of choices){found=find(columns,rows,preferred);if(found)break}
    }
    if(!found)return null
    placed[id]=found;used.push(found)
  }
  return placed
}
export function layoutResizableDesktopHomeWidgets(layout:HomeWidgetLayout,reorder=false):DesktopHomeRects{
  const seeds=seedDesktopRects(layout)
  const source={...seeds,...normalizeDesktopRects(layout.desktopRects)}
  const order=layout.order.filter(id=>!layout.hidden.includes(id))
  const packed=packRects(order,source,undefined,reorder)
  if(packed)return packed
  // A legacy preset can have crowded geometry. Fall back to the always
  // valid three-by-two arrangement rather than lose a visible card.
  const defaults:DesktopHomeRects={}
  const across=order.length>6?4:3,width=DESKTOP_HOME_UNITS/across
  order.forEach((id,i)=>{defaults[id]={column:(i%across)*width+1,row:Math.floor(i/across)*12+1,columns:width,rows:12}})
  return defaults
}
function repackForPriority(order:HomeWidgetId[],rects:DesktopHomeRects,id:HomeWidgetId,chosen:DesktopWidgetPlacement):DesktopHomeRects|null{
  const priority={id,rect:chosen}
  const preferred=packRects(order,rects,priority)
  if(preferred)return preferred
  const compact=packRects(order,rects,priority,true)
  if(compact)return compact
  // If a greedy fit uses up a narrow lane, reserve room for every remaining
  // widget before relaxing the preferred sizes. Never shrink the active tile.
  for(const factor of [.9,.8,.7,.6,.5,0]){
    const smaller:DesktopHomeRects={}
    for(const other of order){
      const r=rects[other]
      if(!r)continue
      smaller[other]=other===id?r:{...r,columns:Math.max(MIN_COLUMNS,Math.floor(r.columns*factor)),rows:Math.max(MIN_ROWS,Math.floor(r.rows*factor))}
    }
    const result=packRects(order,smaller,priority)
    if(result)return result
  }
  return null
}
export function resizeDesktopHomeWidget(rects:DesktopHomeRects,order:HomeWidgetId[],id:HomeWidgetId,columns:number,rows:number):DesktopHomeRects|null{
  const r=rects[id]
  if(!r||!Number.isFinite(columns)||!Number.isFinite(rows))return null
  const chosen={column:r.column,row:r.row,columns:Math.max(MIN_COLUMNS,Math.min(DESKTOP_HOME_UNITS-r.column+1,Math.round(columns))),
    rows:Math.max(MIN_ROWS,Math.min(DESKTOP_HOME_UNITS-r.row+1,Math.round(rows)))}
  if(chosen.columns===r.columns&&chosen.rows===r.rows)return rects
  return repackForPriority(order,rects,id,chosen)
}

/** Move an existing rectangle to a snapped board position, preserving its size.
 * Repack neighbors using the same collision rules as corner resizing. */
export function moveDesktopHomeWidget(rects:DesktopHomeRects,order:HomeWidgetId[],id:HomeWidgetId,column:number,row:number):DesktopHomeRects|null{
  const r=rects[id]
  if(!r||!Number.isFinite(column)||!Number.isFinite(row))return null
  const chosen={...r,column:Math.max(1,Math.min(DESKTOP_HOME_UNITS-r.columns+1,Math.round(column))),
    row:Math.max(1,Math.min(DESKTOP_HOME_UNITS-r.rows+1,Math.round(row)))}
  if(chosen.column===r.column&&chosen.row===r.row)return rects
  return repackForPriority(order,rects,id,chosen)
}
