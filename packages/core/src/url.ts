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
  u.pathname = redactTokens(u.pathname);
  u.hash = '';
  u.username = '';
  u.password = '';
  u.hostname = bareHost(u.hostname);
  return u.toString();
}

/**
 * A host name in the one spelling every list is written in: lower case, without the dot that may end a fully
 * qualified name. "x.com." is the same site as "x.com" and must meet the same exclusions, definitions and policies.
 */
export function bareHost(hostname: string): string {
  return hostname.toLowerCase().replace(/\.+$/, '');
}

/**
 * Path segments that look like secrets (magic-link and reset tokens, JWTs) become `:token`. A segment is a token if it
 * is JWT-shaped (three dot-separated base64url parts), or if it is 32+ base64url characters mixing letters and digits
 * and either one of its `-`/`_` parts is a 16+ character letter-and-digit run, or it mixes upper and lower case with
 * long parts (average 10+ characters, unlike a title such as `List_of_2019_films`). Kept: article slugs, numeric ids
 * (X statuses), Instagram shortcodes, YouTube channel and Spotify ids (22–24 characters). Commit SHAs are redacted.
 */
const JWT_SEGMENT = /^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/;
export function isTokenSegment(seg: string): boolean {
  let s = seg;
  try {
    s = decodeURIComponent(seg);
  } catch {
    /* keep raw */
  }
  if (JWT_SEGMENT.test(s)) return true;
  if (s.length < 32 || !/^[A-Za-z0-9_-]+$/.test(s) || !/[0-9]/.test(s) || !/[A-Za-z]/.test(s)) return false;
  const parts = s.split(/[-_]/).filter(Boolean);
  if (parts.some((p) => p.length >= 16 && /[0-9]/.test(p) && /[A-Za-z]/.test(p))) return true;
  const avg = parts.reduce((n, p) => n + p.length, 0) / Math.max(1, parts.length);
  return avg >= 10 && /[A-Z]/.test(s) && /[a-z]/.test(s);
}
function redactTokens(path: string): string {
  return path
    .split('/')
    .map((seg) => (seg && isTokenSegment(seg) ? ':token' : seg))
    .join('/');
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
    return bareHost(new URL(raw).hostname).replace(/^www\./, '');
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

/**
 * Path segments that mark auth, account-recovery, one-time-link or payment pages on any host, also when written as a
 * page file ("/login.php", "/wp-login.php").
 */
const SENSITIVE_PATH =
  /\/(login|log-in|log_in|wp-login|signin|sign-in|sign_in|signup|sign-up|sign_up|oauth|authorize|auth|sso|saml|password|reset|reset-password|password-reset|forgot-password|reset_password|password_reset|forgot_password|forgot|magic|magic-link|magic_link|magiclink|invite|invitation|verify|verify-email|verify_email|email-verification|confirm|confirmation|activate|unsubscribe|2fa|mfa|otp|checkout|payment|payments|billing)(\.(php|aspx?|jspx?|s?html?|do|action|cgi))?(\/|$|\?)/i;

/**
 * Hosts that look like banks or health portals: the keyword anywhere in a host label (hdfcbank.com, mybank.example.com,
 * mayoclinic.org). A heuristic that errs private; users can allow a host back in settings.
 */
const SENSITIVE_HOST = /(^|\.)[a-z0-9-]*(bank|mychart|patient|health|clinic|pharmacy|hospital|insurance)[a-z0-9-]*\./i;

/** Banks, brokers, payment apps and health portals whose names don't contain a keyword. */
export const SENSITIVE_HOSTS: readonly string[] = [
  // banks and cards
  'chase.com', 'wellsfargo.com', 'citi.com', 'citibank.com', 'capitalone.com', 'americanexpress.com', 'discover.com',
  'usbank.com', 'onlinesbi.sbi', 'sbi.co.in', 'sbicard.com', 'kotak.com', 'barclays.co.uk', 'hsbc.com', 'hsbc.co.in',
  'monzo.com', 'revolut.com', 'wise.com', 'n26.com',
  // brokers and investments
  'schwab.com', 'fidelity.com', 'vanguard.com', 'robinhood.com', 'zerodha.com', 'groww.in', 'upstox.com', 'etrade.com',
  // payments
  'venmo.com', 'cash.app', 'paytm.com', 'phonepe.com', 'dashboard.razorpay.com', 'dashboard.stripe.com', 'pay.amazon.com',
  'pay.amazon.in',
  // health
  'practo.com', '1mg.com', 'apollo247.com', 'zocdoc.com', 'onemedical.com', 'teladoc.com',
];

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
  if (v4) return isLocalV4(Number(v4[1]), Number(v4[2]));
  if (host.startsWith('[')) {
    const h = host.slice(1, -1).toLowerCase();
    return h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80');
  }
  return false;
}

/** Private, loopback, link-local and carrier-grade NAT (100.64.0.0/10, also what mesh VPNs hand out) ranges, from the first two bytes. */
function isLocalV4(a: number, b: number): boolean {
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) || a === 0;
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
  const host = bareHost(u.hostname);
  if (isLocalHost(host)) return 'local';
  if (s.extraExcludedHosts && hostMatches(host, s.extraExcludedHosts)) return 'user_host';
  const allowed = s.allowedHosts && hostMatches(host, s.allowedHosts);
  if (!allowed) {
    if (hostMatches(host, DEFAULT_EXCLUDED_HOSTS)) return 'default_host';
    if (SENSITIVE_HOST.test(`${host}.`) || hostMatches(host, SENSITIVE_HOSTS)) return 'sensitive_host';
  }
  if (SENSITIVE_PATH.test(u.pathname)) return 'sensitive_path';
  return null;
}
