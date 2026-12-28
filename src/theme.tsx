import { useState } from 'react'
import { Moon, Sun } from 'lucide-react'

// Electron selects the saved appearance before it creates the browser window.
// Set the CSS theme before React mounts so neither theme flashes on startup.
type Theme = 'dark' | 'light'
const initial: Theme = window.tokenflow && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
document.documentElement.dataset.theme = initial

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(initial)
  const [saving, setSaving] = useState(false)
  const [unsaved, setUnsaved] = useState(false)
  const next = theme === 'dark' ? 'light' : 'dark'
  const action = 'Switch to ' + next + ' mode'
  const Icon = theme === 'dark' ? Sun : Moon

  async function toggle() {
    setSaving(true)
    document.documentElement.dataset.theme = next
    setTheme(next)
    try {
      setUnsaved(!await window.tokenflow.setTheme(next))
    } catch {
      setUnsaved(true)
    } finally {
      setSaving(false)
    }
  }

  return <>
    <button type="button" className="icon-button theme-toggle" disabled={saving} title={action}
      aria-label={action} onClick={toggle}><Icon size={17}/></button>
    {unsaved && <div className="toast" role="status">Could not save the theme for next time.
      <button onClick={() => setUnsaved(false)}>Dismiss</button>
    </div>}
  </>
}
