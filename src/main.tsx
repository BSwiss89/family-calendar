import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { parsePersonalCalendarIdentity, type PersonalCalendarIdentity } from './personalCalendarIdentity'
import ArneySettingsEntry from './ArneySettingsEntry'

type Entry = { kind: 'loading' | 'pending' | 'error' | 'legacy' } | { kind: 'personal'; identity: PersonalCalendarIdentity }

function CalendarEntry() {
  const [entry, setEntry] = useState<Entry>({kind:'loading'})
  useEffect(() => {
    let controller: AbortController | null = null
    async function load() {
      controller?.abort()
      const current = new AbortController()
      controller = current
      const options = {credentials:'same-origin' as const,cache:'no-store' as const,signal:current.signal}
      try {
        const result = await fetch('/api/households/my-member-access',options)
        if(current.signal.aborted)return
        if(result.status===401){ window.location.assign('/login'); return }
        if(result.status===403){setEntry({kind:'pending'});return}
        // A genuine legacy deployment can keep the old device picker. A
        // reviewed personal-account gateway must never fall back to it.
        if(result.status===404||(result.ok&&!result.headers.get('content-type')?.includes('application/json'))){
          const auth = await fetch('/api/auth/status',options)
          if(!auth.ok)throw new Error('Account status unavailable')
          const status = await auth.json()
          if(current.signal.aborted)return
          if(status.personalProfileLocked===true)throw new Error('Personal account access unavailable')
          setEntry({kind:'legacy'})
          return
        }
        if(!result.ok)throw new Error('Member access unavailable')
        const identity=parsePersonalCalendarIdentity(await result.json())
        if(current.signal.aborted)return
        if(!identity)throw new Error('Invalid personal account identity')
        setEntry({kind:'personal',identity})
      } catch {
        if(!current.signal.aborted)setEntry({kind:'error'})
      }
    }
    const refreshVisible = () => { if (document.visibilityState === 'visible') void load() }
    const restorePage = (event: PageTransitionEvent) => { if (event.persisted) void load() }
    const refreshIdentity = () => { void load() }
    void load()
    window.addEventListener('focus', refreshVisible)
    document.addEventListener('visibilitychange', refreshVisible)
    window.addEventListener('pageshow', restorePage)
    window.addEventListener('family-calendar:personal-identity-changed', refreshIdentity)
    return () => {
      controller?.abort()
      window.removeEventListener('focus', refreshVisible)
      document.removeEventListener('visibilitychange', refreshVisible)
      window.removeEventListener('pageshow', restorePage)
      window.removeEventListener('family-calendar:personal-identity-changed', refreshIdentity)
    }
  },[])
  if(entry.kind==='legacy')return <><App/><ArneySettingsEntry/></>
  if(entry.kind==='personal'){
    const administrator=entry.identity.memberType==='owner'||entry.identity.memberType==='adult'
    return <><App key={entry.identity.accountKey+':'+entry.identity.memberType} personalAccount={entry.identity} protectOwnerSettings={administrator}/>{administrator&&<ArneySettingsEntry/>}</>
  }
  return <main style={{maxWidth:440,margin:'12vh auto',padding:24}}>
    <h1>Family Calendar</h1>
    <p>{entry.kind==='loading'?'Checking your household…':entry.kind==='pending'?'Your account is registered. Ask a household administrator to choose your Adult or Child account type, then refresh.':'Your household access could not be verified.'}</p>
    {entry.kind!=='loading'&&<><button type="button" onClick={()=>location.reload()}>Refresh</button>{' '}<a href="/account">My account</a></>}
  </main>
}

createRoot(document.getElementById('root')!).render(
  <StrictMode><CalendarEntry/></StrictMode>,
)
