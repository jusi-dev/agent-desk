import React from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { applyTheme, storedTheme } from './lib/theme'
import './styles.css'
import '@xterm/xterm/css/xterm.css'

// Apply the last design before first paint to avoid a flash of the other theme.
applyTheme(storedTheme(), false)

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
