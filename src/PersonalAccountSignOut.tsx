import { useRef, useState } from 'react'

/** Restricted settings: sign out the current server session, without household privileges. */
export default function PersonalAccountSignOut({ username }: { username: string }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submitting = useRef(false)

  async function signOut() {
    if (submitting.current) return
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/auth/logout', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
      })
      // A session that is already gone can safely return to sign-in.
      if (response.status === 401 || (response.ok && (await response.json()).ok === true)) {
        window.location.replace('/login')
        return
      }
      throw new Error('Sign-out not confirmed')
    } catch {
      setError('Could not sign out. Please try again.')
      submitting.current = false
      setBusy(false)
    }
  }

  return <>
    <p>Signed in as @{username}</p>
    <button className="mobile-settings-option" type="button" disabled={busy} onClick={() => void signOut()}>
      {busy ? 'Signing out…' : 'Sign out'}
    </button>
    {error && <p role="alert">{error}</p>}
  </>
}
