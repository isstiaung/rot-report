/** Record shapes from PRD §5. The host adds nothing; the server adds `received_at`. */

export const SCHEMA_VERSION = 1;

export interface RecordBase {
  schema_version: number;
  collector_version: string;
  device_id: string;
  /** IANA zone at capture time, e.g. "Europe/London". */
  tz: string;
  utc_offset_min: number;
}

export type Source = 'extension' | 'quietfeed-android';
export type PageType = 'article' | 'feed' | 'reference' | 'video' | 'search' | 'other';
export type ReadState = 'skim' | 'partial' | 'read' | 'n/a';
export type Arrival = 'chosen' | 'served' | 'redirect_blocked' | 'unknown';
export type FeedMode = 'normal' | 'paged';
/** `save` is no longer produced (saves are not recorded any more); it stays in the type for hosts that still name it. */
export type ItemAction = 'none' | 'open' | 'like' | 'save' | 'skip' | 'reply';

export interface VisitRecord extends RecordBase {
  type: 'visit';
  id: string;
  source: Source;
  url: string;
  domain: string;
  title: string;
  excerpt: string;
  word_count: number;
  published_at?: string;
  page_type: PageType;
  arrival: Arrival;
  surface?: string;
  started_at: number;
  last_heartbeat_at: number;
  ended_at?: number;
  open_ms: number;
  engaged_ms: number;
  max_scroll_pct: number;
  read_state: ReadState;
  blocker_active: boolean;
  feed_mode: FeedMode;
  text_truncated?: boolean;
}

export type FocusKind = 'focused' | 'media' | 'idle';

export interface FocusSpanRecord extends RecordBase {
  type: 'focus_span';
  id: string;
  visit_id?: string;
  started_at: number;
  ended_at: number;
  kind: FocusKind;
}

export interface ItemRecord extends RecordBase {
  type: 'item';
  id: string;
  visit_id: string;
  platform: string;
  platform_item_id: string;
  kind: string;
  surface?: string;
  author?: string;
  text?: string;
  media_type?: string;
  first_seen_at: number;
  dwell_ms: number;
  max_visible_pct: number;
  action: ItemAction;
  arrival: Arrival;
  blocked_by?: string;
  text_truncated?: boolean;
  /** `text` is not the post's own words but a stand-in for them, such as an image description (core 0.1.17). */
  text_stand_in?: boolean;
  /** @deprecated Saves are no longer recorded: the collector never sets this, and hosts should not send it. */
  saved_at?: number;
  /** @deprecated Saves are no longer recorded: the collector never sets this, and hosts should not send it. */
  unsaved_at?: number;
  /** @deprecated It only ever came with a save: the collector never sets this, and hosts should not send it. */
  url?: string;
}

export type CaptureRecord = VisitRecord | FocusSpanRecord | ItemRecord;

/** The host (extension content script, Quiet Feed WebView) supplies this. Core never stores or sends anything itself. */
export type Sink = (record: CaptureRecord) => void;
