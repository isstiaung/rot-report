/** Text policy and hard caps (PRD §6.6, D-7). Caps are settings but nothing can exceed these maxima. */

export type TextPolicy = 'full' | 'title_only' | 'none';

export const MAX_CAPS = { itemText: 4000, excerpt: 500, title: 300 } as const;
export type Caps = { itemText: number; excerpt: number; title: number };

export function effectiveCaps(user?: Partial<Caps>): Caps {
  const pick = (k: keyof Caps) => Math.max(0, Math.min(MAX_CAPS[k], user?.[k] ?? MAX_CAPS[k]));
  return { itemText: pick('itemText'), excerpt: pick('excerpt'), title: pick('title') };
}

/** Cut at the cap without splitting a surrogate pair. */
export function cap(text: string | undefined, max: number): { text: string; truncated: boolean } {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return { text: t, truncated: false };
  let cut = t.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return { text: cut, truncated: true };
}

export interface PageText {
  title: string;
  excerpt: string;
  truncated: boolean;
}

/** Apply a policy to page-level text: `full` keeps title + excerpt, `title_only` the title, `none` nothing. */
export function applyPagePolicy(policy: TextPolicy, title: string, excerpt: string, caps: Caps): PageText {
  if (policy === 'none') return { title: '', excerpt: '', truncated: false };
  const t = cap(title, caps.title);
  if (policy === 'title_only') return { title: t.text, excerpt: '', truncated: t.truncated };
  const e = cap(excerpt, caps.excerpt);
  return { title: t.text, excerpt: e.text, truncated: t.truncated || e.truncated };
}

export function applyItemPolicy(policy: TextPolicy, text: string | undefined, caps: Caps): { text?: string; truncated: boolean } {
  if (policy !== 'full') return { truncated: false };
  const c = cap(text, caps.itemText);
  return { text: c.text || undefined, truncated: c.truncated };
}
