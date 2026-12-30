// Lets a click handler declare navigation intent that `+layout.svelte`'s
// `onNavigate` view-transition hook can't otherwise infer. `onNavigate` only
// sees a real 'back' direction for actual browser back/forward (popstate)
// navigations — a same-origin `<a href>` click (e.g. PageHeader's back
// arrow) always looks like a forward navigation to it, even though it's
// visiting a "previous" screen. Call `markBackNavigation()` in that link's
// `onclick` (fires synchronously before SvelteKit's router processes the
// click) so the hook can read the intent back out.
let pendingDirection: 'back' | null = null;
let pendingSkip = false;

export function markBackNavigation(): void {
	pendingDirection = 'back';
}

/** BottomNav's section-switch links opt out of the transition entirely
 * (PLAN_09_PHASE_REFINEMENTS.md #11 follow-up) — it's reserved for moving between screens
 * within a section, not for jumping to a different bottom-nav tab. */
export function markSkipTransition(): void {
	pendingSkip = true;
}

export function consumeNavDirection(isPopstateBack: boolean): 'back' | 'forward' {
	const direction = isPopstateBack || pendingDirection === 'back' ? 'back' : 'forward';
	pendingDirection = null;
	return direction;
}

export function consumeSkipTransition(): boolean {
	const skip = pendingSkip;
	pendingSkip = false;
	return skip;
}

// Screens reached from the list-detail page (item edit, list settings, …)
// return to it as a structural step to the parent screen, so back can't land
// on an unrelated earlier history entry such as a previous item edit or a
// submenu the user happened to visit before. Most do that with an ordinary
// forward navigation (the item edit page instead pops its own entry with
// `history.back()` when it knows the list is the entry behind it, and otherwise
// replaces its entry). That rules out SvelteKit's own
// scroll restoration, which only runs for a genuine back/forward traversal —
// and even that loses the race against this app's client-only data load: the
// list page starts every fresh mount (this return included — the component
// was fully torn down when it navigated away) with `loading` true and
// `items` empty, so the "Loading…" placeholder is all there is to scroll,
// clamped near the top, with nothing to redo it once the real content
// streams back in. Remembering the scroll position ourselves in the entry
// link's `onclick` and reapplying it once the list has actually reloaded
// (list-detail's own onMount, after `loadAll()` resolves) works around that
// gap. Keyed by listId so a move-to-a-different-list (or any other stale,
// never-consumed entry) can't get replayed onto the wrong list —
// `consumeListScroll` returns null for a mismatched id instead.
let pendingListScroll: { listId: number; scrollY: number } | null = null;

const SCROLL_MEMORY_STORAGE_KEY = 'everylist:rememberListScroll';

/** Guards every browser API access, like $lib/shake.ts and $lib/theme.ts — this module runs during
 * prerendering (Node, no `window`) as well as in the browser. */
function hasWindow(): boolean {
	return typeof window !== 'undefined';
}

/** Settings toggle for the scroll-remembering behavior below — on by default, session-only (the
 * remembered position itself is never written to a database, just this in-memory variable). */
export function getRememberListScrollPreference(): boolean {
	if (!hasWindow()) return true;
	return window.localStorage.getItem(SCROLL_MEMORY_STORAGE_KEY) !== 'off';
}

export function setRememberListScrollPreference(enabled: boolean): void {
	if (!hasWindow()) return;
	window.localStorage.setItem(SCROLL_MEMORY_STORAGE_KEY, enabled ? 'on' : 'off');
	if (!enabled) pendingListScroll = null;
}

export function rememberListScroll(listId: number, scrollY: number): void {
	if (!getRememberListScrollPreference()) return;
	pendingListScroll = { listId, scrollY };
}

export function consumeListScroll(listId: number): number | null {
	const remembered = pendingListScroll;
	pendingListScroll = null;
	return remembered && remembered.listId === listId ? remembered.scrollY : null;
}
