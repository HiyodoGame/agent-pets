// Contrast gate for the two theme blocks in tokens.css. Every text token must reach
// WCAG AA (4.5:1) on the page surfaces and on the tinted row surfaces (hover,
// selected and highlighted rows); borders are UI components and need 3:1 on the
// two page surfaces.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const css = fs.readFileSync(path.join(root, 'src/styles/tokens.css'), 'utf8')
const darkAt = css.indexOf('[data-theme="dark"]')
if (darkAt < 0) { console.error('tokens.css: dark theme block not found'); process.exit(1) }
const blocks = { light: css.slice(0, darkAt), dark: css.slice(darkAt) }

function value(block, name) {
  const match = new RegExp('--token-color-' + name + ':\\s*(#[0-9a-fA-F]{6})').exec(block)
  if (!match) throw new Error('missing --token-color-' + name)
  return match[1]
}

function luminance(hex) {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}

function contrast(a, b) {
  const l1 = luminance(a)
  const l2 = luminance(b)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

const failures = []
for (const [theme, block] of Object.entries(blocks)) {
  const surfaces = {
    base: value(block, 'bg-base'),
    container: value(block, 'bg-container'),
    elevated: value(block, 'bg-elevated'),
    spotlight: value(block, 'bg-spotlight'),
    'fill-secondary': value(block, 'fill-secondary'),
  }
  for (const [surfaceName, surface] of Object.entries(surfaces)) {
    for (const token of ['text', 'text-secondary', 'text-tertiary', 'text-quaternary']) {
      const ratio = contrast(value(block, token), surface)
      const line = `${theme}/${token} on ${surfaceName}: ${ratio.toFixed(2)}:1`
      if (ratio < 4.5) failures.push(line)
      else console.log('ok  ' + line)
    }
    if (surfaceName !== 'base' && surfaceName !== 'container') continue
    const border = contrast(value(block, 'border'), surface)
    const borderLine = `${theme}/border on ${surfaceName}: ${border.toFixed(2)}:1`
    if (border < 3) failures.push(borderLine)
    else console.log('ok  ' + borderLine)
  }
  const onPrimary = contrast(value(block, 'text-on-primary'), value(block, 'primary'))
  const primaryLine = `${theme}/text-on-primary on primary: ${onPrimary.toFixed(2)}:1`
  if (onPrimary < 4.5) failures.push(primaryLine)
  else console.log('ok  ' + primaryLine)
}

if (failures.length) {
  console.error('\nContrast failures:')
  for (const failure of failures) console.error('  ' + failure)
  process.exit(1)
}
console.log('\ncontrast: all checked pairs meet AA')
