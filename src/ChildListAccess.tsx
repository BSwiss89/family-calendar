import { useState, type FormEvent } from 'react'
import './ChildListAccess.css'

type Child = {userId: number; username: string; enabled: boolean; canView: boolean; fullEdit: boolean}
const endpoint = '/api/households/child-list-addition'

export default function ChildListAccess() {
  const [open, setOpen] = useState(false)
  const [children, setChildren] = useState<Child[]>([])
  const [target, setTarget] = useState<Child | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  async function load() {
    setOpen(true)
    setBusy(true)
    setChildren([])
    setMessage('Loading…')
    try {
      const response = await fetch(endpoint, {cache: 'no-store'})
      if (!response.ok) throw Error()
      const data = await response.json()
      if (!Array.isArray(data.children)) throw Error()
      setChildren(data.children)
      setMessage(data.children.length ? '' : 'No child accounts in this household.')
    } catch {
      setMessage('Could not load child accounts. Close and reopen to retry.')
    } finally {
      setBusy(false)
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!target || busy) return
    const password = new FormData(event.currentTarget).get('password')
    event.currentTarget.reset()
    setBusy(true)
    setMessage('')
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({childId: target.userId, enabled: !target.enabled, password}),
      })
      if (response.status === 429) return setMessage('Too many attempts. Try again later.')
      if (!response.ok || (await response.json()).ok !== true) throw Error()
      setChildren(rows => rows.map(row => row.userId === target.userId
        ? {...row, enabled: !target.enabled} : row))
      setTarget(null)
      setMessage('Saved. Refresh the child’s calendar to update the buttons.')
    } catch {
      setMessage('Could not confirm this change. Check your password and reopen to verify access.')
    } finally {
      setBusy(false)
    }
  }

  return <section className="child-list-access">
    <button type="button" aria-expanded={open} disabled={busy} onClick={() => {
      if (open) { setOpen(false); setTarget(null) } else void load()
    }}>{open ? 'Close child permissions' : 'Child list permissions'}</button>
    {open && <div>
      <strong>Add items to shopping lists</strong>
      <p>This lets a child add items to existing lists. Other permissions stay the same.</p>
      {children.map(child => <div key={child.userId}>
        <label>
          <input type="checkbox" checked={child.enabled}
            disabled={busy || !!target || (!child.enabled && (!child.canView || child.fullEdit))}
            onChange={() => { setMessage(''); setTarget(child) }} />
          @{child.username}
        </label>
        {child.fullEdit && <p>Full editing already includes adding items. The owner manages full editing.</p>}
        {!child.canView && <p>List viewing is disabled. Only the owner can allow viewing.</p>}
      </div>)}
      {target && <form onSubmit={submit}>
        <label>{target.enabled ? 'Turn off add-only access for' : 'Allow adding items for'} @{target.username}?
          <input type="password" name="password" autoComplete="current-password"
            placeholder="Your password" required maxLength={200} aria-label="Your password" />
        </label>
        <button disabled={busy} type="submit">Confirm</button>
        <button disabled={busy} type="button" onClick={() => {setTarget(null); setMessage('')}}>Cancel</button>
      </form>}
      <span role="status">{message}</span>
    </div>}
  </section>
}
