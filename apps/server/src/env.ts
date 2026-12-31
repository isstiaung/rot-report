import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';

export interface Env {
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  DB: D1Database;
  /** The origin clients use, e.g. https://rotreport.example.com. Tokens are bound to `${PUBLIC_ORIGIN}/mcp`. */
  PUBLIC_ORIGIN: string;
  /** e.g. myteam.cloudflareaccess.com. Empty = Access not configured, so every protected path fails closed. */
  ACCESS_TEAM_DOMAIN: string;
  /** The Access application's AUD tag. */
  ACCESS_AUD: string;
  /** Secret. Comma-separated emails allowed to sign in (defence in depth on top of the Access policy). */
  ALLOWED_EMAILS: string;
  /** Local development only: honoured only when the request host is localhost / 127.0.0.1. */
  DEV_IDENTITY?: string;
  EMAIL: SendEmail;
  EMAIL_FROM: string;
  /** Newest released extension version (semver) and where to get it; sent to devices in /settings. Optional. */
  EXTENSION_LATEST?: string;
  /** R2 bucket for the weekly database backup (src/backup.ts). Optional: no binding, no backups. */
  BACKUPS?: R2Bucket;
  EXTENSION_RELEASES_URL?: string;
  /** Secret. Where the weekly email and canary alerts go. */
  EMAIL_TO: string;
  /**
   * Workers AI, for Cloudflare's Clef models: the built-in sorter (src/sort.ts). Runs in the user's own Cloudflare
   * account. Optional: without the binding, sorting needs one of the keys below.
   */
  AI?: Ai;
  /** Secret, optional. The user's own Claude API key: sorts when Settings choose Claude, and writes the weekly note. */
  ANTHROPIC_API_KEY?: string;
  /** Secrets, optional. The user's own key for the sorter chosen in Settings (OpenAI, Gemini, or another service). */
  OPENAI_API_KEY?: string;
  GEMINI_API_KEY?: string;
  CUSTOM_AI_KEY?: string;
}

/** What completeAuthorization() stores and handlers receive as ctx.props. */
export interface AuthProps {
  userId: string;
  via: 'oauth';
}
