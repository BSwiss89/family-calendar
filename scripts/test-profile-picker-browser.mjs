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
if (params.get('add') === '1') allowedActions.push('lists.addItems');
if (params.get('manage') === '1') allowedActions.push('settings.manage');
const account = {memberType:role, allowedActions, username:'fixturemember', displayName:'Fixture Member',
  linkedPersonName:'Fixture Member', linkedPersonId:1, accountKey:'family-calendar.profile.v1.fixture.member'};
// The unrelated What's New notice is already acknowledged on this fixture device.
acknowledgeRelease(localStorage, releaseAcknowledgementKey(account.accountKey, account.linkedPersonId));
createRoot(document.getElementById('root')).render(React.createElement(App, {
  personalAccount:account, protectOwnerSettings:role==='owner',
}));
</script></body></html>`

test('profile lifecycle in the real React picker', {timeout: 120000}, async t => {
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

    await t.test('personal Settings keep Child sign-out and Adult permissions separated', async () => {
      const mobileBrowser = await webkit.launch({headless:true})
      try {
        for (const scenario of [
          {label:'mobile read-only Child', driver:mobileBrowser, mobile:true, role:'child', add:false, manage:false},
          {label:'mobile add-only Child', driver:mobileBrowser, mobile:true, role:'child', add:true, manage:false},
          {label:'desktop Child', driver:browser, mobile:false, role:'child', add:false, manage:true},
          {label:'mobile restricted Adult', driver:mobileBrowser, mobile:true, role:'adult', add:false, manage:false},
          {label:'desktop delegated-settings Adult', driver:browser, mobile:false, role:'adult', add:false, manage:true},
        ]) {
          const context = await scenario.driver.newContext(scenario.mobile
            ? {viewport:{width:390,height:844},isMobile:true,hasTouch:true}
            : {viewport:{width:1280,height:900}})
          try {
            const page = await context.newPage()
            page.setDefaultTimeout(15000)
            const requests = []
            let logoutAttempts = 0
            let childAddition = false
            const childRequests = []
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
                return send({households:[{householdId:'fixture-home',displayName:'Fixture household',role:'member'}],selectedHouseholdId:'fixture-home'})
              if (url.pathname === '/api/shared-events/recipients') return send({recipients:[]})
              if (url.pathname === '/api/households/child-list-addition') {
                if (scenario.role !== 'adult') return send({error:'Forbidden'},403)
                if (method === 'GET') {
                  childRequests.push('GET')
                  return send({children:[{userId:2,username:'fixturechild',enabled:childAddition,canView:true,fullEdit:false}]})
                }
                const body = route.request().postDataJSON()
                childRequests.push(body)
                if (method !== 'POST' || body.childId !== 2 || typeof body.enabled !== 'boolean' || body.password !== 'fixture-password')
                  return send({error:'Forbidden'},403)
                childAddition = body.enabled
                return send({ok:true})
              }
              if (/^\/api\/households\/(members|member-invitations|people)(?:\/|$)/.test(url.pathname)) {
                ownerRequests.push(url.pathname)
                return send({error:'Forbidden'},403)
              }
              if (url.pathname === '/api/people') return send([{id:1,name:'Fixture Member',color:'#123456',image:null}])
              if (['/api/events','/api/lists','/api/shopping-stores','/api/recipes','/api/meal-plans','/api/meal-plan-items'].includes(url.pathname)) return send([])
              return send({error:'Not available in fixture'},404)
            })
            await page.route(origin + '/login', route => route.fulfill({contentType:'text/html',body:'<h1>Sign in</h1>'}))
            await page.goto(origin + '/__personal_settings_fixture?role=' + scenario.role + '&add=' + Number(scenario.add) + '&manage=' + Number(scenario.manage))
            await page.getByRole('heading',{name:'Home',exact:true}).waitFor()
            if (scenario.mobile) {
              if (scenario.add) {
                await page.getByRole('button',{name:/Tap for Quick Add/}).tap()
                await page.getByRole('dialog',{name:'Quick Add actions'}).getByRole('button',{name:/Settings/}).tap()
              } else {
                assert.equal(await page.getByRole('button',{name:/Tap for Quick Add/}).count(),0,scenario.label)
                await page.getByRole('button',{name:/Open page menu/}).tap()
                await page.getByRole('dialog',{name:'Choose a page'}).getByRole('button',{name:'Settings',exact:true}).tap()
              }
            } else {
              await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Settings',exact:true}).click()
            }
            const settings = page.getByRole('dialog',{name:'Settings',exact:true})
            await settings.getByText('Signed in as @fixturemember',{exact:true}).waitFor()
            if (scenario.role === 'child') {
              assert.equal(await settings.getByRole('button').count(),2,scenario.label + ': only Close and Sign out')
              assert.equal(await settings.getByRole('button',{name:/Switch|Manage People|Customize|Household|Invitations|Arney|Shopping Stores|PIN/i}).count(),0,scenario.label)
            } else {
              const members = settings.getByRole('button',{name:'Household & Members',exact:true})
              assert.equal(await members.isEnabled(),true,scenario.label)
              for (const name of ['Manage People','Customize Home','Shopping Stores']) {
                assert.equal(await settings.getByRole('button',{name,exact:true}).isEnabled(),scenario.manage,scenario.label + ': ' + name)
              }
              assert.equal(await settings.getByRole('button',{name:/^Switch account|^Invitations\b|^Arney Voice Settings$|^Settings PIN\b|^Unlock settings$/i}).count(),0,scenario.label)
              await members.click()
              const household = page.getByRole('region',{name:'Household & Members settings'})
              await household.getByRole('heading',{name:'Fixture household',exact:true}).waitFor()
              await household.getByRole('button',{name:'Child list permissions',exact:true}).click()
              const child = household.getByRole('checkbox',{name:'@fixturechild',exact:true})
              await child.waitFor()
              assert.equal(await child.isChecked(),false)
              if (scenario.mobile) {
                await child.click()
                await household.getByLabel('Your password',{exact:true}).fill('fixture-password')
                await household.getByRole('button',{name:'Confirm',exact:true}).click()
                await household.getByRole('status').filter({hasText:'Saved.'}).waitFor()
                assert.equal(await child.isChecked(),true)
                await child.click()
                await household.getByLabel('Your password',{exact:true}).fill('fixture-password')
                await household.getByRole('button',{name:'Confirm',exact:true}).click()
                await household.getByRole('status').filter({hasText:'Saved.'}).waitFor()
                assert.equal(await child.isChecked(),false)
              }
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
              if (scenario.mobile) {
                await page.getByRole('button',{name:/Open page menu/}).tap()
                await page.getByRole('dialog',{name:'Choose a page'}).getByRole('button',{name:'Settings',exact:true}).tap()
              } else {
                await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Settings',exact:true}).click()
              }
              await settings.getByRole('button',{name:'Sign out',exact:true}).waitFor()
            }
            assert.deepEqual(ownerRequests,[],scenario.label + ': no Owner member administration requests')
            assert.deepEqual(childRequests,scenario.role==='child' ? [] : scenario.mobile ? [
              'GET',{childId:2,enabled:true,password:'fixture-password'},{childId:2,enabled:false,password:'fixture-password'}
            ] : ['GET'],scenario.label + ': scoped child permission requests')
            await settings.getByRole('button',{name:'Sign out',exact:true}).click()
            if (scenario.label === 'mobile read-only Child') {
              await settings.getByRole('alert').filter({hasText:'Could not sign out'}).waitFor()
              assert.equal(new URL(page.url()).pathname,'/__personal_settings_fixture')
              await settings.getByRole('button',{name:'Sign out',exact:true}).click()
            }
            await page.waitForURL(origin + '/login')
            assert.deepEqual(requests,scenario.label === 'mobile read-only Child' ? ['POST','POST'] : ['POST'])
            t.diagnostic(scenario.label + ': Settings and sign-out PASS')
          } finally { await context.close() }
        }
      } finally { await mobileBrowser.close() }
    })
  } finally {
    await browser?.close()
    await server.close()
  }
})
