/** URL normalization and default exclusions (PRD §6.6). Runs before anything is buffered. */

/** Query strings and fragments are stripped; a site may keep specific params (e.g. `q` on search pages). */
export function normalizeUrl(raw: string, keepParams: readonly string[] = []): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return '';
  }
  const kept = new URLSearchParams();
  for (const p of keepParams) {
    const v = u.searchParams.get(p);
    if (v !== null) kept.set(p, v);
  }
  u.search = kept.toString();
  u.hash = '';
  u.username = '';
  u.password = '';
  u.hostname = u.hostname.toLowerCase();
  return u.toString();
}

/**
 * Content-identifying parameters kept on sites that have no site definition. Everything else is
 * still stripped. Without these, every YouTube video would be stored as the same "youtube.com/watch".
 */
const GENERIC_KEEP_PARAMS: readonly { host: string; path: RegExp; params: readonly string[] }[] = [
  { host: 'youtube.com', path: /^\/watch\/?$/, params: ['v'] },
];

export function genericKeepParams(host: string, path: string): string[] {
  const h = host.toLowerCase();
  const out: string[] = [];
  for (const k of GENERIC_KEEP_PARAMS) if ((h === k.host || h.endsWith('.' + k.host)) && k.path.test(path)) out.push(...k.params);
  return out;
}

export function domainOf(raw: string): string {
  try {
    return new URL(raw).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** Default exclusions. Matching is on the host and its parent domains ("mail.google.com" matches "google.com" only if listed). */
export const DEFAULT_EXCLUDED_HOSTS: readonly string[] = [
  // webmail and chat
  'mail.google.com', 'outlook.live.com', 'outlook.office.com', 'outlook.office365.com', 'mail.yahoo.com', 'mail.proton.me',
  'app.slack.com', 'web.whatsapp.com', 'discord.com', 'messenger.com', 'web.telegram.org', 'teams.microsoft.com', 'teams.live.com',
  // document editors
  'docs.google.com', 'drive.google.com', 'sheets.google.com', 'slides.google.com', 'notion.so', 'www.notion.so',
  'office.com', 'www.office.com', 'onedrive.live.com', 'sharepoint.com', 'dropbox.com', 'paper.dropbox.com',
  // password managers, auth, SSO
  'accounts.google.com', 'login.microsoftonline.com', 'login.live.com', 'appleid.apple.com', 'account.apple.com',
  'vault.bitwarden.com', '1password.com', 'my.1password.com', 'lastpass.com', 'okta.com', 'auth0.com',
  'cloudflareaccess.com',
  // payments
  'paypal.com', 'www.paypal.com', 'checkout.stripe.com', 'pay.google.com',
];

/** Path patterns that mark auth or payment pages on any host. */
const SENSITIVE_PATH = /\/(login|log-in|signin|sign-in|signup|sign-up|oauth|authorize|sso|saml|password|reset|2fa|mfa|checkout|payment|billing)(\/|$|\?)/i;

/** Hosts that look like banks or health portals. A heuristic; users add their own exact hosts in settings. */
const SENSITIVE_HOST = /(^|\.)(bank|banking|onlinebanking|netbanking|mychart|patient|health|clinic|pharmacy)[a-z0-9-]*\./i;

export interface ExclusionSettings {
  /** User-added hosts (exact host or parent domain). */
  extraExcludedHosts?: readonly string[];
  /** User-removed defaults, e.g. if they want a default host tracked. */
  allowedHosts?: readonly string[];
}

export type ExclusionReason = 'invalid' | 'scheme' | 'local' | 'default_host' | 'user_host' | 'sensitive_path' | 'sensitive_host';

function hostMatches(host: string, list: readonly string[]): boolean {
  return list.some((entry) => {
    const e = entry.toLowerCase().replace(/^\*\./, '');
    return host === e || host.endsWith(`.${e}`);
  });
}

function isLocalHost(host: string): boolean {
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan') || host.endsWith('.home.arpa')) return true;
  if (!host.includes('.')) return true; // single-label intranet hosts
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || a === 0;
  }
  if (host.startsWith('[')) {
    const h = host.slice(1, -1).toLowerCase();
    return h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80');
  }
  return false;
}

/** Returns why a URL must not be recorded, or null if it may be. */
export function exclusionReason(raw: string, s: ExclusionSettings = {}): ExclusionReason | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return 'invalid';
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'scheme';
  const host = u.hostname.toLowerCase();
  if (isLocalHost(host)) return 'local';
  if (s.extraExcludedHosts && hostMatches(host, s.extraExcludedHosts)) return 'user_host';
  const allowed = s.allowedHosts && hostMatches(host, s.allowedHosts);
  if (!allowed) {
    if (hostMatches(host, DEFAULT_EXCLUDED_HOSTS)) return 'default_host';
    if (SENSITIVE_HOST.test(`${host}.`)) return 'sensitive_host';
  }
  if (SENSITIVE_PATH.test(u.pathname)) return 'sensitive_path';
  return null;
}
