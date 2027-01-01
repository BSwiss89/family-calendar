export const HOME_WIDGET_IDS = [
  'weather',
  'today',
  'upcoming',
  'notes',
  'meals',
  'lists',
] as const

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
}

const DEFAULT_DESKTOP_SIZES: Record<HomeWidgetId, HomeWidgetSize> = {
  weather:'medium',today:'medium',upcoming:'medium',notes:'medium',meals:'medium',lists:'medium',
}
const DEFAULT_DESKTOP_WIDTHS: Record<HomeWidgetId, DesktopHomeWidgetWidth> = {
  weather:'third',today:'third',upcoming:'third',notes:'third',meals:'third',lists:'third',
}

export function normalizeHomeWidgetLayout(value: unknown): HomeWidgetLayout {
  const source = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
  const proposedOrder = source.order
  const order = Array.isArray(proposedOrder) &&
    proposedOrder.length === HOME_WIDGET_IDS.length &&
    HOME_WIDGET_IDS.every((id) => proposedOrder.includes(id)) &&
    new Set(proposedOrder).size === HOME_WIDGET_IDS.length
      ? proposedOrder as HomeWidgetId[]
      : [...HOME_WIDGET_IDS]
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
  const hidden=Array.isArray(source.hidden)
    ?HOME_WIDGET_IDS.filter(id=>(source.hidden as unknown[]).includes(id)):[]
  return { order: [...order], sizes, widths,desktopSizes,desktopWidths,hidden:[...hidden] }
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
