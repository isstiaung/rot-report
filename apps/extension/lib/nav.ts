// Maps Chromium webNavigation transition types to the collector's `hints.transition` vocabulary.
import type { NavTransition } from './types';

export function mapTransition(type: string, qualifiers: readonly string[] = []): NavTransition {
  if (qualifiers.includes('forward_back')) return 'other';
  if (qualifiers.includes('from_address_bar') && type !== 'generated' && type !== 'keyword' && type !== 'keyword_generated') return 'typed';
  switch (type) {
    case 'typed':
      return 'typed';
    case 'auto_bookmark':
      return 'bookmark';
    case 'generated':
    case 'keyword':
    case 'keyword_generated':
      return 'generated';
    case 'reload':
      return 'reload';
    case 'link':
    case 'form_submit':
      return 'link';
    case 'auto_toplevel':
    case 'start_page':
      return 'auto';
    default:
      return 'other';
  }
}

/** origin + path, for matching a clicked link with the page it opened (query and hash vary). */
export function pageKey(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`.replace(/\/$/, '');
  } catch {
    return url;
  }
}
