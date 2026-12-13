import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

// Lets Chrome install the dashboard as an app. Only allowed on secure pages:
// https, localhost, or an address in Chrome's "Insecure origins treated as
// secure" flag (how the tablet reaches the bridge over the local network).
if ('serviceWorker' in navigator && window.isSecureContext && import.meta.env.PROD) {
  navigator.serviceWorker.register('/sw.js').catch(() => { /* not installable here; the page works as usual */ })
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
