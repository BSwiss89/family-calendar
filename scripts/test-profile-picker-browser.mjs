// Disposable browser fixture: mocked APIs, loopback Vite, no calendar/database.
// npm install --no-save --package-lock=false playwright@1.62.1
// npx playwright install chromium
// node --test scripts/test-profile-picker-browser.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const { chromium, webkit } = await import(process.env.FAMILY_CALENDAR_PLAYWRIGHT_MODULE || 'playwright')
const key = 'family-calendar.profile.v1.legacy.familyadmin'
const html = `<!doctype html><html><head></head><body><div id="root"></div>
<script type="module">
import React, {useState, useCallback} from 'react';
import {createRoot} from 'react-dom/client';
import Picker from '/src/HouseholdProfilePicker.tsx';
import Avatar from '/src/CalendarPersonFilterAvatar.tsx';
import '/src/App.css';
function Fixture() {
  const [revision, setRevision] = useState(0);
  const [switchRequest, setSwitch] = useState(0);
  const [active, setActive] = useState(null);
  const [created, setCreated] = useState([]);
  const change = useCallback((name, id) => setActive({name, id}), []);
  const add = useCallback(person => setCreated(rows => [...rows, person]), []);
  window.refreshPeople = () => setRevision(value => value + 1);
  return React.createElement(React.Fragment, null,
    React.createElement('div', {className:'calendar-app'},
      React.createElement('div', {className:'month-calendar-grid'},
        React.createElement('div', {className:'month-week-days'},
          React.createElement('div', {className:'day', id:'corner-fixture'}, '4'))),
      React.createElement('button', {className:'calendar-mobile-avatar-button', id:'photo-pill'},
        React.createElement(Avatar, {initial:'B',color:'#d49367',image:'qa.svg'})),
      React.createElement('button', {className:'calendar-mobile-avatar-button', id:'plain-pill'},
        React.createElement(Avatar, {initial:'H',color:'#79b3d8',image:null})),
      React.createElement('button', {className:'calendar-mobile-avatar-button', id:'broken-pill'},
        React.createElement(Avatar, {initial:'X',color:'#79b3d8',image:'missing.svg'}))),
    React.createElement('output', {id:'active'}, JSON.stringify(active)),
    React.createElement('output', {id:'created'}, JSON.stringify(created)),
    React.createElement('button', {onClick:()=>setSwitch(n=>n+1)}, 'Switch Profile'),
    React.createElement(Picker, {switchRequest, peopleRevision:revision,
      onProfileChange:change, onProfileCreated:add}));
}
createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode, null,
  React.createElement(Fixture)));
</script></body></html>`

const personalSettingsHtml = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div>
<script type="module">
import React from 'react';
import {createRoot} from 'react-dom/client';
import App from '/src/App.tsx';
import { acknowledgeRelease, releaseAcknowledgementKey } from '/src/releaseNoticeModel.mjs';
import '/src/index.css';
const params = new URLSearchParams(location.search);
const role = params.get('role') || 'child';
const allowedActions = ['calendar.view','recipes.view','lists.view'];
const choresEnabled=params.get('chores')==='1';
if(choresEnabled)allowedActions.push('tasks.view','tasks.completeAssigned');
if (params.get('add') === '1') allowedActions.push('lists.addItems');
if (params.get('manage') === '1') allowedActions.push('settings.manage');
const fixtureHousehold=params.get('household')==='other'?'other-fixture':'fixture';
const account = {memberType:role, choresEnabled, allowedActions, username:'fixturemember', displayName:'Fixture Member',
  linkedPersonName:'Fixture Member', linkedPersonId:1, accountKey:'family-calendar.profile.v1.'+fixtureHousehold+'.member'};
// The unrelated What's New notice is already acknowledged on this fixture device.
acknowledgeRelease(localStorage, releaseAcknowledgementKey(account.accountKey, account.linkedPersonId));
const root=createRoot(document.getElementById('root'));
const renderAccount=actions=>root.render(React.createElement(App, {
  personalAccount:{...account,allowedActions:actions}, protectOwnerSettings:role!=='child',
}));
window.setFixtureActions=renderAccount;
renderAccount(allowedActions);
</script></body></html>`

test('profile lifecycle in the real React picker', {timeout: 210000}, async t => {
  const server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    server: {host: '127.0.0.1', port: 0},
    plugins: [{
      name: 'disposable-profile-fixture',
      configureServer(vite) {
        // Register before Vite's SPA fallback so this never boots the full app.
        vite.middlewares.use('/__profile_fixture', async (_req, res, next) => {
          try {
            res.setHeader('Content-Type', 'text/html')
            res.end(await vite.transformIndexHtml('/__profile_fixture', html))
          } catch (error) { next(error) }
        })
        vite.middlewares.use('/__personal_settings_fixture', async (_req, res, next) => {
          try {
            res.setHeader('Content-Type', 'text/html')
            res.end(await vite.transformIndexHtml('/__personal_settings_fixture', personalSettingsHtml))
          } catch (error) { next(error) }
        })
      },
    }],
  })
  let browser
  try {
    await server.listen()
    browser = await chromium.launch({headless: true, executablePath: process.env.FAMILY_CALENDAR_CHROMIUM || undefined})
    const origin = `http://127.0.0.1:${server.httpServer.address().port}`

    async function fixture({remember = 'person:1', blocked = false, failSync = false} = {}) {
      const context = await browser.newContext({viewport: {width: 390, height: 844}})
      t.after(() => context.close())
      await context.addInitScript(({key, remember, blocked}) => {
        if (remember) localStorage.setItem(key, remember)
        if (blocked) {
          for (const method of ['getItem', 'setItem']) {
            Storage.prototype[method] = () => { throw new DOMException('Storage blocked', 'SecurityError') }
          }
        }
      }, {key, remember, blocked})
      const page = await context.newPage()
      page.setDefaultTimeout(15000)
      page.on('pageerror', error => console.error('Fixture page error:', error.message))
      const state = {
        people: [{id:1, name:'Bobby', color:'#3a82f6', image:null},
          {id:2, name:'Haylee', color:'#ff66aa', image:null}],
        creates: 0, selected: null, failSync,
      }
      await page.route('**/uploads/**', route => route.request().url().endsWith('/qa.svg')
        ? route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="tan"/><circle cx="12" cy="10" r="6" fill="brown"/></svg>'})
        : route.fulfill({status:404,body:''}))
      await page.route('**/api/**', async route => {
        const path = new URL(route.request().url()).pathname
        const send = (json, status = 200) => route.fulfill({status, json})
        if (path === '/api/auth/status') {
          return send({enabled:true, authenticated:true, username:'familyadmin'})
        }
        if (path === '/api/people' && route.request().method() === 'GET') return send(state.people)
        if (path === '/api/people' && route.request().method() === 'POST') {
          state.uploadBody = route.request().postDataBuffer()
          state.creates++
          const person = {id:3, name:'New member', color:'#3a82f6', image:null}
          state.people.push(person)
          return send(person)
        }
        if (path === '/api/auth/device-profile') {
          if (state.failSync) return send({error:'Temporary device save failure'}, 503)
          state.selected = route.request().postDataJSON()
          return send({ok:true})
        }
        throw new Error(`Unexpected API: ${path}`)
      })
      await page.goto(origin + '/__profile_fixture')
      return {page, state}
    }

    async function active(page, name, id) {
      await page.waitForFunction(expected =>
        document.querySelector('#active')?.textContent === JSON.stringify(expected), {name, id}, {timeout:15000})
    }

    await t.test('rename updates the active label; deletion clears it and requires a new choice', async () => {
      const {page, state} = await fixture()
      await active(page, 'Bobby', 1)
      state.people[0].name = 'Robert'
      await page.evaluate(() => window.refreshPeople())
      await active(page, 'Robert', 1)
      state.people = state.people.filter(person => person.id !== 1)
      await page.evaluate(() => window.refreshPeople())
      await active(page, null, null)
      await page.getByRole('heading', {name:"Who's using the calendar?"}).waitFor()
      assert.equal(await page.getByRole('button', {name:'Robert Personal profile'}).count(), 0)
      await page.getByRole('button', {name:'Haylee Personal profile'}).click()
      await active(page, 'Haylee', 2)
      assert.deepEqual(state.selected, {kind:'person', personId:2})
    })

    for (const blocked of [false, true]) {
      await t.test(`create updates the app without reloading (storage blocked=${blocked})`, async () => {
        const {page, state} = await fixture({remember:null, blocked})
        await page.evaluate(() => { window.navigationSentinel = 'still here' })
        await page.getByRole('button', {name:'Create Profile New household member'}).click()
        await page.getByLabel('Profile name', {exact:true}).fill('New member')
        if (!blocked) {
          const png = await page.evaluate(() => {
            const canvas = document.createElement('canvas')
            canvas.width = 2048
            canvas.height = 1024
            return canvas.toDataURL('image/png').split(',')[1]
          })
          const largePhoto = Buffer.concat([Buffer.from(png, 'base64'), Buffer.alloc(21 * 1024 * 1024)])
          await page.getByLabel('Profile photo (optional)').setInputFiles({name:'large.png', mimeType:'image/png', buffer:largePhoto})
        }
        await page.getByRole('button', {name:'Create & Continue'}).click()
        await active(page, 'New member', 3)
        assert.equal(state.creates, 1)
        if (!blocked) {
          assert.match(state.uploadBody.toString('latin1'), /filename="profile-photo\.(webp|jpg)"/)
          assert.ok(state.uploadBody.length < 1024 * 1024)
        }
        assert.equal(await page.evaluate(() => window.navigationSentinel), 'still here')
        assert.equal(JSON.parse(await page.locator('#created').textContent())[0].id, 3)
        if (blocked) {
          await page.getByRole('status').filter({hasText:'cannot remember'}).waitFor()
          state.people.find(person => person.id === 3).name = 'Renamed member'
          await page.evaluate(() => window.refreshPeople())
          await active(page, 'Renamed member', 3)
        }
      })
    }

    await t.test('a created profile survives a failed device save without being submitted twice', async () => {
      const {page, state} = await fixture({remember:null, failSync:true})
      await page.getByRole('button', {name:'Create Profile New household member'}).click()
      await page.getByLabel('Profile name', {exact:true}).fill('New member')
      await page.getByRole('button', {name:'Create & Continue'}).click()
      await page.getByRole('alert').filter({hasText:'Profile created.'}).waitFor()
      assert.equal(JSON.parse(await page.locator('#created').textContent())[0].id, 3)
      state.failSync = false
      await page.getByRole('button', {name:'New member Personal profile'}).click()
      await active(page, 'New member', 3)
      assert.equal(state.creates, 1)
    })
    await t.test('four rounded month corners and photo/initial pill placement match the requested phone layout', async () => {
      const {page} = await fixture()
      await active(page, 'Bobby', 1)
      await page.locator('#photo-pill img').waitFor()
      await page.waitForFunction(() => document.querySelector('#photo-pill img')?.naturalWidth > 0)
      await page.waitForFunction(() => !document.querySelector('#broken-pill img'))
      const layout = await page.evaluate(() => {
        const day = getComputedStyle(document.querySelector('#corner-fixture'))
        const face = document.querySelector('#photo-pill span')
        const image = face.querySelector('img').getBoundingClientRect()
        const letter = document.createRange()
        letter.selectNodeContents(face.firstChild)
        const text = letter.getBoundingClientRect()
        return {
          corners:[day.borderTopLeftRadius,day.borderTopRightRadius,day.borderBottomRightRadius,day.borderBottomLeftRadius],
          photoWidth:image.width,letterEndsBeforePhoto:text.right <= image.left,
          plain:getComputedStyle(document.querySelector('#plain-pill span')).justifyContent,
          broken:getComputedStyle(document.querySelector('#broken-pill span')).justifyContent,
        }
      })
      assert.deepEqual(layout.corners, ['10px','10px','10px','10px'])
      assert.equal(layout.photoWidth, 24)
      assert.equal(layout.letterEndsBeforePhoto, true)
      assert.equal(layout.plain, 'center')
      assert.equal(layout.broken, 'center')
    })

    await t.test('personal Settings are shared by Owner and Adult; page menu stays navigation-only', async () => {
      const mobileBrowser = await webkit.launch({headless:true})
      try {
        for (const scenario of [
          {label:'mobile read-only Child', driver:mobileBrowser, mobile:true, role:'child', add:false, manage:false},
          {label:'mobile add-only Child', driver:mobileBrowser, mobile:true, role:'child', add:true, manage:false},
          {label:'desktop Child', driver:browser, mobile:false, role:'child', add:false, manage:true},
          {label:'mobile Adult', driver:mobileBrowser, mobile:true, role:'adult', add:false, manage:false},
          {label:'mobile Owner', driver:mobileBrowser, mobile:true, role:'owner', add:false, manage:false},
          {label:'desktop Adult', driver:browser, mobile:false, role:'adult', add:false, manage:true},
        ]) {
          const context = await scenario.driver.newContext(scenario.mobile
            ? {viewport:{width:390,height:844},isMobile:true,hasTouch:true}
            : {viewport:{width:1280,height:900}})
          try {
            const page = await context.newPage()
            page.setDefaultTimeout(15000)
            const requests = []
            let logoutAttempts = 0
            const token = 'a'.repeat(64)
            const ownerRequests = []
            await page.route('**/*', route => new URL(route.request().url()).origin === origin
              ? route.continue() : route.abort())
            await page.route(origin + '/api/**', route => {
              const url = new URL(route.request().url())
              const method = route.request().method()
              const send = (json, status=200) => route.fulfill({status,json})
              if (url.pathname === '/api/auth/logout') {
                requests.push(method)
                logoutAttempts++
                if (scenario.label === 'mobile read-only Child' && logoutAttempts === 1)
                  return send({error:'Temporary failure'},503)
                if (scenario.label === 'mobile add-only Child') return send({error:'Already signed out'},401)
                return send({ok:true})
              }
              if (url.pathname === '/api/auth/status')
                return send({enabled:true,authenticated:true,username:'fixturemember',personalProfileLocked:true})
              if (url.pathname === '/api/households')
                return send({households:[{householdId:'fixture-home',displayName:'Fixture household',role:scenario.role==='owner'?'owner':'member'}],selectedHouseholdId:'fixture-home'})
              if (url.pathname === '/api/shared-events/recipients') return send({recipients:[]})
              if (url.pathname === '/api/households/settings-pin') return send({pinEnabled:scenario.role==='adult'})
              if (url.pathname === '/api/households/settings-unlock') {
                if(scenario.role==='adult'&&route.request().postDataJSON().pin!=='0123')return send({error:'Wrong PIN'},403)
                return send({token,idleMinutes:30})
              }
              if (url.pathname === '/api/households/settings-lock') return send({ok:true})
              if (url.pathname === '/api/households/child-list-addition') throw new Error('Old list permission interface must not be called')
              if (/^\/api\/households\/(members|member-invitations|member-access|people)(?:\/|$)/.test(url.pathname)) {
                ownerRequests.push(url.pathname)
                if (scenario.role==='child' || route.request().headers()['x-family-settings-visit']!==token) return send({error:'Forbidden'},403)
                const members = [
                  {userId:1,username:'fixtureowner',displayName:'Fixture Owner',role:'owner',memberType:'owner',linkedPersonId:1,linkedPersonName:'Fixture Member',allowedActions:[]},
                  {userId:2,username:'fixtureadult',displayName:'Fixture Adult',role:'member',memberType:'adult',linkedPersonId:2,linkedPersonName:'Fixture Adult',allowedActions:[]},
                  {userId:3,username:'fixturechild',displayName:'Fixture Child',role:'member',memberType:'child',linkedPersonId:3,linkedPersonName:'Fixture Child',allowedActions:['lists.view']},
                ]
                if(url.pathname.endsWith('/members')) return send({members})
                if(url.pathname.endsWith('/member-invitations')) return send({invitations:[]})
                if(url.pathname.endsWith('/member-access')) return send({members,availablePeople:[{id:1,name:'Fixture Member'},{id:2,name:'Fixture Adult'},{id:3,name:'Fixture Child'}]})
                return send({error:'Unexpected administration request'},403)
              }
              if (url.pathname === '/api/people') return send([{id:1,name:'Fixture Member',color:'#123456',image:null}])
              if (['/api/events','/api/lists','/api/shopping-stores','/api/recipes','/api/meal-plans','/api/meal-plan-items'].includes(url.pathname)) return send([])
              return send({error:'Not available in fixture'},404)
            })
            await page.route(origin + '/login', route => route.fulfill({contentType:'text/html',body:'<h1>Sign in</h1>'}))
            await page.goto(origin + '/__personal_settings_fixture?role=' + scenario.role + '&add=' + Number(scenario.add) + '&manage=' + Number(scenario.manage))
            await page.getByRole('heading',{name:'Home',exact:true}).waitFor()
            if (scenario.mobile) {
              await page.getByRole('button',{name:/Open page menu/}).tap()
              const menu=page.getByRole('dialog',{name:'Choose a page'})
              await menu.waitFor()
              assert.equal(await menu.getByRole('button',{name:'Settings',exact:true}).count(),0,scenario.label)
              await menu.getByRole('button',{name:'Home',exact:true}).tap()
              const plus=page.getByRole('button',{name:/Tap for Quick Add/})
              assert.equal((await plus.textContent()).trim(),'+',scenario.label)
              await plus.tap()
              const quickAdd=page.getByRole('dialog',{name:'Quick Add actions'})
              await quickAdd.waitFor()
              const options=quickAdd.locator('.quick-add-option strong')
              const expected=scenario.role==='child' ? (scenario.add?['Add List Item','Settings']:['Settings'])
                : ['Add Event','Create List','Add List Item','Add Recipe','Analyze Photo','Take Photo','Settings','Ask Arney']
              assert.deepEqual(await options.allTextContents(),expected,scenario.label)
              // Simulate the verified identity prop refreshing after a grant/revoke:
              // the same blue + and open sheet must reflect the latest actions.
              if(scenario.label==='mobile read-only Child'){
                const reads=['calendar.view','recipes.view','lists.view']
                async function updateActions(actions,labels){
                  await page.evaluate(value=>window.setFixtureActions(value),actions)
                  await page.waitForFunction(expected=>JSON.stringify([...document.querySelectorAll('.quick-add-actions-sheet .quick-add-option strong')].map(node=>node.textContent))===JSON.stringify(expected),labels)
                  assert.equal((await plus.textContent()).trim(),'+')
                }
                await updateActions([...reads,'lists.addItems'],['Add List Item','Settings'])
                await updateActions([...reads,'events.create','lists.edit','recipes.edit'],['Add Event','Create List','Add List Item','Add Recipe','Settings'])
                await updateActions(reads,['Settings'])
              }
              await quickAdd.getByRole('button',{name:/Settings/}).tap()
            } else {
              await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Settings',exact:true}).click()
            }
            const settings = page.getByRole('dialog',{name:'Settings',exact:true})
            if (scenario.role === 'child') {
              await settings.getByText('Signed in as @fixturemember',{exact:true}).waitFor()
              assert.equal(await settings.getByRole('button').count(),3,scenario.label + ': only Close, Appearance and Sign out')
              await settings.getByRole('button',{name:'Appearance',exact:true}).click()
              await settings.getByRole('button',{name:'Rose',exact:true}).click()
              await settings.getByRole('button',{name:'Dark',exact:true}).click()
              assert.equal(await page.evaluate(()=>document.documentElement.style.getPropertyValue('--fc-base-color')),'#f2dce3')
              assert.equal(await page.evaluate(()=>document.documentElement.dataset.calendarAppearance),'dark')
              assert.equal(await settings.getByRole('button',{name:/Household|Settings PIN|Manage People|Customize Home/i}).count(),0)
              await settings.getByRole('button',{name:'Appearance',exact:true}).click()
              assert.equal(await settings.getByRole('button',{name:/Switch|Manage People|Customize|Household|Invitations|Arney|Shopping Stores|PIN/i}).count(),0,scenario.label)
              assert.deepEqual(ownerRequests,[])
              await settings.getByRole('button',{name:'Sign out',exact:true}).click()
              if (scenario.label === 'mobile read-only Child') {
                await settings.getByRole('alert').filter({hasText:'Could not sign out'}).waitFor()
                assert.equal(new URL(page.url()).pathname,'/__personal_settings_fixture')
                await settings.getByRole('button',{name:'Sign out',exact:true}).click()
              }
              await page.waitForURL(origin + '/login')
              assert.deepEqual(requests,scenario.label === 'mobile read-only Child' ? ['POST','POST'] : ['POST'])
            } else {
              if (scenario.role==='adult') {
                await settings.getByLabel('Settings PIN',{exact:true}).fill('0123')
                await settings.getByRole('button',{name:'Unlock settings',exact:true}).click()
              }
              for (const name of ['Switch account · @fixturemember',scenario.role==='adult'?'Settings PIN · On':'Settings PIN · Off','Household & Members','Invitations','Arney Voice Settings','Manage People','Customize Home','Shopping Stores']) {
                const button=settings.getByRole('button',{name,exact:true})
                await button.waitFor()
                assert.equal(await button.isEnabled(),true,scenario.label + ': ' + name)
              }
              await settings.getByRole('button',{name:'Household & Members',exact:true}).click()
              const household=page.getByRole('region',{name:'Household & Members settings'})
              await household.getByRole('heading',{name:'Fixture household',exact:true}).waitFor()
              const child=household.getByRole('region',{name:'Account settings for Fixture Child'})
              await child.waitFor()
              await child.getByRole('button',{name:'Save permission',exact:true}).waitFor()
              const adult=household.getByRole('region',{name:'Account settings for Fixture Adult'})
              assert.equal(await adult.getByRole('button',{name:'Save permission',exact:true}).count(),0)
              assert.ok(ownerRequests.includes('/api/households/member-access'))
              await household.getByRole('button',{name:'Back to Settings'}).click()
              await settings.getByRole('button',{name:'Close settings',exact:true}).click()
              if (scenario.mobile) {
                await page.getByRole('button',{name:/Open page menu/}).tap()
                await page.getByRole('dialog',{name:'Choose a page'}).getByRole('button',{name:'Lists',exact:true}).tap()
              } else {
                await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:/Lists$/}).click()
              }
              await page.getByRole('heading',{name:'Lists',exact:true}).waitFor()
              assert.equal(await page.locator('.child-list-access').count(),0,'Lists must not contain child permission settings')
              assert.deepEqual(requests,[])
            }
            t.diagnostic(scenario.label + ': Settings navigation and role checks PASS')
          } finally { await context.close() }
        }
      } finally { await mobileBrowser.close() }
    })

    await t.test('desktop Home fits one screen, widget visibility/sizes, appearance and condition artwork',async()=>{
      const context=await browser.newContext({viewport:{width:1280,height:800}})
      try{
        const page=await context.newPage();page.setDefaultTimeout(15000)
        await page.addInitScript(()=>localStorage.setItem('family-calendar-home-zip','77520'))
        await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort())
        await page.route('https://geocoding-api.open-meteo.com/**',route=>route.fulfill({json:{results:[{latitude:29.7,longitude:-95}]},headers:{'Access-Control-Allow-Origin':'*'}}))
        await page.route('https://api.open-meteo.com/**',route=>route.fulfill({json:{current:{temperature_2m:71,apparent_temperature:70,weather_code:61,is_day:1},daily:{temperature_2m_max:[75],temperature_2m_min:[60],precipitation_probability_max:[80]}},headers:{'Access-Control-Allow-Origin':'*'}}))
        await page.route(origin+'/api/**',route=>{
          const url=new URL(route.request().url()),send=(json,status=200)=>route.fulfill({json,status})
          if(url.pathname==='/api/auth/status')return send({enabled:true,authenticated:true,username:'fixturemember',personalProfileLocked:true})
          if(url.pathname==='/api/households')return send({households:[{householdId:'fixture-home',displayName:'Fixture Household',role:'owner'}],selectedHouseholdId:'fixture-home'})
          if(url.pathname==='/api/households/settings-pin')return send({pinEnabled:false})
          if(url.pathname==='/api/households/settings-unlock')return send({token:'a'.repeat(64),idleMinutes:30})
          if(url.pathname==='/api/households/settings-lock')return send({ok:true})
          if(url.pathname==='/api/people')return send([{id:1,name:'Fixture Member',color:'#123456',image:null}])
          if(url.pathname==='/api/family-daily-note')return send({day:'2027-01-01',text:'Remember the milk',revision:1})
          if(url.pathname==='/api/lists')return send([{id:1,name:'Groceries',items:[{id:1,list_id:1,text:'Milk',completed:false}]},{id:2,name:'Hardware',items:[]}])
          if(url.pathname==='/api/events')return send([{id:77,date:new Date().toISOString().slice(0,10),endDate:null,title:'Family dinner',time:'18:00',endTime:'19:00',person:null,notes:null,location:null,batchId:null,people:[],repeatUnit:null,repeatInterval:null,repeatEndType:null,repeatEndDate:null,repeatCount:null,exceptions:[]}])
          if(['/api/events','/api/lists','/api/shopping-stores','/api/recipes','/api/meal-plans','/api/meal-plan-items'].includes(url.pathname))return send([])
          return send({error:'Not available'},404)
        })
        await page.goto(origin+'/__personal_settings_fixture?role=owner')
        await page.getByRole('heading',{name:'Home',exact:true}).waitFor()
        const grid=page.locator('.home-widget-grid'),tiles=grid.locator('.home-widget:visible')
        await page.locator('.weather-scene-rain line').first().waitFor()
        assert.ok(await page.locator('.weather-scene-rain line').count()>=20,'Rain is represented by falling drops, not a cloud-only icon')
        assert.equal(await page.locator('.home-weather-condition-label').innerText(),'Rain')
        async function verifyFit(expected){
          assert.equal(await tiles.count(),expected)
          const layout=await grid.evaluate(el=>({viewport:innerHeight,document:document.documentElement.scrollHeight,
            grid:el.getBoundingClientRect().toJSON(),tiles:[...el.querySelectorAll('.home-widget:not([hidden])')].map(x=>x.getBoundingClientRect().toJSON())}))
          assert.ok(layout.document<=layout.viewport+2,'Home must not scroll the desktop page')
          assert.ok(layout.tiles.every(rect=>rect.bottom<=layout.viewport+1&&rect.y>=0&&rect.height>0),'All visible tiles fit on one screen')
          return layout
        }
        const normal=await verifyFit(6)
        assert.equal(await grid.locator('.home-widget-week').isVisible(),false)
        assert.equal(await grid.locator('.home-widget-photos').isVisible(),false)
        const listRow=grid.locator('.home-list-preview-item').first()
        await listRow.waitFor()
        const row=await listRow.boundingBox(),listArea=await grid.locator('.home-list-preview').boundingBox()
        assert.ok(row.width>=listArea.width-2,'List previews fill the whole widget width')
        const weatherNoScroll=await grid.locator('.home-widget-weather > .home-weather').evaluate(el=>{const rect=el.getBoundingClientRect();return {overflow:getComputedStyle(el).overflowY,bounds:[...el.querySelectorAll('.home-weather-temperature,.home-weather-condition-label,.home-weather-detail-pill,.home-weather-source')].map(node=>node.getBoundingClientRect().bottom),bottom:rect.bottom}})
        assert.equal(weatherNoScroll.overflow,'hidden')
        assert.ok(weatherNoScroll.bounds.every(bottom=>bottom<=weatherNoScroll.bottom+1),'Weather details fit, not just clipped')
        assert.equal(new Set(normal.tiles.map(rect=>Math.round(rect.top))).size,2,'Default desktop dashboard is two rows')
        await page.setViewportSize({width:1920,height:1080})
        await verifyFit(6)
        await page.setViewportSize({width:1280,height:800})
        await verifyFit(6)
        const notes=page.locator('.home-widget-notes')
        await page.waitForFunction(()=>document.querySelector('.home-widget-notes textarea')?.value==='Remember the milk')
        assert.equal(await notes.locator('textarea').inputValue(),'Remember the milk')
        const oval=notes.locator('.home-note-oval')
        const shape=await oval.evaluate(el=>({radius:getComputedStyle(el).borderTopLeftRadius,shadow:getComputedStyle(el).boxShadow,background:getComputedStyle(el).backgroundColor}))
        assert.match(shape.radius,/%/,'Notes uses independent oval shape rather than square paper');assert.notEqual(shape.shadow,'none')
        const baseBefore=await page.evaluate(()=>document.documentElement.style.getPropertyValue('--fc-base-color'))
        await notes.getByRole('button',{name:'Notes settings',exact:true}).click()
        const noteSettings=page.getByRole('dialog',{name:'Notes settings',exact:true})
        await noteSettings.getByLabel('Notes color',{exact:true}).fill('#06142f')
        assert.equal(await noteSettings.getByLabel('Notes hex color').count(),0,'No manual hex entry')
        await noteSettings.getByRole('button',{name:'Done',exact:true}).click()
        assert.equal(await oval.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(6, 20, 47)')
        assert.equal(await notes.locator('textarea').evaluate(el=>getComputedStyle(el).color),'rgb(255, 255, 255)')
        assert.equal(await page.evaluate(()=>document.documentElement.style.getPropertyValue('--fc-base-color')),baseBefore,'Notes color is independent')
        assert.equal(await notes.locator('textarea').inputValue(),'Remember the milk')
        const nav=page.getByRole('navigation',{name:'Main navigation'})
        await nav.getByRole('button',{name:'Settings',exact:true}).click()
        const settings=page.getByRole('dialog',{name:'Settings'})
        await settings.getByRole('button',{name:'Appearance',exact:true}).click()
        const todayTile=grid.locator('.home-widget-today')
        const oldTileColor=await todayTile.evaluate(el=>getComputedStyle(el).backgroundColor)
        await settings.getByRole('button',{name:'Sage',exact:true}).click()
        const sageTile=await todayTile.evaluate(el=>({background:getComputedStyle(el).backgroundColor,border:getComputedStyle(el).borderTopColor,shadow:getComputedStyle(el).boxShadow}))
        assert.notEqual(sageTile.background,oldTileColor);assert.notEqual(sageTile.background,sageTile.border);assert.notEqual(sageTile.shadow,'none')
        assert.equal(await page.evaluate(()=>document.documentElement.style.getPropertyValue('--fc-base-color')),'#d7e5d4')
        await settings.getByRole('button',{name:'Dark',exact:true}).click()
        assert.equal(await page.evaluate(()=>document.documentElement.dataset.calendarAppearance),'dark')
        assert.equal(await notes.locator('textarea').evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)','Oval color remains visible behind the note field')
        assert.equal(await oval.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(6, 20, 47)','Global dark mode does not override Notes color')
        const darkCanvas=await page.locator('.calendar-app').evaluate(el=>getComputedStyle(el).backgroundColor)
        assert.ok(darkCanvas!=='rgb(239, 231, 218)')
        await settings.getByRole('button',{name:'Customize Home',exact:true}).click()
        const widgets=page.locator('.home-widget-visibility')
        await widgets.waitFor()
        await widgets.getByRole('button',{name:'Notes',exact:true}).click()
        assert.equal(await notes.isVisible(),false)
        await verifyFit(5)
        await widgets.getByRole('button',{name:'Notes',exact:true}).click()
        assert.equal(await notes.locator('textarea').inputValue(),'Remember the milk')
        await verifyFit(6)
        const weatherTile=grid.locator('.home-widget-weather'),handle=grid.getByRole('button',{name:'Resize weather widget'})
        await handle.waitFor()
        assert.equal(await grid.getByRole('button',{name:/Change weather card width/}).count(),0,'Desktop uses resize handle instead of preset buttons')
        const before=await weatherTile.boundingBox(),beforeToday=await todayTile.boundingBox(),board=await grid.boundingBox(),grip=await handle.boundingBox()
        const anchorBefore=await weatherTile.evaluate(el=>[el.style.gridColumn.split('/')[0].trim(),el.style.gridRow.split('/')[0].trim()])
        await page.mouse.move(grip.x+grip.width/2,grip.y+grip.height/2)
        await page.mouse.down()
        await page.mouse.move(grip.x+grip.width/2+board.width/24*2,grip.y+grip.height/2+board.height/24,{steps:8})
        await page.mouse.up()
        await page.waitForFunction(()=>!document.querySelector('.home-widget-grid-resizing'))
        const anchorAfter=await weatherTile.evaluate(el=>[el.style.gridColumn.split('/')[0].trim(),el.style.gridRow.split('/')[0].trim()])
        assert.deepEqual(anchorAfter,anchorBefore,'Grid anchor stays fixed during resize')
        await page.waitForTimeout(250)
        const resized=await weatherTile.boundingBox(),afterToday=await todayTile.boundingBox(),boardAfter=await grid.boundingBox()
        t.diagnostic(JSON.stringify({before,resized,board,boardAfter,anchorBefore,anchorAfter}))
        assert.ok(resized.width>before.width+board.width/24,'Dragged width stays where dropped')
        assert.ok(resized.height>before.height+board.height/48,'Dragged height stays where dropped')
        assert.ok(Math.abs((resized.x-boardAfter.x)-(before.x-board.x))<2&&Math.abs((resized.y-boardAfter.y)-(before.y-board.y))<2,'Top-left is anchored within the fixed grid')
        assert.ok(afterToday.x!==beforeToday.x||afterToday.y!==beforeToday.y||afterToday.width!==beforeToday.width,'Neighbor reflows')
        const fitted=await verifyFit(6)
        for(let i=0;i<fitted.tiles.length;i++)for(let j=i+1;j<fitted.tiles.length;j++){const a=fitted.tiles[i],b=fitted.tiles[j];assert.ok(a.right<=b.left+1||b.right<=a.left+1||a.bottom<=b.top+1||b.bottom<=a.top+1,'Tiles do not overlap')}
        const topGrip=grid.getByRole('button',{name:'Move weather widget'})
        const top=await topGrip.boundingBox()
        const originalSpan=await weatherTile.evaluate(el=>[el.style.gridColumn.split('span ')[1],el.style.gridRow.split('span ')[1]])
        await page.mouse.move(top.x+top.width/2,top.y+top.height/2)
        await page.mouse.down()
        await page.mouse.move(top.x+top.width/2+board.width/24*7,top.y+top.height/2+board.height/24*3,{steps:12})
        await page.mouse.up()
        await page.waitForFunction(()=>!document.querySelector('.home-widget-grid-resizing'))
        const moved=await weatherTile.evaluate(el=>[el.style.gridColumn,el.style.gridRow])
        assert.equal(moved[0],`8 / span ${originalSpan[0]}`,'Drop freely across other columns')
        assert.equal(moved[1],`4 / span ${originalSpan[1]}`,'Drop freely across other rows')
        const skinnyHandle=grid.getByRole('button',{name:'Resize notes widget'})
        await skinnyHandle.focus()
        for(let step=0;step<24;step++)await skinnyHandle.press('ArrowLeft')
        assert.match(await notes.evaluate(el=>el.style.gridColumn),/span 3$/,'Desktop Notes can shrink to a narrow column')
        const movedFit=await verifyFit(6)
        for(let i=0;i<movedFit.tiles.length;i++)for(let j=i+1;j<movedFit.tiles.length;j++){const a=movedFit.tiles[i],b=movedFit.tiles[j];assert.ok(a.right<=b.left+1||b.right<=a.left+1||a.bottom<=b.top+1||b.bottom<=a.top+1,'Moved tiles do not overlap')}
        await page.getByRole('button',{name:'Done Editing',exact:true}).click()
        assert.equal(await handle.count(),0)
        const savedSize=await weatherTile.evaluate(el=>[el.style.gridColumn,el.style.gridRow])
        await page.reload()
        await page.getByRole('heading',{name:'Home',exact:true}).waitFor()
        assert.equal(await page.evaluate(()=>document.documentElement.dataset.calendarAppearance),'dark')
        assert.equal(await page.evaluate(()=>document.documentElement.style.getPropertyValue('--fc-base-color')),'#d7e5d4')
        assert.deepEqual(await weatherTile.evaluate(el=>[el.style.gridColumn,el.style.gridRow]),savedSize,'Dragged size persists after reload')
        assert.equal(await oval.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(6, 20, 47)','Notes color persists after refresh')
        await verifyFit(6)
        await nav.getByRole('button',{name:'Settings',exact:true}).click()
        await page.getByRole('dialog',{name:'Settings'}).getByRole('button',{name:'Customize Home',exact:true}).click()
        await widgets.getByRole('button',{name:'Week View',exact:true}).click()
        await widgets.getByRole('button',{name:'Photo Collage',exact:true}).click()
        await verifyFit(8)
        assert.equal(await grid.locator('.home-week-day').count(),7)
        assert.equal(await grid.locator('.home-widget-week').getByText('Family dinner',{exact:true}).count(),1)
        await page.getByRole('button',{name:'Done Editing',exact:true}).click()
        const collage=grid.locator('.home-widget-photos')
        await collage.getByLabel('Choose collage photos').setInputFiles({name:'fixture.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0HsAAAAASUVORK5CYII=','base64')})
        await collage.locator('.home-photo-collage img').first().waitFor()
        assert.equal(await collage.locator('.home-photo-collage img').count(),1)
        await page.reload()
        await page.getByRole('heading',{name:'Home',exact:true}).waitFor()
        await collage.locator('.home-photo-collage img').first().waitFor()
        await verifyFit(8)
        await page.goto(origin+'/__personal_settings_fixture?role=owner&household=other')
        await collage.getByText(/Choose up to six family photos/).waitFor()
        assert.equal(await collage.locator('img').count(),0,'Another household cannot see the local collage')
        await page.goto(origin+'/__personal_settings_fixture?role=owner')
        await collage.locator('.home-photo-collage img').first().waitFor()
        await collage.getByRole('button',{name:'Remove Photos',exact:true}).click()
        await collage.getByText(/Choose up to six family photos/).waitFor()
        await nav.getByRole('button',{name:/Calendar$/}).click()
        await page.locator('.calendar-panel').first().waitFor()
        assert.equal(await page.locator('.calendar-app').evaluate(el=>getComputedStyle(el).backgroundColor),darkCanvas)
      }finally{await context.close()}
      t.diagnostic('Desktop Home grid, appearance persistence, weather precipitation and widget controls PASS')
    })

    await t.test('Chore navigation, creation, independent completion and live Child grant changes', async () => {
      const mobileBrowser=await webkit.launch({headless:true})
      const today='2026-12-27',tomorrow='2026-12-28'
      const people=[{id:1,name:'Fixture Member',color:'#4e72a2'},{id:2,name:'Fixture Sibling',color:'#5b9b79'}]
      const row=(id,person,day,completedAt=null)=>({seriesId:id,assignedPersonId:person.id,assignedName:person.name,
        assignedRetired:0,title:'Feed pets',notes:'One scoop',kind:'chore',startDate:today,endDate:null,repeat:'daily',
        weekdaysMask:0,dueTime:'08:00',routineSlot:null,stoppedFrom:null,date:day,completedAt,canComplete:person.id===1})
      try{for(const scenario of [
        {role:'owner',driver:mobileBrowser,mobile:true},
        {role:'child',driver:mobileBrowser,mobile:true},
        {role:'adult',driver:browser,mobile:false},
      ]){
        const ctx=await scenario.driver.newContext(scenario.mobile?{viewport:{width:390,height:844},isMobile:true,hasTouch:true}:{viewport:{width:1280,height:900}})
        try{
          const page=await ctx.newPage();page.setDefaultTimeout(15000)
          const manager=scenario.role!=='child'
          let completed=null,siblingCompleted=null,created=false,futureEdited=false
          let extraProfiles=scenario.mobile?[]:[{id:3,name:'Fixture Adult',color:'#f2a15b'},{id:4,name:'Fixture Fourth',color:'#a575b7'}]
          const layoutPeople=()=>[...people,...extraProfiles]
          const posts=[]
          await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort())
          await page.route(origin+'/api/**',route=>{
            const url=new URL(route.request().url()),method=route.request().method()
            const send=(json,status=200)=>route.fulfill({json,status})
            if(url.pathname==='/api/auth/status')return send({enabled:true,authenticated:true,username:'fixturemember',personalProfileLocked:true})
            if(url.pathname==='/api/households')return send({households:[{householdId:'fixture-home',displayName:'Fixture Household',role:manager?'owner':'member'}],selectedHouseholdId:'fixture-home'})
            if(url.pathname==='/api/households/settings-pin')return send({pinEnabled:false})
            if(url.pathname==='/api/households/settings-lock')return send({ok:true})
            if(url.pathname==='/api/people')return send(layoutPeople().map(p=>({...p,image:null})))
            if(url.pathname==='/api/family-chores'&&method==='GET'){
              const startDate=url.searchParams.get('startDate')||today,endDate=url.searchParams.get('endDate')||today
              const rows=[{...row(1,people[0],today,completed),stoppedFrom:futureEdited?tomorrow:null},{...row(2,people[1],today,siblingCompleted),title:'Pack bag',kind:'routine',dueTime:null,routineSlot:'evening'},futureEdited?{...row(4,people[1],tomorrow),title:'Refill bowls',repeat:'weekly',weekdaysMask:2,startDate:tomorrow}:row(1,people[0],tomorrow)]
              if(created)rows.push({...row(3,people[0],today),title:'Wash dishes',notes:'',dueTime:null})
              return send({today,range:{startDate,endDate},canManage:manager,people:layoutPeople().map(person=>({...person,image:null})),
                rows:rows.filter(r=>r.date>=startDate&&r.date<=endDate).map(r=>({...r,canComplete:manager||r.canComplete,canReopen:manager||(r.canComplete&&r.completedAt!==null)}))})
            }
            if(url.pathname.startsWith('/api/family-chores')&&method==='POST'){
              const payload=route.request().postDataJSON()
              posts.push({path:url.pathname,payload})
              if(url.pathname==='/api/family-chores'&&manager){
                assert.equal(payload.title,'Wash dishes');assert.equal(payload.repeat,'daily');assert.deepEqual(payload.assignedPersonIds,[1])
                created=true;return send({created:[{seriesId:3,assignedPersonId:1}]},201)
              }
              if(url.pathname==='/api/family-chores/edit-future'&&manager){
                assert.equal(payload.seriesId,1);assert.equal(payload.fromDate,tomorrow)
                assert.equal(payload.draft.title,'Refill bowls');assert.equal(payload.draft.startDate,tomorrow)
                assert.equal(payload.draft.repeat,'weekly');assert.deepEqual(payload.draft.weekdays,[1]);assert.deepEqual(payload.draft.assignedPersonIds,[2])
                futureEdited=true;return send({seriesId:1,fromDate:tomorrow,created:[{seriesId:4,assignedPersonId:2}]})
              }
              if(url.pathname==='/api/family-chores/complete'){
                assert.equal(payload.date,today)
                if(payload.seriesId===2&&manager)siblingCompleted=12345
                else{assert.equal(payload.seriesId,1);completed=12345}
                return send({completed:true})
              }
              if(url.pathname==='/api/family-chores/reopen'){
                assert.equal(payload.date,today)
                if(payload.seriesId===2&&manager)siblingCompleted=null
                else{assert.equal(payload.seriesId,1);completed=null}
                return send({reopened:true})
              }
              return send({error:'Denied'},403)
            }
            if(['/api/events','/api/lists','/api/shopping-stores','/api/recipes','/api/meal-plans','/api/meal-plan-items'].includes(url.pathname))return send([])
            return send({error:'Not available'},404)
          })
          await page.goto(origin+'/__personal_settings_fixture?role='+scenario.role+'&chores=1')
          await page.getByRole('heading',{name:'Home',exact:true}).waitFor()
          if(scenario.mobile){
            const plus=page.getByRole('button',{name:/Tap for Quick Add/})
            assert.equal((await plus.textContent()).trim(),'+')
            await plus.tap()
            const quick=page.getByRole('dialog',{name:'Quick Add actions'})
            await quick.waitFor()
            assert.equal(await quick.getByRole('button',{name:/Add Chore/}).count(),manager?1:0)
            if(manager){
              await quick.getByRole('button',{name:/Add Chore/}).tap()
              const initialModal=page.getByRole('dialog',{name:'Chore editor'})
              await initialModal.waitFor()
              await initialModal.getByRole('button',{name:'Cancel',exact:true}).click()
            }else{
              // Dismiss outside the sheet, then use the existing page selector.
              await page.locator('.quick-add-overlay').tap({position:{x:8,y:8}})
              await page.getByRole('button',{name:/Open page menu/}).tap()
              await page.getByRole('dialog',{name:'Choose a page'}).getByRole('button',{name:'Chores',exact:true}).tap()
            }
          }else{
            const nav=page.getByRole('navigation',{name:'Main navigation'})
            const visiblePlus=page.locator('.calendar-floating-add:not(.calendar-floating-add-in-popup):visible')
            const navStats=await nav.evaluate(el=>({width:el.getBoundingClientRect().width,client:el.clientWidth,scroll:el.scrollWidth,
              glyph:parseFloat(getComputedStyle(el.querySelector('.sidebar-nav-icon')).fontSize),
              label:parseFloat(getComputedStyle(el.querySelector('.sidebar-nav-button')).fontSize)}))
            assert.equal(navStats.width,84,'Desktop navigation rail must retain its original width')
            assert.ok(navStats.glyph>=23&&navStats.label>=12,'Navigation glyphs and labels fill the existing rail more')
            assert.ok(navStats.scroll<=navStats.client+1,'Larger navigation labels must not overflow the rail')
            const homePlus=page.locator('.desktop-quick-add:visible')
            await homePlus.waitFor()
            const homeBox=await homePlus.boundingBox()
            assert.ok(homeBox&&homeBox.x+homeBox.width>=1200&&homeBox.y+homeBox.height>=820,'Home plus must be in the bottom right')
            for(const label of ['Calendar','Meals','Lists','People','Invitations','Chores']){
              await nav.getByRole('button',{name:new RegExp(label+'$')}).click()
              await visiblePlus.first().waitFor()
              assert.equal(await visiblePlus.count(),1,label+' must have exactly one visible desktop plus')
              const box=await visiblePlus.first().boundingBox()
              assert.ok(box&&Math.abs(box.x-homeBox.x)<2&&Math.abs(box.y-homeBox.y)<2,label+' must keep the same desktop plus position')
            }
          }
          const pageRegion=page.getByRole('region',{name:'Family chores'})
          await pageRegion.getByRole('heading',{name:'Chores',exact:true}).waitFor()
          await pageRegion.getByRole('heading',{name:'Fixture Member',exact:true}).waitFor()
          const swipeSurface=page.locator('.family-chore-swipe-surface')
          async function swipe(dx,dy,target=swipeSurface){
            const point={pointerId:71,pointerType:'touch',isPrimary:true,button:0,clientX:180,clientY:330}
            await target.dispatchEvent('pointerdown',{...point,buttons:1})
            await target.dispatchEvent('pointermove',{...point,buttons:1,clientX:180+dx,clientY:330+dy})
            await target.dispatchEvent('pointerup',{...point,buttons:0,clientX:180+dx,clientY:330+dy})
          }
          if(scenario.mobile){
            const pills=page.locator('.family-chore-people-pills')
            await pills.waitFor()
            const ownPill=pills.getByRole('button',{name:'Fixture Member',exact:true})
            const siblingPill=pills.getByRole('button',{name:'Fixture Sibling',exact:true})
            assert.equal(await ownPill.getAttribute('aria-pressed'),'true')
            assert.equal(await pageRegion.getByRole('heading',{name:'Fixture Sibling',exact:true}).count(),0)
            await pills.getByRole('button',{name:'All family members',exact:true}).tap()
            await pageRegion.getByRole('heading',{name:'Fixture Sibling',exact:true}).waitFor()
            if(!manager){
              assert.equal(await pageRegion.getByText('Pack bag',{exact:true}).count(),1)
              assert.equal(await pageRegion.getByRole('button',{name:'Complete Pack bag',exact:true}).count(),0)
              assert.equal(await pageRegion.getByRole('button',{name:'Manage Pack bag',exact:true}).count(),0)
              await siblingPill.tap()
              await pageRegion.getByRole('heading',{name:'Fixture Member',exact:true}).waitFor({state:'hidden'})
              assert.equal(await siblingPill.getAttribute('aria-pressed'),'true')
              await ownPill.tap()
              await pageRegion.getByRole('heading',{name:'Fixture Member',exact:true}).waitFor()
              await siblingPill.tap()
              await pageRegion.getByRole('heading',{name:'Fixture Sibling',exact:true}).waitFor({state:'hidden'})
            }
            const dateBefore=await pageRegion.locator('.family-chore-date span').innerText()
            const surfaceBounds=await swipeSurface.boundingBox()
            assert.ok(surfaceBounds&&surfaceBounds.y+surfaceBounds.height>=page.viewportSize().height-140,'Blank screen below short chore cards is swipeable')
            await swipe(4,100)
            await swipe(-120,4,pills)
            assert.equal(await pageRegion.locator('.family-chore-date span').innerText(),dateBefore,'Vertical scroll and pill-strip swipes must not change dates')
            await Promise.all([page.waitForResponse(r=>r.url().includes('/api/family-chores?startDate='+tomorrow+'&endDate='+tomorrow)),swipe(-120,4,pageRegion.locator('.family-chores-heading'))])
            await pageRegion.getByText('Feed pets',{exact:true}).waitFor()
            assert.equal(await pageRegion.getByRole('button',{name:'Complete Feed pets',exact:true}).count(),0)
            assert.equal(posts.length,0,'Date swipes never submit task actions')
            await Promise.all([page.waitForResponse(r=>r.url().includes('/api/family-chores?startDate='+today+'&endDate='+today)),swipe(120,4,pageRegion)])
            await pageRegion.getByRole('button',{name:'Complete Feed pets',exact:true}).waitFor()
            await pageRegion.getByRole('button',{name:'Next',exact:true}).tap()
            await pageRegion.getByText('Feed pets',{exact:true}).waitFor()
            await pageRegion.getByRole('button',{name:'Previous',exact:true}).tap()
            await pageRegion.getByRole('button',{name:'Complete Feed pets',exact:true}).waitFor()
          }else assert.equal(await pageRegion.getByRole('heading',{name:'Fixture Sibling',exact:true}).count(),1)
          if(manager){
            if(!scenario.mobile){
              const board=page.locator('.family-chore-board')
              const cards=board.locator('.family-chore-person')
              async function assertFullBoard(count){
                await cards.nth(count-1).waitFor()
                assert.equal(await cards.count(),count)
                const layout=await board.evaluate(el=>({board:el.getBoundingClientRect().toJSON(),
                  viewport:{width:innerWidth,height:innerHeight},cards:[...el.querySelectorAll('.family-chore-person')].map(card=>card.getBoundingClientRect().toJSON())}))
                assert.ok(layout.board.width>=layout.viewport.width-195,'Board spans the desktop content instead of being centered and capped')
                assert.ok(layout.board.bottom>=layout.viewport.height-65,'Board fills the available vertical space')
                assert.ok(layout.cards.every(card=>Math.abs(card.top-layout.cards[0].top)<1&&card.width>=140&&card.height>=480),'All household lanes fit a single row with readable, full-height cards')
                assert.ok(layout.cards.every(card=>Math.abs(card.width-layout.cards[0].width)<2),'Family lanes have equal widths')
                return layout.cards[0].width
              }
              const fourWidth=await assertFullBoard(4)
              await page.setViewportSize({width:1920,height:1080})
              assert.ok(await assertFullBoard(4)>fourWidth,'Four lanes grow across a wide mounted display instead of a fixed-width board')
              await page.setViewportSize({width:1280,height:900})
              extraProfiles=[...extraProfiles,{id:5,name:'Fixture Fifth',color:'#84aaba'},{id:6,name:'Fixture Sixth',color:'#b8c44e'},{id:7,name:'Fixture Seventh',color:'#55888e'}]
              await pageRegion.getByRole('button',{name:'Refresh',exact:true}).click()
              const sevenWidth=await assertFullBoard(7)
              assert.ok(sevenWidth<fourWidth,'Columns shrink only to fit more people')
            }
            const add=page.getByRole('button',{name:'Add chore',exact:true})
            await add.waitFor()
            assert.equal(await pageRegion.getByRole('button',{name:/New Chore/}).count(),0)
            const board=page.locator('.family-chore-board')
            const boardBefore=await board.boundingBox()
            assert.ok(boardBefore,'Chores board exists before opening editor')
            await add.click()
            const modal=page.getByRole('dialog',{name:'Chore editor'})
            await modal.waitFor()
            assert.equal(await modal.evaluate(el=>el.matches(':modal')),true)
            const boardBehind=await board.boundingBox()
            assert.ok(boardBehind&&Math.abs(boardBefore.x-boardBehind.x)<1&&Math.abs(boardBefore.y-boardBehind.y)<1&&Math.abs(boardBefore.width-boardBehind.width)<1,'Modal must not move the Chores board')
            const form=modal.getByRole('form',{name:'New chore'})
            await form.waitFor()
            await form.getByLabel('Title',{exact:true}).fill('Discard this draft')
            const modalBox=await modal.boundingBox()
            assert.ok(modalBox&&modalBox.x>4,'Dialog has a tappable backdrop')
            if(scenario.mobile)await page.touchscreen.tap(2,2)
            else await page.mouse.click(2,2)
            await modal.waitFor({state:'hidden'})
            assert.equal(posts.length,0,'Outside dismissal must not save the draft')
            await add.click()
            await modal.waitFor()
            assert.equal(await form.getByLabel('Title',{exact:true}).inputValue(),'')
            await form.getByLabel('Title',{exact:true}).fill('Wash dishes')
            await form.getByLabel('Repeat',{exact:true}).selectOption('daily')
            await form.getByLabel('Fixture Member',{exact:true}).check()
            await form.getByRole('button',{name:'Save chore',exact:true}).click()
            await pageRegion.getByText('Wash dishes',{exact:true}).waitFor()
            await pageRegion.getByRole('button',{name:'Complete Pack bag',exact:true}).click()
            await pageRegion.getByRole('button',{name:'Uncheck Pack bag',exact:true}).waitFor()
            assert.equal(await pageRegion.getByRole('button',{name:'Complete Feed pets',exact:true}).count(),1)
            await pageRegion.getByRole('button',{name:'Uncheck Pack bag',exact:true}).click()
            await pageRegion.getByRole('button',{name:'Complete Pack bag',exact:true}).waitFor()
            assert.equal(posts.length,3)
            await pageRegion.getByRole('button',{name:'Complete Feed pets',exact:true}).click()
            await pageRegion.getByRole('button',{name:'Uncheck Feed pets',exact:true}).waitFor()
            await pageRegion.getByRole('button',{name:'Manage Feed pets',exact:true}).click()
            await pageRegion.getByRole('button',{name:'Edit future repeats',exact:true}).click()
            const future=page.getByRole('dialog',{name:'Chore editor'}).getByRole('form',{name:'Edit future repeats'})
            await future.waitFor()
            assert.equal(await future.getByLabel('Changes begin',{exact:true}).inputValue(),tomorrow)
            assert.equal(await future.getByLabel('New start date',{exact:true}).inputValue(),tomorrow)
            assert.equal(await future.getByLabel('Fixture Member',{exact:true}).isChecked(),true)
            await future.getByLabel('Title',{exact:true}).fill('Refill bowls')
            await future.getByLabel('Repeat',{exact:true}).selectOption('weekly')
            await future.getByRole('button',{name:'Mon',exact:true}).click()
            await future.getByLabel('Fixture Member',{exact:true}).uncheck()
            await future.getByLabel('Fixture Sibling',{exact:true}).check()
            await future.getByRole('button',{name:'Save future changes',exact:true}).click()
            await pageRegion.getByText('Refill bowls',{exact:true}).waitFor()
            assert.equal(await pageRegion.getByText('Feed pets',{exact:true}).count(),0)
            assert.equal(await pageRegion.getByRole('button',{name:'Complete Refill bowls',exact:true}).count(),0)
            await pageRegion.getByRole('button',{name:'Today',exact:true}).click()
            await pageRegion.getByRole('button',{name:'Uncheck Feed pets',exact:true}).waitFor()
            assert.equal(await pageRegion.getByText('Refill bowls',{exact:true}).count(),0)
            assert.equal(posts.length,5)
          }else{
            assert.equal(await pageRegion.getByRole('button',{name:/New Chore|Manage Feed pets/}).count(),0)
            const childPlus=page.getByRole('button',{name:/Tap for Quick Add/})
            await childPlus.tap()
            const childQuick=page.getByRole('dialog',{name:'Quick Add actions'})
            await childQuick.waitFor()
            assert.equal(await childQuick.getByRole('button',{name:/Add Chore/}).count(),0)
            await page.locator('.quick-add-overlay').tap({position:{x:8,y:8}})
            await pageRegion.getByRole('button',{name:'Complete Feed pets',exact:true}).tap()
            await pageRegion.getByText('Completed',{exact:true}).waitFor()
            assert.equal(posts.length,1)
            await pageRegion.getByRole('button',{name:'Uncheck Feed pets',exact:true}).tap()
            await pageRegion.getByRole('button',{name:'Complete Feed pets',exact:true}).waitFor()
            assert.equal(posts.length,2)
            await pageRegion.getByRole('button',{name:'Complete Feed pets',exact:true}).tap()
            await pageRegion.getByText('Completed',{exact:true}).waitFor()
            assert.equal(posts.length,3)
            await pageRegion.getByRole('button',{name:'Week',exact:true}).tap()
            await pageRegion.getByRole('heading',{name:/Mon.*Dec.*28/}).waitFor()
            assert.equal(await pageRegion.getByRole('button',{name:'Complete Feed pets',exact:true}).count(),0)
            await Promise.all([page.waitForResponse(r=>r.url().includes('/api/family-chores?startDate=2027-01-03&endDate=2027-01-09')),swipe(-120,2)])
            await pageRegion.getByRole('heading',{name:'Fixture Member',exact:true}).waitFor()
            await Promise.all([page.waitForResponse(r=>r.url().includes('/api/family-chores?startDate=2026-12-27&endDate=2027-01-02')),swipe(120,2)])
            await pageRegion.getByRole('heading',{name:/Mon.*Dec.*28/}).waitFor()
            assert.equal(posts.length,3,'Week swipes never submit task actions')
            // No future completion, no tasks on an old account grant.
            await page.evaluate(()=>window.setFixtureActions(['calendar.view','recipes.view','lists.view']))
            await page.getByRole('heading',{name:'Home',exact:true}).waitFor()
            await page.getByRole('button',{name:/Open page menu/}).tap()
            assert.equal(await page.getByRole('dialog',{name:'Choose a page'}).getByRole('button',{name:'Chores',exact:true}).count(),0)
          }
          t.diagnostic(scenario.role+' Chores UI PASS')
        }finally{await ctx.close()}
      }}finally{await mobileBrowser.close()}
    })
  } finally {
    await browser?.close()
    await server.close()
  }
})
