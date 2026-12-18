import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createTab,
  tabPath,
  findTabShowing,
  insertAfter,
  closeTab,
  cycleTab,
  tabByNumber,
  trimHistory,
  restoreTabs,
  tabBatchAvailability,
  closeOtherTabs,
  closeTabsToRight,
  closeTabsToLeft,
  closeAllTabs,
  cloneTabSet,
  pushTabUndo,
  popTabUndo,
  clampMenuPosition,
  HISTORY_LIMIT,
  TAB_UNDO_LIMIT,
} from '../src/lib/tabs.ts';

const tab = (id, ...paths) => ({ id, history: paths.map(path => ({ path, position: 0, fromEcho: false })), index: paths.length - 1 });

test('a tab shows the visit at its history index', () => {
  assert.equal(tabPath(createTab('a')), '');
  assert.equal(tabPath(createTab('a', '/kb/a.md', 120)), '/kb/a.md');
  assert.equal(tabPath({ ...tab('a', '/kb/a.md', '/kb/b.md'), index: 0 }), '/kb/a.md');
});

test('opening a note already open elsewhere finds that tab, never the home', () => {
  const tabs = [tab('a', '/kb/a.md'), tab('b', '/kb/x.md', '/kb/b.md'), tab('h', '')];
  assert.equal(findTabShowing(tabs, '/kb/b.md')?.id, 'b');
  assert.equal(findTabShowing(tabs, '/kb/x.md'), undefined); // only in b's back history
  assert.equal(findTabShowing(tabs, '/kb/a.md', 'a'), undefined);
  assert.equal(findTabShowing(tabs, ''), undefined);
});

test('new tabs open right after the current one', () => {
  const tabs = [tab('a', ''), tab('b', ''), tab('c', '')];
  assert.deepEqual(insertAfter(tabs, 'a', tab('n', '')).map(t => t.id), ['a', 'n', 'b', 'c']);
  assert.deepEqual(insertAfter(tabs, 'missing', tab('n', '')).map(t => t.id), ['a', 'b', 'c', 'n']);
});

test('closing the active tab moves to its right neighbour, or left at the end', () => {
  const tabs = [tab('a', ''), tab('b', ''), tab('c', '')];
  assert.deepEqual(closeTab({ tabs, activeId: 'b' }, 'b'), { tabs: [tabs[0], tabs[2]], activeId: 'c' });
  assert.equal(closeTab({ tabs, activeId: 'c' }, 'c').activeId, 'b');
  assert.equal(closeTab({ tabs, activeId: 'a' }, 'c').activeId, 'a');
  const single = { tabs: [tabs[0]], activeId: 'a' };
  assert.equal(closeTab(single, 'a'), single); // the last tab stays
});

test('tab switching wraps around and ⌘9 means the last tab', () => {
  const set = { tabs: [tab('a', ''), tab('b', ''), tab('c', '')], activeId: 'c' };
  assert.equal(cycleTab(set, 1), 'a');
  assert.equal(cycleTab({ ...set, activeId: 'a' }, -1), 'c');
  assert.equal(tabByNumber(set.tabs, 2), 'b');
  assert.equal(tabByNumber(set.tabs, 5), undefined);
  assert.equal(tabByNumber(set.tabs, 9), 'c');
});

test('history is capped around the current visit', () => {
  const paths = Array.from({ length: 50 }, (_, i) => `/kb/${i}.md`);
  const long = { ...tab('a', ...paths), index: 40 };
  const trimmed = trimHistory(long);
  assert.equal(trimmed.history.length, HISTORY_LIMIT);
  assert.equal(tabPath(trimmed), '/kb/40.md');
});

test('saved tabs are validated before use', () => {
  assert.equal(restoreTabs(null), null);
  assert.equal(restoreTabs({ tabs: 'nope' }), null);
  const restored = restoreTabs({
    activeId: 'gone',
    tabs: [
      { id: 'a', history: [{ path: '/kb/a.md', position: 50 }], index: 7 },
      { id: 'a', history: [{ path: '/kb/dup.md' }], index: 0 },
      { id: 'b', history: [], index: 0 },
      { id: 'c', history: [{ path: '', position: -4 }, { nope: true }], index: 0 },
    ],
  });
  assert.deepEqual(restored, {
    activeId: 'a',
    tabs: [
      { id: 'a', history: [{ path: '/kb/a.md', position: 50, fromEcho: false }], index: 0 },
      { id: 'c', history: [{ path: '', position: 0, fromEcho: false }], index: 0 },
    ],
  });
});

test('tabBatchAvailability reflects edge positions and single-tab state', () => {
  const tabs = [tab('a', '/kb/a.md'), tab('b', '/kb/b.md'), tab('c', '/kb/c.md')];
  assert.deepEqual(tabBatchAvailability(tabs, 'a'), {
    canCloseOther: true,
    canCloseLeft: false,
    canCloseRight: true,
    canCloseAll: true,
  });
  assert.deepEqual(tabBatchAvailability(tabs, 'b'), {
    canCloseOther: true,
    canCloseLeft: true,
    canCloseRight: true,
    canCloseAll: true,
  });
  assert.deepEqual(tabBatchAvailability(tabs, 'c'), {
    canCloseOther: true,
    canCloseLeft: true,
    canCloseRight: false,
    canCloseAll: true,
  });
  assert.deepEqual(tabBatchAvailability([tab('home', '')], 'home'), {
    canCloseOther: false,
    canCloseLeft: false,
    canCloseRight: false,
    canCloseAll: false,
  });
});

test('closeOtherTabs keeps only the target tab and activates it', () => {
  const set = { tabs: [tab('a', '/kb/a.md'), tab('b', '/kb/b.md'), tab('c', '/kb/c.md')], activeId: 'c' };
  const result = closeOtherTabs(set, 'a');
  assert.equal(result.closedCount, 2);
  assert.deepEqual(result.next.tabs.map(t => t.id), ['a']);
  assert.equal(result.next.activeId, 'a');

  const single = { tabs: [tab('a', '/kb/a.md')], activeId: 'a' };
  assert.equal(closeOtherTabs(single, 'a').closedCount, 0);
  assert.equal(closeOtherTabs(set, 'missing').closedCount, 0);
});

test('closeTabsToRight and closeTabsToLeft preserve active tab when untouched and fallback to target otherwise', () => {
  const set = {
    tabs: [tab('a', '/kb/a.md'), tab('b', '/kb/b.md'), tab('c', '/kb/c.md'), tab('d', '/kb/d.md')],
    activeId: 'c',
  };

  // Closing left of b leaves active c untouched.
  const leftSafe = closeTabsToLeft(set, 'b');
  assert.equal(leftSafe.closedCount, 1);
  assert.deepEqual(leftSafe.next.tabs.map(t => t.id), ['b', 'c', 'd']);
  assert.equal(leftSafe.next.activeId, 'c');

  // Closing left of d removes active c, so d becomes active.
  const leftMoves = closeTabsToLeft(set, 'd');
  assert.equal(leftMoves.closedCount, 3);
  assert.deepEqual(leftMoves.next.tabs.map(t => t.id), ['d']);
  assert.equal(leftMoves.next.activeId, 'd');
  assert.equal(closeTabsToLeft(set, 'a').closedCount, 0);

  // Closing right of b removes active c, so b becomes active.
  const rightMoves = closeTabsToRight(set, 'b');
  assert.equal(rightMoves.closedCount, 2);
  assert.deepEqual(rightMoves.next.tabs.map(t => t.id), ['a', 'b']);
  assert.equal(rightMoves.next.activeId, 'b');

  // Closing right of c keeps active c untouched.
  const rightSafe = closeTabsToRight(set, 'c');
  assert.equal(rightSafe.closedCount, 1);
  assert.deepEqual(rightSafe.next.tabs.map(t => t.id), ['a', 'b', 'c']);
  assert.equal(rightSafe.next.activeId, 'c');
  assert.equal(closeTabsToRight(set, 'd').closedCount, 0);
});

test('closeAllTabs resets to a fresh home tab and skips when already at an empty home tab', () => {
  const set = { tabs: [tab('a', '/kb/a.md'), tab('b', '/kb/b.md')], activeId: 'b' };
  const closed = closeAllTabs(set, 'fresh');
  assert.equal(closed.closedCount, 2);
  assert.equal(closed.next.activeId, 'fresh');
  assert.equal(closed.next.tabs.length, 1);
  assert.equal(tabPath(closed.next.tabs[0]), '');

  const alreadyHome = { tabs: [createTab('h')], activeId: 'h' };
  assert.equal(closeAllTabs(alreadyHome, 'fresh-2').closedCount, 0);
});

test('undo stack deep-clones snapshots, enforces the 10-entry cap, and pops in LIFO order', () => {
  const original = { tabs: [tab('a', '/kb/a.md'), tab('b', '/kb/b.md')], activeId: 'b' };
  let stack = pushTabUndo([], original, 1);
  // Mutating original afterwards must not corrupt the saved snapshot.
  original.tabs[1].history[0].position = 999;
  assert.equal(stack[0].snapshot.tabs[1].history[0].position, 0);
  assert.equal(cloneTabSet(original).tabs[1].history[0].position, 999);

  // Zero-count operations are ignored.
  assert.equal(pushTabUndo(stack, original, 0).length, 1);

  stack = [];
  for (let i = 1; i <= TAB_UNDO_LIMIT + 3; i += 1) {
    stack = pushTabUndo(stack, { tabs: [tab(`t-${i}`, `/kb/${i}.md`)], activeId: `t-${i}` }, i);
  }
  assert.equal(stack.length, TAB_UNDO_LIMIT);
  const firstPop = popTabUndo(stack);
  assert.equal(firstPop.entry?.snapshot.activeId, `t-${TAB_UNDO_LIMIT + 3}`);
  assert.equal(firstPop.stack.length, TAB_UNDO_LIMIT - 1);
  assert.equal(popTabUndo([]).entry, null);
});

test('clampMenuPosition keeps context menus inside viewport edges', () => {
  assert.deepEqual(clampMenuPosition(120, 80, 220, 200, 1280, 800), { x: 120, y: 80 });
  assert.deepEqual(clampMenuPosition(1200, 720, 220, 200, 1280, 800), { x: 1052, y: 592 });
  assert.deepEqual(clampMenuPosition(-10, -5, 220, 200, 1280, 800), { x: 8, y: 8 });
});
