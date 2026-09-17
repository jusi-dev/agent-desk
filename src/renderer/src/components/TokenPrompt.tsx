import { useState } from 'react'
import { AppMark } from './icons'

/** Shown on a remote browser that has no token yet (URL opened without #token=). */
export function TokenPrompt() {
  const [token, setToken] = useState('')
  return (
    <div className="empty">
      <AppMark size={48} />
      <h2>Agent Desk verbinden</h2>
      <p>Scanne den QR-Code in der Mac-App (Menü „Remote“) oder gib das Zugriffs-Token ein.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          localStorage.setItem('agentDesk.token', token.trim())
          location.reload()
        }}
      >
        <input className="input" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Token" autoFocus />
        <button className="primary" type="submit" disabled={!token.trim()}>
          Verbinden
        </button>
      </form>
    </div>
  )
}
