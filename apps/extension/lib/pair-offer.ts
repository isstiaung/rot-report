// A page's offer to pair ("Pair this browser" on a dashboard). Any page can raise the event, so each step is guarded:
// the page must have just been clicked, offers can't follow each other within seconds, and the settings page says
// plainly what a pairing would replace and holds Connect for a moment after an offer arrives.
import type { PairOffer } from './types';

/** A second offer this soon after one is ignored: a page can't reopen settings over and over, or swap the server shown just as Connect is clicked. */
export const OFFER_GAP_MS = 5_000;
/** Connect is held this long after an offer fills the form, so a click already on its way doesn't confirm it. */
export const OFFER_HOLD_MS = 1_000;

/**
 * Whether the page was clicked or typed in just now (the browser's own account of it, which a page can't fake). An
 * offer raised by a script alone is dropped. A browser that doesn't say is treated as "no": pairing by hand still works.
 */
export function clickedJustNow(nav: { userActivation?: { isActive?: boolean } } | undefined = globalThis.navigator): boolean {
  return nav?.userActivation?.isActive === true;
}

/** Whether an offer arriving at `now` comes too soon after the one at `lastAt` to be taken. */
export function tooSoon(lastAt: number | undefined, now: number): boolean {
  return lastAt !== undefined && Math.abs(now - lastAt) < OFFER_GAP_MS;
}

/** The server this browser is paired with, if the offer would move it to another one. */
export function replacedServer(offerServer: string, current: { serverUrl: string } | undefined): string | undefined {
  return current && current.serverUrl !== offerServer ? current.serverUrl : undefined;
}

/** What the settings page says when confirming the offer would move this browser to another server; '' otherwise. */
export function replaceWarning(offer: Pick<PairOffer, 'serverUrl' | 'replaces'>): string {
  if (!offer.replaces || offer.replaces === offer.serverUrl) return '';
  return `This browser is connected to ${offer.replaces}. Connecting replaces that with ${offer.serverUrl}: nothing more is sent to ${offer.replaces}, and records still waiting to be sent there are deleted. Cancel if you did not expect this.`;
}

/** Whether Connect is still held at `now` for an offer that filled the form at `shownAt`. */
export function connectHeld(shownAt: number | undefined, now: number): boolean {
  return shownAt !== undefined && Math.abs(now - shownAt) < OFFER_HOLD_MS;
}
