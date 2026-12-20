// Contrast check for Rot Report's theme, both modes: node scripts/contrast.mjs (exit 1 on any failure).
// Reads the colour tokens from the dashboard (src/dashboard.ts) and the extension (apps/extension/lib/page.css), checks
// that both declare the same names and values, then the WCAG 2 contrast ratio of every foreground/background pair the
// pages draw: 4.5:1 for text, 3:1 for large text and for controls and chart marks against what they sit on.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const sources = {
  dashboard: readFileSync(join(here, '../src/dashboard.ts'), 'utf8'),
  extension: readFileSync(join(here, '../../extension/lib/page.css'), 'utf8'),
};

/** --name: light-dark(#light, #dark) or --name: #both, from the first :root block that holds --packet. */
function tokens(src) {
  const block = src.slice(src.indexOf('--packet:'), src.indexOf('}', src.indexOf('--packet:')));
  const out = {};
  for (const m of block.matchAll(/--([a-z0-9-]+):\s*(?:light-dark\(\s*(#[0-9a-f]{6})\s*,\s*(#[0-9a-f]{6})\s*\)|(#[0-9a-f]{6})|([0-9]+px))/gi)) {
    out[m[1]] = m[5] ? { both: m[5] } : m[4] ? { light: m[4], dark: m[4] } : { light: m[2], dark: m[3] };
  }
  return out;
}

const T = { dashboard: tokens(sources.dashboard), extension: tokens(sources.extension) };
const problems = [];
for (const name of new Set([...Object.keys(T.dashboard), ...Object.keys(T.extension)])) {
  const a = JSON.stringify(T.dashboard[name]);
  const b = JSON.stringify(T.extension[name]);
  if (a !== b) problems.push(`token --${name} differs: dashboard ${a ?? 'missing'}, extension ${b ?? 'missing'}`);
}

const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

// [foreground, background, minimum, where]
const TEXT = 4.5, UI = 3;
const PAIRS = [
  ['ink', 'packet', TEXT, 'body text on the page'],
  ['focus', 'packet', UI, 'keyboard focus ring'],
  ['ink', 'panel', TEXT, 'text in cards, fieldsets, buttons'],
  ['ink', 'track', TEXT, 'current nav item, pressed segment track'],
  ['ink', 'field', TEXT, 'typed text in fields'],
  ['muted', 'packet', TEXT, 'secondary text, figures beside bars'],
  ['muted', 'panel', TEXT, 'secondary text in cards'],
  ['muted', 'track', TEXT, 'pills, segment labels'],
  ['faint', 'packet', TEXT, 'hints, coverage notes, footer'],
  ['faint', 'panel', TEXT, 'hints in cards'],
  ['faint', 'field', TEXT, 'placeholders'],
  ['chosen', 'packet', TEXT, 'links'],
  ['chosen', 'panel', TEXT, 'links in cards'],
  ['on-chosen', 'chosen', TEXT, 'primary button text'],
  ['packet', 'ink', TEXT, 'pressed button text, toast'],
  ['good', 'packet', TEXT, '"on target", synced pill'],
  ['good', 'panel', TEXT, 'synced pill in a card'],
  ['off', 'packet', TEXT, '"off target", retrying pill'],
  ['off', 'panel', TEXT, 'retrying pill in a card'],
  ['warn', 'warn-bg', TEXT, 'banners, partial coverage'],
  ['warn', 'packet', TEXT, 'partial coverage note'],
  ['warn', 'panel', TEXT, 'partial coverage note in a card'],
  ['danger', 'packet', TEXT, 'danger buttons, error banner'],
  ['danger', 'panel', TEXT, 'danger buttons in cards'],
  ['label-ink', 'label-paper', TEXT, 'the Attention Facts label'],
  ['control', 'packet', UI, 'field, button and checkbox borders'],
  ['control', 'panel', UI, 'field and button borders in cards'],
  ['control', 'field', UI, 'field border against its own fill'],
  ['chosen', 'packet', UI, 'focus ring, chosen bars'],
  ['chosen', 'panel', UI, 'focus ring in cards'],
  ['chosen', 'track', UI, 'bar fill on its track'],
  ['served', 'packet', UI, 'served segments'],
  ['served', 'panel', UI, 'served segments in cards'],
  ['hidden', 'packet', UI, 'hidden-by-Quiet-Feed segments'],
  ['redirect', 'packet', UI, 'redirected / partly read segments'],
];

const rows = [];
for (const mode of ['light', 'dark']) {
  const c = (n) => T.dashboard[n]?.[mode];
  for (const [fg, bg, min, where] of PAIRS) {
    if (!c(fg) || !c(bg)) {
      problems.push(`no token for ${fg} or ${bg}`);
      continue;
    }
    const r = ratio(c(fg), c(bg));
    rows.push({ mode, fg, bg, fgHex: c(fg), bgHex: c(bg), r, min, where, ok: r >= min });
    if (r < min) problems.push(`${mode}: ${fg} on ${bg} is ${r.toFixed(2)}:1, needs ${min}:1 (${where})`);
  }
}

console.log('| Mode | Foreground | Background | Ratio | Needs | Used for |\n|---|---|---|---|---|---|');
for (const x of rows) console.log(`| ${x.mode} | ${x.fg} ${x.fgHex} | ${x.bg} ${x.bgHex} | ${x.r.toFixed(2)} | ${x.min} ${x.ok ? 'pass' : 'FAIL'} | ${x.where} |`);
console.log(`\nDecorative, not checked: rule, hair and track (dividers, bar grooves), unknown (its value is always written beside it), and the kind colours g-* (each always sits beside its name and minutes).`);
if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n${problems.join('\n')}`);
  process.exit(1);
}
console.log(`\nAll ${rows.length} pairs pass; ${Object.keys(T.dashboard).length} tokens match between the dashboard and the extension.`);
