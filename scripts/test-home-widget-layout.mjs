import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  HOME_WIDGET_IDS,
  CORE_HOME_WIDGET_IDS,
  OPTIONAL_HOME_WIDGET_IDS,
  normalizeHomeWidgetLayout,
  readHomeWidgetLayout,
  saveHomeWidgetLayout,
  layoutDesktopHomeWidgets,
  layoutResizableDesktopHomeWidgets,
  resizeDesktopHomeWidget,
  moveDesktopHomeWidget,
  DESKTOP_HOME_UNITS,
} from '../src/homeWidgetLayout.ts'
import { normalizeCalendarAppearance, calendarAppearancePalette, readCalendarAppearance, saveCalendarAppearance, normalizeHomeNoteColor, readHomeNoteColor, saveHomeNoteColor, homeNotePalette, DEFAULT_HOME_NOTE_COLOR } from '../src/calendarAppearance.ts'

const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('../src/App.css', import.meta.url), 'utf8')

test('defaults include six Home widgets in their established order and sizes', () => {
  const layout = normalizeHomeWidgetLayout(null)
  assert.deepEqual(layout.order, [...HOME_WIDGET_IDS])
  assert.equal(layout.sizes.weather, 'medium')
  assert.equal(layout.sizes.upcoming, 'small')
  assert.equal(layout.sizes.lists, 'large')
})

test('valid device-local layout order and sizes round-trip through normalization', () => {
  const order = [...HOME_WIDGET_IDS].reverse()
  const layout = normalizeHomeWidgetLayout({
    order,
    sizes: { weather: 'small', today: 'large', upcoming: 'medium' },
  })
  assert.deepEqual(layout.order, order)
  assert.equal(layout.sizes.weather, 'small')
  assert.equal(layout.sizes.today, 'large')
  assert.equal(layout.sizes.upcoming, 'medium')
  assert.equal(layout.sizes.notes, 'medium')
})

test('invalid, duplicate, or missing widget IDs reset the order and invalid sizes are ignored', () => {
  for (const order of [
    ['weather', 'weather', 'today', 'notes', 'meals', 'lists'],
    ['weather', 'today'],
    [...HOME_WIDGET_IDS, 'unexpected'],
  ]) {
    assert.deepEqual(normalizeHomeWidgetLayout({
      order, sizes: { weather: 'gigantic', lists: 'small' },
    }).order, [...HOME_WIDGET_IDS])
  }
  const layout = normalizeHomeWidgetLayout({
    order: [...HOME_WIDGET_IDS], sizes: { weather: 'gigantic', lists: 'small' },
  })
  assert.equal(layout.sizes.weather, 'medium')
  assert.equal(layout.sizes.lists, 'small')
})

test('press and hold any noninteractive card area to edit; grips mount only in edit mode', () => {
  assert.match(app, /function beginHold\(event: PointerEvent<HTMLElement>\)/)
  assert.match(app, /target\.closest\('button, a, input, textarea, select/)
  assert.match(app, /onPointerDown=\{enabled \? undefined : beginHold\}/)
  assert.match(app, /onPointerMove=\{enabled \? undefined : moveHold\}/)
  assert.match(app, /onPointerCancel=\{cancelHold\}/)
  assert.match(app, /onPointerLeave=\{cancelHold\}/)
  assert.match(app, /\}, 650\)/)
  assert.match(app, /\{enabled && \(\s*<>[\s\S]*?className="home-widget-grip"/)
  assert.match(app, /setActivatorNodeRef/)
  assert.match(css, /home-widget-grip-bars > span:nth-child\(3\)/)
  assert.match(app, /Done Editing/)
})

test('all six cards independently choose height and width during editing', () => {
  assert.equal((app.match(/onEnterEdit=\{\(\) => setIsEditingHome\(true\)\}/g) ?? []).length, 8)
  assert.equal((app.match(/onCycleHeight=\{\(\) =>/g) ?? []).length, 8)
  assert.equal((app.match(/onToggleWidth=\{\(\) =>/g) ?? []).length, 8)
  assert.match(app, /Height: \{height\}/)
  assert.match(app, /Width: \{width\}/)
  assert.match(app, /widths: homeWidgetWidths/)
  assert.match(app, /saveHomeWidgetLayout\(\{/)
})

test('three distinct heights and both widths work independently on desktop and mobile', () => {
  const rules = css.slice(css.lastIndexOf('/* Home editor v2:'))
  assert.match(rules, /grid-auto-rows: 100px;/)
  assert.match(rules, /home-widget\.home-widget-size-small \{ grid-row: span 2; \}/)
  assert.match(rules, /home-widget\.home-widget-size-medium \{ grid-row: span 3; \}/)
  assert.match(rules, /home-widget\.home-widget-size-large \{ grid-row: span 4; \}/)
  assert.match(rules, /home-widget\.home-widget-width-half \{ grid-column: span 2; \}/)
  assert.match(rules, /home-widget\.home-widget-width-full \{ grid-column: span 4; \}/)
  assert.match(rules, /grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/)
  assert.match(rules, /home-widget\.home-widget-width-half \{\s*grid-column: span 1;/)
  assert.match(rules, /home-widget\.home-widget-width-full \{\s*grid-column: span 2;/)
  assert.match(rules, /home-widget-layout-controls/)
  assert.match(css, /@container \(max-width: 235px\)/)
})

test('all combinations of vertical size and horizontal width persist independently', () => {
  for (const height of ['small', 'medium', 'large']) {
    for (const width of ['half', 'full']) {
      const layout = normalizeHomeWidgetLayout({
        sizes: Object.fromEntries(HOME_WIDGET_IDS.map((id) => [id, height])),
        widths: Object.fromEntries(HOME_WIDGET_IDS.map((id) => [id, width])),
      })
      for (const id of HOME_WIDGET_IDS) {
        assert.equal(layout.sizes[id], height)
        assert.equal(layout.widths[id], width)
      }
    }
  }
})

test('v1 layout settings are migrated with their original mobile width behavior', () => {
  const layout = normalizeHomeWidgetLayout({
    order: [...HOME_WIDGET_IDS].reverse(),
    sizes: { weather: 'small', today: 'large', upcoming: 'medium' },
  })
  assert.equal(layout.widths.weather, 'half')
  assert.equal(layout.widths.today, 'full')
  assert.equal(layout.widths.upcoming, 'full')
})

test('device layout survives refresh and tolerates missing browser storage', () => {
  const originalWindow = globalThis.window
  const values = new Map()
  try {
    globalThis.window = {
      localStorage: {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
      },
    }
    const saved = normalizeHomeWidgetLayout({
      order: [...HOME_WIDGET_IDS].reverse(),
      sizes: { weather: 'small', meals: 'large' },
      widths: { weather: 'full', meals: 'half' },
    })
    saveHomeWidgetLayout(saved)
    assert.deepEqual(readHomeWidgetLayout(), saved)

    values.set('family-calendar-home-widget-layout-v2', '{broken json')
    assert.deepEqual(readHomeWidgetLayout().order, [...HOME_WIDGET_IDS])
    globalThis.window = {
      localStorage: {
        getItem: () => { throw new Error('Storage disabled') },
        setItem: () => { throw new Error('Storage disabled') },
      },
    }
    assert.doesNotThrow(() => saveHomeWidgetLayout(saved))
    assert.deepEqual(readHomeWidgetLayout().order, [...HOME_WIDGET_IDS])
  } finally {
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
  }
})

test('legacy storage is read only when v2 has not been saved', () => {
  const originalWindow = globalThis.window
  const values = new Map([[
    'family-calendar-home-widget-layout-v1',
    JSON.stringify({
      sizes: { notes: 'small', lists: 'large' },
      order: [...HOME_WIDGET_IDS].reverse(),
    }),
  ]])
  try {
    globalThis.window = {
      localStorage: {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
      },
    }
    assert.equal(readHomeWidgetLayout().widths.notes, 'half')
    assert.deepEqual(readHomeWidgetLayout().order, [...HOME_WIDGET_IDS].reverse())
    const layout = normalizeHomeWidgetLayout({
      sizes: { notes: 'large' },
      widths: { notes: 'half' },
    })
    saveHomeWidgetLayout(layout)
    assert.ok(values.has('family-calendar-home-widget-layout-v2'))
    assert.deepEqual(readHomeWidgetLayout(), layout)
  } finally {
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
  }
})


test('desktop defaults fit all six widgets in two equally sized horizontal rows, without changing mobile preferences',()=>{
  const layout=normalizeHomeWidgetLayout(null)
  const desktop=layoutDesktopHomeWidgets(layout)
  assert.equal(desktop.rows,6)
  assert.deepEqual(CORE_HOME_WIDGET_IDS.map(id=>desktop.placements[id]),[
    {column:1,row:1,columns:4,rows:3},{column:5,row:1,columns:4,rows:3},{column:9,row:1,columns:4,rows:3},
    {column:1,row:4,columns:4,rows:3},{column:5,row:4,columns:4,rows:3},{column:9,row:4,columns:4,rows:3},
  ])
  assert.equal(layout.widths.weather,'full')
  assert.equal(layout.widths.upcoming,'half')
})
test('desktop packing respects widths, heights, order and hidden cards without overlap',()=>{
  for(const size of ['small','medium','large'])for(const width of ['third','half','full']){
    const layout=normalizeHomeWidgetLayout({order:[...HOME_WIDGET_IDS].reverse(),desktopSizes:{notes:size,weather:'large'},
      desktopWidths:{weather:width,notes:'half',today:'full'},hidden:['lists','unknown','lists',...OPTIONAL_HOME_WIDGET_IDS]})
    assert.deepEqual(layout.hidden,['lists',...OPTIONAL_HOME_WIDGET_IDS])
    const desktop=layoutDesktopHomeWidgets(layout),cells=new Set()
    assert.equal(desktop.placements.lists,undefined)
    for(const rect of Object.values(desktop.placements)){
      assert.ok(rect.column>=1&&rect.column+rect.columns-1<=12)
      assert.ok(rect.row>=1&&rect.row+rect.rows-1<=desktop.rows)
      for(let x=rect.column;x<rect.column+rect.columns;x++)for(let y=rect.row;y<rect.row+rect.rows;y++){
        assert.ok(!cells.has(x+':'+y),'desktop tile overlap');cells.add(x+':'+y)
      }
    }
  }
  assert.deepEqual(layoutDesktopHomeWidgets(normalizeHomeWidgetLayout({hidden:HOME_WIDGET_IDS})),{rows:1,placements:{}})
})
test('appearance validates stored color/mode, gives a dark canvas and preserves device-local choice',()=>{
  assert.deepEqual(normalizeCalendarAppearance({baseColor:'invalid',mode:'bad'}),{baseColor:'#efe7da',mode:'light'})
  const dark=calendarAppearancePalette({baseColor:'#81b4aa',mode:'dark'})
  const light=calendarAppearancePalette({baseColor:'#81b4aa',mode:'light'})
  assert.notEqual(dark.canvas,light.canvas);assert.notEqual(dark.ink,light.ink)
  assert.notEqual(calendarAppearancePalette({baseColor:'#000000',mode:'light'}).canvas,'#000000')
  const old=globalThis.window,values=new Map()
  try{
    globalThis.window={localStorage:{getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)}}
    saveCalendarAppearance({baseColor:'#D5E6F4',mode:'dark'})
    assert.deepEqual(readCalendarAppearance(),{baseColor:'#d5e6f4',mode:'dark'})
  }finally{if(old===undefined)delete globalThis.window;else globalThis.window=old}
})

test('desktop corner resize keeps fixed board and chosen corner; other rectangles pack without overlap',()=>{
  const layout=normalizeHomeWidgetLayout(null)
  const before=layoutResizableDesktopHomeWidgets(layout)
  assert.deepEqual(before.weather,{column:1,row:1,columns:8,rows:12})
  const after=resizeDesktopHomeWidget(before,layout.order.filter(id=>!layout.hidden.includes(id)),'weather',10,13)
  assert.ok(after,'resize should make room')
  assert.deepEqual(after.weather,{column:1,row:1,columns:10,rows:13})
  assert.notDeepEqual(after.today,before.today)
  const cells=new Set()
  for(const rect of Object.values(after)){
    assert.ok(rect.column+rect.columns-1<=DESKTOP_HOME_UNITS&&rect.row+rect.rows-1<=DESKTOP_HOME_UNITS)
    for(let x=rect.column;x<rect.column+rect.columns;x++)for(let y=rect.row;y<rect.row+rect.rows;y++){
      assert.ok(!cells.has(x+':'+y),'no overlap');cells.add(x+':'+y)
    }
  }
  const persisted=normalizeHomeWidgetLayout({...layout,desktopRects:after})
  assert.deepEqual(layoutResizableDesktopHomeWidgets(persisted),after)
  assert.deepEqual(persisted.widths,layout.widths)
  assert.equal(resizeDesktopHomeWidget(before,layout.order,'weather',24,24),null,'cannot occlude all remaining widgets')
  const smaller=resizeDesktopHomeWidget(after,layout.order.filter(id=>!layout.hidden.includes(id)),'weather',7,8)
  assert.ok(smaller);assert.deepEqual(smaller.weather,{column:1,row:1,columns:7,rows:8})
})
test('desktop custom rectangles validate and leave hidden cards out of the board',()=>{
  const layout=normalizeHomeWidgetLayout({desktopRects:{weather:{column:1,row:1,columns:10,rows:9},notes:{column:-1,row:1,columns:9,rows:8}},hidden:['lists']})
  assert.equal(layout.desktopRects.notes,undefined)
  const before=layoutResizableDesktopHomeWidgets(layout)
  assert.equal(before.lists,undefined)
  assert.equal(before.weather.columns,10)
  const reordered=layoutResizableDesktopHomeWidgets({...layout,order:[...layout.order].reverse(),desktopRects:before},true)
  assert.equal(Object.keys(reordered).length,5)
  assert.match(app,/className="home-widget-corner-resize"/)
  assert.match(app,/setPointerCapture\(event.pointerId\)/)
})
test('selected base color tints widget surfaces and their deeper borders',()=>{
  for(const mode of ['light','dark']){
    const sage=calendarAppearancePalette({baseColor:'#d7e5d4',mode}),blue=calendarAppearancePalette({baseColor:'#d5e6f4',mode})
    assert.notEqual(sage.widget,blue.widget)
    assert.notEqual(sage.widgetBorder,blue.widgetBorder)
    assert.notEqual(sage.widget,sage.widgetBorder)
    assert.notEqual(sage.widget,sage.canvas)
  }
})

test('top grip moves custom rectangle into arbitrary valid board position and preserves size',()=>{
  const layout=normalizeHomeWidgetLayout(null)
  const before=layoutResizableDesktopHomeWidgets(layout)
  const resized=resizeDesktopHomeWidget(before,layout.order,'weather',10,13)
  assert.ok(resized)
  const moved=moveDesktopHomeWidget(resized,layout.order.filter(id=>!layout.hidden.includes(id)),'weather',8,4)
  assert.ok(moved,'free placement reflows neighbors')
  assert.deepEqual(moved.weather,{column:8,row:4,columns:10,rows:13})
  assert.notDeepEqual(moved.today,resized.today)
  const occupied=new Set()
  for(const rect of Object.values(moved))for(let x=rect.column;x<rect.column+rect.columns;x++)for(let y=rect.row;y<rect.row+rect.rows;y++){
    assert.ok(x<=DESKTOP_HOME_UNITS&&y<=DESKTOP_HOME_UNITS&&!occupied.has(x+':'+y));occupied.add(x+':'+y)
  }
  assert.deepEqual(layoutResizableDesktopHomeWidgets(normalizeHomeWidgetLayout({...layout,desktopRects:moved})),moved)
  assert.match(app,/Move \$\{id\} widget/)
})

test('default desktop widgets can move to every in-bounds grid position',()=>{
  const layout=normalizeHomeWidgetLayout(null),rects=layoutResizableDesktopHomeWidgets(layout)
  for(const id of CORE_HOME_WIDGET_IDS){
    const r=rects[id]
    for(let column=1;column+r.columns-1<=DESKTOP_HOME_UNITS;column++)for(let row=1;row+r.rows-1<=DESKTOP_HOME_UNITS;row++){
      const next=moveDesktopHomeWidget(rects,layout.order.filter(id=>!layout.hidden.includes(id)),id,column,row)
      assert.ok(next,`valid drop ${id} at ${column},${row}`)
      assert.deepEqual(next[id],{...r,column,row})
    }
  }
})

test('optional widgets are hidden by default and legacy six-card order migrates without losing position',()=>{
  const l=normalizeHomeWidgetLayout({order:[...CORE_HOME_WIDGET_IDS].reverse(),hidden:['notes'],desktopRects:{weather:{column:1,row:1,columns:8,rows:12}}})
  assert.deepEqual(l.order,[...CORE_HOME_WIDGET_IDS].reverse().concat(OPTIONAL_HOME_WIDGET_IDS))
  assert.deepEqual(l.hidden,['notes','week','photos'])
  assert.equal(l.desktopRects.weather.columns,8)
  const enabled=normalizeHomeWidgetLayout({...l,hidden:['notes']})
  const rectangles=layoutResizableDesktopHomeWidgets(enabled)
  assert.equal(Object.keys(rectangles).length,7)
  assert.ok(rectangles.week&&rectangles.photos)
  const cells=new Set()
  for(const r of Object.values(rectangles))for(let x=r.column;x<r.column+r.columns;x++)for(let y=r.row;y<r.row+r.rows;y++){
    assert.ok(x<=DESKTOP_HOME_UNITS&&y<=DESKTOP_HOME_UNITS&&!cells.has(x+':'+y));cells.add(x+':'+y)
  }
})
test('account appearance changes stay separate from other accounts and old device settings',()=>{
  const old=globalThis.window,values=new Map()
  try{
    globalThis.window={localStorage:{getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)}}
    saveCalendarAppearance({baseColor:'#123456',mode:'dark'})
    assert.equal(readCalendarAppearance('owner',true).baseColor,'#123456')
    assert.equal(readCalendarAppearance('child',false).mode,'light')
    saveCalendarAppearance({baseColor:'#fedcba',mode:'light'},'child')
    assert.equal(readCalendarAppearance('child',false).baseColor,'#fedcba')
    assert.equal(readCalendarAppearance('owner',true).baseColor,'#123456')
  }finally{if(old===undefined)delete globalThis.window;else globalThis.window=old}
})

test('Notes accepts every six-digit color, selects contrasting text, and saves independently per account',()=>{
  assert.equal(normalizeHomeNoteColor('#A012CC'),'#a012cc')
  assert.equal(normalizeHomeNoteColor('bad'),DEFAULT_HOME_NOTE_COLOR)
  assert.deepEqual([homeNotePalette('#000000').background,homeNotePalette('#000000').ink],['#000000','#ffffff'])
  assert.deepEqual([homeNotePalette('#ffffff').background,homeNotePalette('#ffffff').ink],['#ffffff','#000000'])
  assert.equal(homeNotePalette('#ff0000').background,'#ff0000')
  const old=globalThis.window,values=new Map()
  try{
    globalThis.window={localStorage:{getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)}}
    saveCalendarAppearance({baseColor:'#112233',mode:'dark'},'owner')
    saveHomeNoteColor('#0100ff','owner')
    assert.equal(readHomeNoteColor('owner'),'#0100ff')
    assert.equal(readHomeNoteColor('child'),DEFAULT_HOME_NOTE_COLOR)
    assert.equal(readCalendarAppearance('owner').baseColor,'#112233')
  }finally{if(old===undefined)delete globalThis.window;else globalThis.window=old}
})

test('desktop tiles can be resized into skinny three-track columns without shrinking the active height',()=>{
  const layout=normalizeHomeWidgetLayout(null),before=layoutResizableDesktopHomeWidgets(layout)
  const visible=layout.order.filter(id=>!layout.hidden.includes(id))
  for(const id of visible){
    const r=before[id],after=resizeDesktopHomeWidget(before,visible,id,3,r.rows)
    assert.ok(after)
    assert.deepEqual(after[id],{...r,columns:3})
    const normalized=normalizeHomeWidgetLayout({...layout,desktopRects:after})
    assert.deepEqual(layoutResizableDesktopHomeWidgets(normalized),after)
  }
})
