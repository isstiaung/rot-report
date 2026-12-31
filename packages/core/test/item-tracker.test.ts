import { describe, expect, it } from 'vitest';
import { ItemTracker, isVisibleEnough } from '../src/item-tracker';

const VIEWPORT = 400 * 800;
const item = (visibleH: number, itemH = 300) => ({ visibleArea: 400 * visibleH, itemArea: 400 * itemH, viewportArea: VIEWPORT });
const meta = { kind: 'post', author: 'a', text: 'hello' };

describe('isVisibleEnough', () => {
  it('needs 50% of the item for normal items', () => {
    expect(isVisibleEnough(item(150), 0.5)[0]).toBe(true);
    expect(isVisibleEnough(item(149), 0.5)[0]).toBe(false);
  });
  it('needs only 50% of the viewport for items taller than two screens', () => {
    expect(isVisibleEnough(item(400, 2000), 0.5)).toEqual([true, 20]);
    expect(isVisibleEnough(item(399, 2000), 0.5)[0]).toBe(false);
  });
});

describe('ItemTracker', () => {
  it('becomes seen after 1 s visible, and the hold counts as dwell', () => {
    const t = new ItemTracker();
    t.mount('1', meta);
    t.observe('1', item(300), 0);
    expect(t.snapshot(999)[0]?.phase).toBe('visible');
    const [s] = t.snapshot(1000);
    expect(s?.phase).toBe('seen');
    expect(s?.firstSeenAt).toBe(1000);
    expect(s?.dwellMs).toBe(1000);
    expect(t.snapshot(5000)[0]?.dwellMs).toBe(5000);
  });

  it('says which items changed since it was last asked, so a host need not look at the rest', () => {
    const t = new ItemTracker();
    for (const id of ['1', '2', '3']) t.mount(id, meta);
    t.observe('1', item(300), 0);
    t.observe('2', item(300), 0);
    expect([...t.takeChanged(2000)].sort()).toEqual(['1', '2', '3']); // mounted, and two became seen
    t.observe('2', item(0), 3000); // 2 scrolls away; 1 stays on screen, 3 was never shown
    expect([...t.takeChanged(4000)].sort()).toEqual(['1', '2']);
    expect([...t.takeChanged(5000)]).toEqual(['1']); // only 1 still gathers dwell
    expect(t.get('1')?.dwellMs).toBe(5000);
    expect(t.get('2')?.dwellMs).toBe(3000);
    t.setPaused(true, 6000);
    expect([...t.takeChanged(7000)]).toEqual(['1']);
    expect([...t.takeChanged(8000)]).toEqual([]);
  });

  it('a flick past under 1 s is not seen', () => {
    const t = new ItemTracker();
    t.mount('1', meta);
    t.observe('1', item(300), 0);
    t.observe('1', item(0), 600);
    expect(t.snapshot(10_000)[0]?.phase).toBe('present');
    expect(t.snapshot(10_000)[0]?.dwellMs).toBe(0);
  });

  it('dwell stops when it scrolls away and resumes when back', () => {
    const t = new ItemTracker();
    t.mount('1', meta);
    t.observe('1', item(300), 0);
    t.observe('1', item(0), 3000); // seen at 1000, dwell 3000
    t.observe('1', item(300), 10_000);
    expect(t.snapshot(12_000)[0]?.dwellMs).toBe(5000);
  });

  it('pausing (hidden tab, blurred window, overlay) stops dwell and restarts the hold', () => {
    const t = new ItemTracker();
    t.mount('1', meta);
    t.mount('2', meta);
    t.observe('1', item(300), 0);
    t.observe('2', item(300), 0);
    t.setPaused(true, 1500); // 1 seen at 1000; 2 also seen at 1000
    t.mount('3', meta);
    t.observe('3', item(300), 1600); // visible while paused
    t.setPaused(false, 5000);
    const snap = Object.fromEntries(t.snapshot(5500).map((i) => [i.id, i]));
    expect(snap['1']?.dwellMs).toBe(2000); // 1500 before pause + 500 after
    expect(snap['3']?.phase).toBe('visible'); // hold restarted at 5000
    expect(t.snapshot(6000).find((i) => i.id === '3')?.phase).toBe('seen');
  });

  it('merges re-mounts by platform_item_id (virtualized feeds)', () => {
    const t = new ItemTracker();
    t.mount('1', { kind: 'post' });
    t.observe('1', item(300), 0);
    t.hide('1', 2000); // node recycled
    t.mount('1', { kind: 'post', author: 'late', text: 'filled later' });
    t.observe('1', item(300), 5000);
    const [s] = t.snapshot(6000);
    expect(t.snapshot(6000)).toHaveLength(1);
    expect(s?.mounts).toBe(2);
    expect(s?.dwellMs).toBe(3000);
    expect(s?.meta.author).toBe('late');
  });

  it('marker-hidden items are blocked, never seen', () => {
    const t = new ItemTracker();
    t.block('9', 'reels', { kind: 'reel', author: 'x' });
    t.observe('9', item(300), 0);
    const [s] = t.snapshot(5000);
    expect(s?.phase).toBe('blocked');
    expect(s?.blockedBy).toBe('reels');
    expect(s?.dwellMs).toBe(0);
  });

  it('an item already seen stays seen if hidden later', () => {
    const t = new ItemTracker();
    t.mount('1', meta);
    t.observe('1', item(300), 0);
    t.snapshot(2000);
    t.block('1', 'late-filter', meta);
    expect(t.get('1')?.phase).toBe('seen');
  });

  it('tracks max visible percentage', () => {
    const t = new ItemTracker();
    t.mount('1', meta);
    t.observe('1', item(90), 0);
    t.observe('1', item(270), 100);
    t.observe('1', item(30), 200);
    expect(t.get('1')?.maxVisiblePct).toBe(90);
  });
});
