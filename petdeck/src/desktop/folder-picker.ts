import { open } from '@tauri-apps/plugin-dialog'
import { isTauri } from './window.ts'

/** Native folder picker for the desktop shell. Browser preview returns null so the
 *  path field stays usable during design review. */
export async function pickProjectFolder(): Promise<string | null> {
  if (!isTauri()) return null
  const selected = await open({ directory: true, multiple: false })
  return typeof selected === 'string' ? selected : null
}
