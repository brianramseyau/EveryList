<script lang="ts">
	import { onDestroy, onMount, tick } from 'svelte';
	import { flip } from 'svelte/animate';
	import { slide } from 'svelte/transition';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { Button, Input } from 'flowbite-svelte';
	import type { CategoryDto, ItemDto, ListDto, StoreDto, SubItemDto } from '@everylist/shared';
	import { getToken } from '$lib/api/token';
	import { emailExportList, fetchList, getCachedList } from '$lib/api/lists';
	import { fetchCategories, getCachedCategories } from '$lib/api/categories';
	import { fetchCategoryLearnings } from '$lib/api/category-learnings';
	import {
		createItem,
		deleteItem,
		fetchItems,
		getCachedItems,
		undoDeleteItem,
		updateItem
	} from '$lib/api/items';
	import { createSubItem, deleteSubItem, updateSubItem } from '$lib/api/sub-items';
	import { fetchStoreCategoryOrder, fetchStores, getCachedStores } from '$lib/api/stores';
	import { getSelectedStoreSettings, setSelectedStoreSettings } from '$lib/api/selected-store';
	import { isRowDirty, type StoreFilter } from '$lib/offline/db';
	import { isSelfMutation } from '$lib/offline/self-mutations';
	import { hasPendingCreateForList } from '$lib/offline/sync-queue';
	import { ApiError } from '$lib/api/client';
	import { onAppBackground, onAppResume } from '$lib/app-lifecycle';
	import { onServerReachable } from '$lib/offline/connectivity.svelte';
	import { subscribeToList } from '$lib/realtime';
	import { onConflict, onCreateRejected, onFlushOutcome } from '$lib/offline/flush';
	import { refreshBadgeCount } from '$lib/pwa/badge';
	import { rememberListScroll, consumeListScroll } from '$lib/nav-direction';
	import {
		getShowChecked,
		setShowChecked,
		getExpandedSubtaskIds,
		setExpandedSubtaskIds
	} from '$lib/list-prefs';
	import { getProgressDisplayPreference, type ProgressDisplayPreference } from '$lib/listProgress';
	import { sortableReorder } from '$lib/actions/sortable-reorder';
	import { longPress } from '$lib/actions/long-press';
	import { anchorPanel } from '$lib/actions/anchor-panel';
	import { computeMidpointSortOrder, sortItemsWithinBucket } from '$lib/item-sort-order';
	import { isAtLimit, uncheckedCount } from '$lib/unchecked-limit';
	import { deadlineChip } from '$lib/deadline';
	import { formatRecurrence, ruleFromDto } from '$lib/recurrence';
	import { swipeReveal } from '$lib/actions/swipe-reveal';
	import { splitTextWithLinks } from '$lib/linkify';
	import Icon from '$lib/components/Icon.svelte';
	import ItemAutocomplete from '$lib/components/ItemAutocomplete.svelte';
	import NoteLink from '$lib/components/NoteLink.svelte';
	import PageHeader from '$lib/components/PageHeader.svelte';
	import PasscodeGate from '$lib/components/PasscodeGate.svelte';
	import PopoutMenu from '$lib/components/PopoutMenu.svelte';
	import PopoutMenuItem from '$lib/components/PopoutMenuItem.svelte';
	import UndoToast from '$lib/components/UndoToast.svelte';
	import { registerUndo, clearUndo, runUndo } from '$lib/undo';
	import Loader from '$lib/components/Loader.svelte';

	const listId = $derived(Number(page.params.id));

	let list = $state<ListDto | null>(null);
	// The server is authoritative on permissions — this only mirrors the `role` it already sent
	// back on the list DTO, so a viewer never sees affordances for actions they cannot actually
	// perform. Defense-in-depth still guards the mutating functions themselves (toggleChecked,
	// addItem, removeItem) in case any call site here forgets this check — a rejected mutation
	// should never have been queueable in the first place, not just correctly rejected by the
	// server after the fact.
	const isViewer = $derived(list?.role === 'viewer');
	// A local unlock grant is bound to this list, its current passcode hash, and a foreground
	// session epoch. Backgrounding bumps the epoch and clears the grant, so an in-flight
	// verification from before the background transition cannot unlock a refreshed snapshot; a
	// policy change (new/removed passcodeHash) or list change also invalidates the old grant.
	let unlockSession = $state(0);
	let unlockedGrantKey = $state<string | null>(null);
	const unlockScopeKey = $derived(`${listId}:${list?.passcodeHash ?? ''}:${unlockSession}`);
	const unlocked = $derived(unlockedGrantKey === unlockScopeKey || !list?.passcodeHash);
	let categories = $state<CategoryDto[]>([]);
	let items = $state<ItemDto[]>([]);
	let stores = $state<StoreDto[]>([]);
	// The store currently "shopping at" (PLAN_10_PHASE_VALIDATION_USABILITY.md #0.5) — local/device-only,
	// see $lib/api/selected-store.ts. Drives the category aisle order (via
	// `storeCategoryOverrides`) and the header store icon's color. Which items are
	// *shown* is a separate, decoupled setting (`storeFilter`) so you can walk the
	// store's aisle layout while still seeing items tagged to other stores.
	let selectedStoreId = $state<number | null>(null);
	// Bumped whenever the shopper changes their store selection on this page, so an in-flight
	// refresh cannot re-apply an older selection/filter/aisle order after the choice was made.
	let selectionRevision = 0;
	// Bumped by every optimistic local item mutation. A snapshot fetched before that edit must not
	// overwrite it; executeLoad sees the revision moved and triggers one follow-up fresh read.
	let localItemRevision = 0;
	function noteLocalItemEdit() {
		localItemRevision += 1;
	}
	let pendingScrollRestore: number | null = null;
	let destroyed = false;
	let loading = $state(true);
	let error = $state<string | null>(null);

	let newItemName = $state('');
	let adding = $state(false);
	let itemInputFocused = $state(false);
	// Which bulk-action the inline confirmation banner is asking about — the
	// menu's destructive options (clear checked, uncheck all, clear all) all
	// route through one banner, distinguished by this value.
	let confirmAction = $state<'clearChecked' | 'uncheckAll' | 'clearAll' | null>(null);

	// Ellipses menu's "Share" panel state — swapped in place of the main menu
	// items rather than a separate nested PopoutMenu, so the same click-outside/
	// Escape handling covers both views. Reset via resetShareState() whenever
	// the menu itself closes, so reopening it doesn't resurrect an in-progress
	// email form or "Copied!" flash from the last time it was open.
	let shareView = $state(false);
	let exportingEmail = $state(false);
	let exportEmail = $state('');
	let exportStatus = $state<'idle' | 'sent' | 'error'>('idle');
	let exportErrorMessage = $state('');
	let copied = $state(false);
	let copyTimeout: ReturnType<typeof setTimeout> | undefined;

	// Measured height of the pinned header (title bar + item entry field), fed
	// by PageHeader's `fixed` mode — used both to stick category headings just
	// beneath it and to pad the scrollable content below it. Seeded to 144
	// (the old static `pt-36`) so first paint looks right before PageHeader's
	// own clientHeight measurement corrects it.
	let stickyHeaderHeight = $state(144);

	// Briefly highlights a row when adding matched an existing item instead of
	// creating a new one (PLAN_10_PHASE_VALIDATION_USABILITY.md #0.2) — both the local pre-check and
	// a server-side match (same id already in `items`) route through this.
	let highlightedItemId = $state<number | null>(null);
	let highlightTimeout: ReturnType<typeof setTimeout> | undefined;

	function flashHighlight(itemId: number) {
		highlightedItemId = itemId;
		if (highlightTimeout) clearTimeout(highlightTimeout);
		highlightTimeout = setTimeout(() => {
			highlightedItemId = null;
		}, 1200);
	}

	// Sets the sticky category heading's offset imperatively (rather than a
	// templated style attribute) so it tracks stickyHeaderHeight without
	// re-running the whole element's attribute diff on every resize.
	//
	// Tucked 1px up under the fixed header (its measured height minus one)
	// rather than butting flush against it: on Android/Blink the header and the
	// sticky heading are rasterized on separate compositor layers, and their
	// shared edge rounds to different device-pixel boundaries during a fling,
	// leaving a 1–2px seam where scrolled item text shows through (not seen on
	// desktop or iOS). The header is opaque and z-20 above the heading's z-10,
	// so the 1px overlap is hidden behind it and simply closes the seam.
	function stickyTop(node: HTMLElement, top: number) {
		node.style.top = `${top - 1}px`;
		return {
			update(newTop: number) {
				node.style.top = `${newTop - 1}px`;
			}
		};
	}

	// Checked items stay under their category header instead of moving to a
	// separate section (PLAN_09_PHASE_REFINEMENTS.md #3) — this toggle controls whether
	// they're visible at all, defaulting to shown. Persisted per list/device
	// via $lib/list-prefs so it survives reload and revisiting the list.
	let showChecked = $state(true);
	let progressDisplay = $state<ProgressDisplayPreference>('remaining');

	let unsubscribeRealtime: (() => void) | null = null;
	let unsubscribeConflict: (() => void) | null = null;
	let unsubscribeFlushOutcome: (() => void) | null = null;
	let unsubscribeCreateRejected: (() => void) | null = null;
	let unsubscribeResume: (() => void) | null = null;
	let unsubscribeBackground: (() => void) | null = null;
	let unsubscribeServerReachable: (() => void) | null = null;
	// Shown when the flush loop severs a queued offline add this list rejected (the
	// open-item limit being the routine case) — keyed + auto-dismissed like the undo toast.
	let rejectionToast = $state<{ id: number; message: string } | null>(null);
	let rejectionToastId = 0;
	// Shown when unchecking an item is refused for pushing the list over its open-item
	// limit (PLAN_25_PHASE_OPEN_ITEM_LIMIT.md's 2026-09-03 revision) — a red variant of
	// the same toast shape, since this is a blocked action rather than an undoable one.
	let uncheckBlockedToast = $state<{ id: number; message: string } | null>(null);
	let uncheckBlockedToastId = 0;

	function showUncheckBlocked(message: string) {
		uncheckBlockedToastId += 1;
		uncheckBlockedToast = { id: uncheckBlockedToastId, message };
	}

	// Coarse (touch) pointers get the swipe-to-delete gesture; fine pointers
	// (mouse/trackpad) get a static "×" fallback instead (PLAN_09_PHASE_REFINEMENTS.md #9)
	// — checked once on mount since input capability doesn't change mid-session.
	let isCoarsePointer = $state(false);

	// True while a press-and-hold SortableJS drag is armed (set via
	// sortableReorder's onDragStateChange). The swipe-to-delete/edit gesture
	// must be impossible while a drag is active — otherwise swiping
	// horizontally after the drag arms reveals the delete/edit panels and
	// commits them on drop (see swipe-reveal.ts).
	let dragActive = $state(false);

	// Checked once on mount, same as isCoarsePointer — gates the check-off
	// wipe animation and the flip/slide used to close the gap when a checked
	// item leaves the list (see `toggleChecked` and the item `<li>` below).
	let prefersReducedMotion = $state(false);

	// Item ids mid check-off animation: `item.checked` has already flipped to
	// true (so the checkbox and DB update happen immediately), but the row is
	// kept out of `groups`' hide-checked filter and rendered with the
	// animated wipe instead of the steady line-through classes, so checking
	// an item off reads as "cross it off, then it slides away" instead of an
	// instant disappearance when showChecked is off.
	const CHECK_ANIMATION_MS = 320;
	let checkAnimatingIds = new SvelteSet<number>();

	// Item ids mid "return" animation: an undo (shake or toast tap) just made this item
	// reappear in the list — un-deleted, or unchecked back on while "Hide checked items" had
	// removed it from view. Gates the `<li>`'s slide-in class below so the reverse of the
	// check-off/delete `out:slide` only plays for that specific return, not for every ordinary
	// item that ends up in the DOM (initial load, a plain add, filter changes) — those keep
	// appearing instantly, same as before this existed.
	const UNDO_ANIMATION_MS = 200;
	let undoSlideIds = new SvelteSet<number>();

	// Item ids mid "return" animation where the item never actually left the DOM — unchecking
	// while "Hide checked items" is off, so it was visible in place the whole time. A slide-in
	// has nothing to slide from there (there was no matching out:slide on check-off either, since
	// nothing left), so this instead reverses the check-off strike-wipe: the strikethrough erases
	// from the opposite end it was drawn from. See the `.item-unstrike-wipe` styles below.
	let undoUnstrikeIds = new SvelteSet<number>();

	function markUndoAnimating(itemId: number, kind: 'slide' | 'unstrike') {
		if (prefersReducedMotion) return;
		const ids = kind === 'slide' ? undoSlideIds : undoUnstrikeIds;
		ids.add(itemId);
		setTimeout(() => ids.delete(itemId), UNDO_ANIMATION_MS);
	}

	// Store-specific aisle order, if the shopper has picked a store for this
	// list on this device — purely local, see $lib/api/selected-store.ts.
	let storeCategoryOverrides: Map<number, number> = new SvelteMap();

	const selectedStore = $derived(stores.find((store) => store.id === selectedStoreId) ?? null);

	// Long-press quick-select on the header store icon (a lightweight store
	// switcher that skips the full stores screen). `storeMenuOpen` is the
	// panel's open state; `storeMenuAnchor`/`storeMenuContainer` are the refs
	// the panel is positioned against and the click-outside check keys on.
	let storeMenuOpen = $state(false);
	let storeMenuContainer: HTMLDivElement | undefined = $state();
	let storeMenuAnchor: HTMLAnchorElement | undefined = $state();

	function handleStoreMenuWindowClick(event: MouseEvent) {
		if (!storeMenuOpen || !storeMenuContainer) return;
		// Same composedPath() rationale as PopoutMenu: captured at dispatch
		// time so a menu item swapping its own DOM still reads as "inside".
		if (!event.composedPath().includes(storeMenuContainer)) storeMenuOpen = false;
	}

	function handleStoreMenuWindowKeydown(event: KeyboardEvent) {
		if (storeMenuOpen && event.key === 'Escape') storeMenuOpen = false;
	}

	async function selectStore(storeId: number | null) {
		storeMenuOpen = false;
		if (storeId === selectedStoreId) return;
		selectedStoreId = storeId;
		selectionRevision += 1;
		await setSelectedStoreSettings(listId, { storeId, filter: storeFilter });
		storeCategoryOverrides.clear();
		if (storeId !== null) {
			for (const entry of await fetchStoreCategoryOrder(storeId)) {
				storeCategoryOverrides.set(entry.categoryId, entry.sortOrder);
			}
		}
	}

	// Which items to show, relative to `selectedStore` — decoupled from the store
	// selection so a store can drive the aisle order without hiding items tagged
	// to other stores. `'all'` shows every item; `'store'` shows only the selected
	// store's; `'storeAndUnassigned'` also keeps items with no store.
	let storeFilter = $state<StoreFilter>('store');

	// Only filter once selectedStoreId resolves to a store that's actually still
	// on this list — a stale/orphaned id (e.g. a store removed outside the normal
	// flow) must behave like "no store selected" rather than silently hiding
	// every item with no way to clear it from this screen. `storeFilter` (see the
	// stores page) decides whether a selected store hides other stores' items at
	// all — `'all'` keeps every item on screen regardless of which store it's for.
	const visibleItems = $derived(
		selectedStore === null || storeFilter === 'all'
			? items
			: items.filter(
					(item) =>
						item.storeId === selectedStore.id ||
						(storeFilter === 'storeAndUnassigned' && item.storeId === null)
				)
	);

	const groups = $derived.by(() => {
		const visible = visibleItems.filter(
			(item) => !(item.checked && !showChecked && !checkAnimatingIds.has(item.id))
		);

		// Lists that opt out of categories (PLAN_11_PHASE_LIST_FEATURE_REFINEMENTS.md §E) render as a single
		// flat section, ordered per the list's itemSortOrder — a leftover categoryId from before
		// categories were disabled must not affect grouping or ordering here.
		if (list?.useCategories === false) {
			const flat = sortItemsWithinBucket([...visible], list?.itemSortOrder);
			return flat.length ? [{ category: null, items: flat }] : [];
		}

		const byCategory = new SvelteMap<number | null, ItemDto[]>();
		for (const item of visible) {
			const key = item.categoryId;
			if (!byCategory.has(key)) byCategory.set(key, []);
			byCategory.get(key)!.push(item);
		}

		// itemSortOrder (PLAN_19_PHASE_LIST_FEATURE_TOGGLES.md, extended with 'deadline' by
		// PLAN_24_PHASE_ITEM_DEADLINES.md) only changes the ordering *within* each bucket —
		// category grouping (or lack of it) is unaffected. Sorted in place: setting back
		// into the SvelteMap mid-derivation would invalidate the derived itself.
		for (const bucket of byCategory.values()) {
			sortItemsWithinBucket(bucket, list?.itemSortOrder);
		}

		const orderedCategories = [...categories].sort((a, b) => {
			const aOrder = storeCategoryOverrides.get(a.id) ?? a.sortOrder;
			const bOrder = storeCategoryOverrides.get(b.id) ?? b.sortOrder;
			return aOrder - bOrder;
		});

		const ordered: { category: CategoryDto | null; items: ItemDto[] }[] = [];
		for (const category of orderedCategories) {
			const bucket = byCategory.get(category.id);
			if (bucket?.length) ordered.push({ category, items: bucket });
		}
		const uncategorized = byCategory.get(null);
		if (uncategorized?.length) ordered.push({ category: null, items: uncategorized });
		return ordered;
	});

	const checkedItems = $derived(visibleItems.filter((item) => item.checked));

	const confirmMessage = $derived.by(() => {
		switch (confirmAction) {
			case 'clearChecked': {
				const n = checkedItems.length;
				return n === 1 ? 'Clear 1 checked item?' : `Clear ${n} checked items?`;
			}
			case 'uncheckAll': {
				const n = checkedItems.length;
				return n === 1 ? 'Uncheck 1 item?' : `Uncheck all ${n} items?`;
			}
			case 'clearAll': {
				const n = items.length;
				return n === 1 ? 'Clear all 1 item?' : `Clear all ${n} items?`;
			}
			default:
				return '';
		}
	});

	const showPriceInList = $derived(list?.usePrice !== false && list?.showPriceInList !== false);
	const showStoreInList = $derived(list?.useShops !== false && list?.showStoreInList !== false);

	const totalCents = $derived(visibleItems.reduce((sum, item) => sum + (item.price ?? 0), 0));

	function formatPrice(cents: number): string {
		return (cents / 100).toLocaleString('en-US', {
			style: 'currency',
			currency: 'USD'
		});
	}

	const totalText = $derived(`Total: ${formatPrice(totalCents)}`);

	// Open-item limit (PLAN_25_PHASE_OPEN_ITEM_LIMIT.md): the Dexie-backed in-memory
	// `items` already includes this device's own optimistic offline rows, so the
	// bottom-bar counter and the add gate are exact for everything this client has
	// done; the server-side check (`apps/api`'s unchecked_limit.ts) backstops stale
	// counts against other devices' edits.
	const openLimit = $derived(list?.maxUncheckedItems ?? null);
	const openCount = $derived(uncheckedCount(items));
	const limitReached = $derived(isAtLimit(list, items));
	// Precomputed for the bottom bar so the template interpolates plain strings —
	// inline `${expr}` attribute/text interpolation makes Svelte emit `?? ''`
	// nullish guards that can never fire for these always-number deriveds.
	const counterText = $derived(`${openCount}/${openLimit}`);
	const counterLabel = $derived(`${openCount} of ${openLimit} open items allowed`);

	const progressText = $derived.by(() => {
		if (progressDisplay === 'remaining') {
			const remaining = visibleItems.length - checkedItems.length;
			return `${remaining} of ${visibleItems.length} remaining`;
		}
		return `${checkedItems.length} of ${visibleItems.length} done`;
	});

	type LoadOptions = { fresh?: boolean; silent?: boolean };
	type NormalizedLoadOptions = { fresh: boolean; silent: boolean };
	const LOAD_TIMEOUT_MS = 8000;
	let loadGeneration = 0;
	let activeLoadController: AbortController | null = null;
	// Set when a load failed OR when the cache-first initial paint completed (so an offline/SW
	// fallback gets reconciled when connectivity returns); cleared only by a current successful
	// fresh read. The connectivity monitor's next successful ping retries it.
	let needsFreshRefresh = false;

	/** Latest-trigger-wins load: a new call aborts the previous request and increments the
	 * generation, so a slow/discarded response can neither hold the queue nor overwrite newer
	 * state. Each load also has its own deadline, so nothing can block recovery indefinitely. */
	function loadAll(options: LoadOptions): Promise<boolean> {
		// A resume listener copied before teardown can still run after onDestroy; do not start a
		// new load for an unmounted page or bump the generation the teardown just invalidated.
		if (destroyed) return Promise.resolve(false);
		const generation = ++loadGeneration;
		activeLoadController?.abort();
		const controller = new AbortController();
		activeLoadController = controller;
		const timeoutId = setTimeout(() => controller.abort(), LOAD_TIMEOUT_MS);
		return executeLoad(
			{ fresh: options.fresh === true, silent: options.silent === true },
			generation,
			controller.signal
		).finally(() => {
			clearTimeout(timeoutId);
			if (generation === loadGeneration) activeLoadController = null;
		});
	}

	/** Fresh reconciliation read: bypasses cache fallbacks on every platform. Failure/success
	 * bookkeeping lives in executeLoad so a superseded or failing refresh stays armed for retry. */
	function refreshFromServer(options: { silent?: boolean } = {}): Promise<boolean> {
		return loadAll({ fresh: true, silent: options.silent === true });
	}

	async function restorePendingScroll(): Promise<void> {
		if (pendingScrollRestore === null) return;
		const scrollY = pendingScrollRestore;
		await tick();
		if (destroyed || pendingScrollRestore !== scrollY) return;
		// A cache paint can be shorter than the snapshot that follows, so the browser would clamp
		// the scroll. Keep the position pending until rendered content can actually reach it.
		const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
		if (maxScroll < scrollY) return;
		pendingScrollRestore = null;
		window.scrollTo(0, scrollY);
	}

	async function executeLoad(
		options: NormalizedLoadOptions,
		generation: number,
		signal: AbortSignal
	): Promise<boolean> {
		// Fired immediately, ahead of everything else below — it only needs
		// `listId`, not any of the data those other fetches return, so there's
		// no reason to make it wait behind them. Warms the read-only
		// learned-model cache for this list's offline suggestion fallback
		// (PLAN_17_PHASE_LEARNED_AUTO_CATEGORIZATION.md) as early as possible —
		// e.g. before a user who opens the list and immediately goes offline
		// would otherwise have nothing cached for it yet. Non-blocking, so a
		// failure here doesn't fail the page load.
		void fetchCategoryLearnings(listId);

		// Only the very first load (before `list` exists) should show the loading
		// placeholder — it unmounts the entire keyed item list below, which resets
		// scroll position. Realtime/conflict/flush-outcome refreshes reuse this same
		// function while `list` is already populated, and must patch state in place
		// instead of tearing the DOM down and rebuilding it under the user.
		const itemEditRevisionAtStart = localItemRevision;
		const isFirstLoad = !list;
		if (isFirstLoad) {
			// Paint instantly from Dexie (already includes any of this device's own
			// unacked optimistic edits — see getCachedItems) before the network round
			// trip below even starts, rather than sitting on the loading placeholder
			// for a re-visit to a list we've already fetched once. Only actually skips
			// the placeholder when a cached list row exists; a first-ever visit with
			// nothing cached yet still shows it same as before. A rejected cache read
			// is treated as a cache miss so the network fetch still runs.
			let cachedList: ListDto | undefined;
			let cachedCategories: CategoryDto[] | undefined;
			let cachedItems: ItemDto[] | undefined;
			let cachedStores: StoreDto[] | undefined;
			try {
				[cachedList, cachedCategories, cachedItems, cachedStores] = await Promise.all([
					getCachedList(listId),
					getCachedCategories(listId),
					getCachedItems(listId),
					getCachedStores()
				]);
			} catch {
				cachedList = undefined;
				cachedCategories = undefined;
				cachedItems = undefined;
				cachedStores = undefined;
			}
			if (generation !== loadGeneration) return false;
			if (cachedList) {
				// getCachedCategories/getCachedItems/getCachedStores can only resolve
				// `undefined` when getDb() has no IndexedDB to hand back — the same gate
				// getCachedList just passed to get here, so they're guaranteed defined too.
				list = cachedList;
				categories = cachedCategories!;
				items = cachedItems!;
				stores = cachedStores!;
				loading = false;
				// A previous loadAll's network failure may have left an error showing —
				// it no longer does now that cached data is on screen. If the
				// revalidation below also fails, its catch sets it again.
				error = null;
				reconcileExpandedSubtasks();
				void restorePendingScroll();
			} else {
				loading = true;
			}
		}
		try {
			const [nextList, nextCategories, nextItems, nextStores] = await Promise.all([
				fetchList(listId, { fresh: options.fresh, signal }),
				fetchCategories(listId, { fresh: options.fresh, signal }),
				fetchItems(listId, { fresh: options.fresh, signal }),
				fetchStores(listId, { fresh: options.fresh, signal })
			]);
			if (generation !== loadGeneration) return false;

			// Commit the refreshed list data as soon as it arrives. Waiting for store settings or
			// aisle order before assigning items used to let a local check-off done during that
			// wait be overwritten by this older snapshot.
			const itemSnapshotSuperseded = itemEditRevisionAtStart !== localItemRevision;
			list = nextList;
			categories = nextCategories;
			if (!itemSnapshotSuperseded) items = nextItems;
			stores = nextStores;
			loading = false;

			// A completed item's sub-tasks panel should end up collapsed regardless
			// of *how* it got completed — this call is what catches the offline
			// cases loadAll's other callers rely on it for (see its own doc
			// comment): a queued sub-task check whose server-side auto-complete
			// only lands once the flush loop replays it after reconnecting, or a
			// co-shopper completing the item on another device while this one was
			// offline. The direct, non-`loadAll` path (this device manually
			// checking the box) collapses immediately via `collapseIfComplete`
			// instead, since there's no reload to hang this off of there.
			reconcileExpandedSubtasks();

			error = null;
			// Initial cache-first/offline reads still owe the screen a server-confirmed snapshot;
			// a successful fresh read is the only thing that clears the retry flag.
			needsFreshRefresh = !options.fresh || itemSnapshotSuperseded;
			void restorePendingScroll();

			if (itemSnapshotSuperseded) {
				// Keep the newer local edit on screen and fetch a snapshot that includes it.
				void refreshFromServer({ silent: true });
				return true;
			}

			// Apply the selection/filter/aisle order separately, and only if the shopper did not
			// change their choice while this read or the aisle-order request was in flight.
			const selectionAtStart = selectionRevision;
			const settings = await getSelectedStoreSettings(listId);
			if (generation !== loadGeneration) return false;

			// A store detached from this list since the preference was saved must behave like
			// "no store selected" — skip its aisle-order request (which would 403 and discard
			// the snapshot) and show the list unfiltered.
			const storeStillAttached =
				settings.storeId !== null && nextStores.some((store) => store.id === settings.storeId);
			const effectiveStoreId = storeStillAttached ? settings.storeId : null;
			const overrideEntries = effectiveStoreId
				? await fetchStoreCategoryOrder(effectiveStoreId, { fresh: options.fresh, signal })
				: [];
			if (generation !== loadGeneration) return false;
			if (selectionRevision !== selectionAtStart) return true;

			selectedStoreId = effectiveStoreId;
			// A null effective store disables filtering and aisle order; keeping the saved filter
			// preserves an "all items" choice when no store is selected.
			storeFilter = settings.filter;
			storeCategoryOverrides.clear();
			for (const entry of overrideEntries) {
				storeCategoryOverrides.set(entry.categoryId, entry.sortOrder);
			}
			return true;
		} catch (err) {
			// A superseded/aborted load must not touch the newer load's state or retry flag.
			if (generation !== loadGeneration) return false;
			needsFreshRefresh = true;
			// Background reconciliation failures keep an already-visible list without an error
			// banner, but with nothing on screen the user still needs the failure message.
			if (!options.silent || !list) {
				error = err instanceof ApiError ? err.message : 'Failed to load list.';
			}
			return false;
		} finally {
			if (generation === loadGeneration) loading = false;
		}
	}

	// Backgrounding the app/tab re-locks a passcode-protected list even though this page stays
	// mounted — leaving/closing already re-locks it for free since the grant is unpersisted
	// component state. Bumping the session epoch also remounts the gate (cancelling an in-flight
	// PIN/biometric attempt) and invalidates its callback's grant key.
	function lockOnHide() {
		unlockedGrantKey = null;
		unlockSession += 1;
	}

	// Called from every click that navigates into item edit or list settings —
	// see nav-direction.ts's `rememberListScroll` for why returning from those
	// screens (now an ordinary forward navigation to this list) still restores
	// the scroll position the user left from.
	function rememberScrollForNavigation() {
		rememberListScroll(listId, window.scrollY);
	}

	// The header's own back arrow (to the lists overview) remembers the scroll
	// position so tapping back into this same list later can restore it the
	// same way `rememberedScroll` does above.
	async function returnToLists() {
		rememberListScroll(listId, window.scrollY);
		await goto(resolve('/lists'));
	}

	onMount(() => {
		if (!getToken()) {
			void goto(resolve('/login'));
			return;
		}
		isCoarsePointer = window.matchMedia('(pointer: coarse)').matches;
		prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		showChecked = getShowChecked(listId);
		for (const id of getExpandedSubtaskIds(listId)) expandedItemIds.add(id);
		progressDisplay = getProgressDisplayPreference();
		// A back-navigation into this page (see nav-direction.ts's
		// `rememberListScroll`) has SvelteKit apply its own restored scroll
		// position before this component's own data even starts loading — the
		// page is still just the "Loading…" placeholder at that instant, too
		// short to hold it, so the browser clamps to the top and nothing
		// redoes it once the real content is back. Keep the position pending
		// until the first usable snapshot paints; a superseded/failed initial
		// load must not consume it or scroll against the loader.
		pendingScrollRestore = consumeListScroll(listId);
		void loadAll({ fresh: false });
		unsubscribeRealtime = subscribeToList(
			listId,
			(event) => {
				// Our own edit's broadcast (sent right after the flush clears `_dirty`)
				// is suppressed — the optimistic update already reflects it, so
				// reloading would just churn the DOM mid-gesture (see PLAN_14_PHASE_SYNC_STATUS_OBSERVABILITY.md).
				if (isSelfMutation(event.entityType, event.entityId)) return;
				void (async () => {
					// A `create` broadcast can't be matched against `isSelfMutation` above — the
					// creating client only learns the row's real id from its own request's response,
					// by which point the broadcast (a separate SSE connection, no ordering guarantee
					// against that response) may already have arrived. If this list has one of our own
					// item creates that's *recently* queued (see `hasPendingCreateForList`'s time cap —
					// deliberately not "any pending create, however old," so a long-offline queued
					// create doesn't suppress a genuinely concurrent create from another device on this
					// list for the whole time it stays queued), a reload here would race that create's
					// own resolution: `fetchItems()` would merge the server's now-real row in alongside
					// the not-yet-deleted optimistic temp row, rendering the same item twice under two
					// different ids until the next reload. Skip it — the in-flight create already
					// patches `items` directly once it resolves. See AGENTS.md's sortable-prototype E2E
					// flake writeup for the failure this reproduces.
					// Same race for sub-task creates (`createSubItem` queues `listId` on its payload so
					// this lookup can match it).
					if (
						event.op === 'create' &&
						(event.entityType === 'item' || event.entityType === 'sub_item') &&
						(await hasPendingCreateForList(event.entityType, listId))
					) {
						return;
					}
					// An unacked local edit on this exact row means the eventual flush response is
					// authoritative, not this racing broadcast — suppress it (see PLAN_05_PHASE_OFFLINE_PWA.md §4).
					const dirty = await isRowDirty(event.entityType, event.entityId);
					// Silent auto-refresh: the removed "This list was updated" toast was the only
					// previous effect, so re-run the load to keep the list fresh (PLAN_14_PHASE_SYNC_STATUS_OBSERVABILITY.md).
					if (!dirty) void refreshFromServer();
				})();
			},
			// The foreground wait timed out and the replacement subscription only became ready
			// later — a change broadcast in that gap reached neither the socket listener nor the
			// earlier snapshot, so reconcile once more now that live delivery is restored.
			() => {
				if (getToken()) void refreshFromServer({ silent: true });
			}
		);
		// The shared foreground signal is registered AFTER the realtime subscription above, so
		// lifecycle dispatch awaits its resubscribe before this fresh fetch starts. That closes
		// the gap where an update lands between reconnecting and fetching the snapshot.
		unsubscribeResume = onAppResume(async () => {
			if (!getToken()) return;
			await refreshFromServer({ silent: true });
		});
		// Connectivity monitor retries a deferred reconciliation once the server answers again.
		unsubscribeServerReachable = onServerReachable(() => {
			if (!needsFreshRefresh) return;
			// A failed retry leaves the flag set (executeLoad sets it on failure and clears it
			// only on a successful fresh read), so the next successful ping tries again.
			void refreshFromServer({ silent: true });
		});
		// Shared across PWA and native: backgrounding re-locks even while the page stays mounted.
		unsubscribeBackground = onAppBackground(lockOnHide);
		// The offline flush loop's own conflict reconciliation (offline/flush.ts) can leave this
		// page's in-memory `items`/etc. stale relative to the server's merged copy — there's no live
		// broadcast to catch it, since it happened while this client was offline. Same silent
		// refresh flow as a realtime event, not suppressed by `_dirty` since the flush already
		// cleared it.
		unsubscribeConflict = onConflict(() => {
			void refreshFromServer();
		});
		// A successful flush of this client's own queued offline edits has no realtime broadcast
		// to catch it — the SSE connection is usually still reconnecting when the `online`-driven
		// flush runs, so the broadcast is lost. Reload once the queue drains so the DOM adopts the
		// server's authoritative copy (real ids for offline-created rows, bumped versions) instead
		// of leaving the optimistic temp-id/stale rows on screen until a manual refresh.
		unsubscribeFlushOutcome = onFlushOutcome(({ ok }) => {
			if (ok) void refreshFromServer();
		});
		// A queued offline create the server terminally rejected at flush time (e.g. the
		// open-item limit — the local count was stale against another device's edits) has
		// had its optimistic row severed by the flush loop; say so here rather than letting
		// the item silently vanish on the next reload. Other lists' rejections are ignored.
		unsubscribeCreateRejected = onCreateRejected((event) => {
			if (
				(event.entityType !== 'item' && event.entityType !== 'sub_item') ||
				event.listId !== listId
			)
				return;
			rejectionToastId += 1;
			rejectionToast = {
				id: rejectionToastId,
				message: event.name
					? `${event.name} wasn't added — ${event.message}`
					: `${event.entityType === 'sub_item' ? 'Sub-task' : 'Item'} wasn't added — ${event.message}`
			};
		});
	});

	onDestroy(() => {
		// Invalidate and abort any in-flight load so leaving the page releases the resume
		// listener and a late response cannot patch an unmounted component's state.
		destroyed = true;
		pendingScrollRestore = null;
		loadGeneration += 1;
		activeLoadController?.abort();
		activeLoadController = null;
		unsubscribeRealtime?.();
		unsubscribeResume?.();
		unsubscribeBackground?.();
		unsubscribeServerReachable?.();
		unsubscribeConflict?.();
		unsubscribeFlushOutcome?.();
		unsubscribeCreateRejected?.();
		if (highlightTimeout) clearTimeout(highlightTimeout);
		// Leaving the page forfeits its undo window — a shake on some other page later shouldn't
		// reach back into a callback closed over this now-destroyed component's state.
		clearUndo();
	});

	async function addItem(rawName: string) {
		if (adding) return;
		// The add-item form is hidden entirely for a viewer (see the `!isViewer` guard around its
		// `{#if}` below), so this can't actually be reached from the UI — kept as defense-in-depth
		// in case a future call site (e.g. ItemAutocomplete's onselect, reused elsewhere) forgets.
		/* v8 ignore next */
		if (isViewer) return;
		// Hard block at the open-item limit (PLAN_25_PHASE_OPEN_ITEM_LIMIT.md) — the
		// add input is disabled at the limit, so — like the viewer guard above — this
		// can't be reached from the UI; kept for defense-in-depth (the server's own
		// 400 backstops stale counts regardless).
		/* v8 ignore next */
		if (limitReached) {
			error = `This list allows at most ${openLimit} open items — check one off to add more.`;
			return;
		}
		const name = rawName.trim();
		if (!name) return;

		// Best-effort local pre-check against what's already loaded (PLAN_10_PHASE_VALIDATION_USABILITY.md
		// #0.2) — an unchecked match is left alone, just highlighted, so the input
		// isn't cleared and no request is made. A checked match still needs the
		// server round-trip (it flips checked → unchecked), so it falls through.
		const normalized = name.toLowerCase();
		const existingUnchecked = items.find(
			(item) => !item.checked && item.name.trim().toLowerCase() === normalized
		);
		if (existingUnchecked) {
			flashHighlight(existingUnchecked.id);
			return;
		}

		adding = true;
		try {
			const item = await createItem(listId, { name }, { insertPosition: list?.insertPosition });
			// The server may have matched an existing item instead of creating a new
			// one (a checked match it unchecked) — replace that row in place rather
			// than appending a duplicate.
			const existingIndex = items.findIndex((current) => current.id === item.id);
			noteLocalItemEdit();
			items =
				existingIndex === -1
					? [...items, item].sort((a, b) => a.sortOrder - b.sortOrder)
					: items.map((current, index) => (index === existingIndex ? item : current));
			flashHighlight(item.id);
			newItemName = '';
			// A matched existing item was really just unchecked, not created — undoing "add" there
			// means re-checking it, not deleting a pre-existing item.
			if (existingIndex === -1) {
				showUndo('Item added', () => undoAddItem(item));
			} else {
				showUndo('Item added', () => undoToggleChecked(item, false));
			}
		} catch (err) {
			// A checked match with no room falls into this same rejection (re-adding its
			// name is an uncheck) — route it to the same red toast as the checkbox gate.
			if (err instanceof ApiError && isUncheckedLimitError(err)) {
				showUncheckBlocked(err.message);
			} else {
				error = err instanceof ApiError ? err.message : 'Failed to add item.';
			}
		} finally {
			adding = false;
		}
	}

	async function handleAddItem(event: SubmitEvent) {
		event.preventDefault();
		await addItem(newItemName);
	}

	// The server's machine-readable code for a full-list rejection (apps/api's
	// `unchecked_limit.ts`) — used to route a stale-count backstop rejection to the
	// same red toast as the local pre-check, instead of the generic error banner.
	function isUncheckedLimitError(err: ApiError): boolean {
		return (
			!!err.body &&
			typeof err.body === 'object' &&
			(err.body as { code?: unknown }).code === 'unchecked_limit_reached'
		);
	}

	// The server's machine-readable code for a parent item with open sub-tasks
	// (apps/api's `subtask_completion.ts`) — routed to the same red toast as the
	// open-item limit above, rather than the generic error banner.
	function isSubtasksIncompleteError(err: ApiError): boolean {
		return (
			!!err.body &&
			typeof err.body === 'object' &&
			(err.body as { code?: unknown }).code === 'subtasks_incomplete'
		);
	}

	function subtaskProgress(item: ItemDto): { label: string; complete: boolean } {
		// Only rendered for an item that has sub-tasks (see the badge's `{#if}`).
		const total = item.subItems!.length;
		const done = total - openSubtaskCount(item);
		return { label: `${done}/${total}`, complete: done === total };
	}

	function openSubtaskCount(item: ItemDto): number {
		return item.subItems?.filter((subtask) => !subtask.checked).length ?? 0;
	}

	async function toggleChecked(item: ItemDto) {
		if (isViewer) return;
		const nextChecked = !item.checked;
		// Hard block unchecking an item that would push the list over its open-item
		// limit (PLAN_25_PHASE_OPEN_ITEM_LIMIT.md's 2026-09-03 revision, from manual
		// testing) — mirrors the add-gate's local pre-check; the server's own 400
		// backstops stale counts below.
		if (!nextChecked && isAtLimit(list, items)) {
			showUncheckBlocked(
				`This list allows at most ${openLimit} open items — check one off or remove one before unchecking this.`
			);
			return;
		}
		// Same local-pre-check shape as the open-item limit above, for a parent item
		// with open sub-tasks (PLAN_29_PHASE_SUBTASKS.md) — the server's own 400
		// backstops a stale local count below.
		if (nextChecked && list?.useSubtasks === true) {
			const openSubtasks = openSubtaskCount(item);
			if (openSubtasks > 0) {
				showUncheckBlocked(
					openSubtasks === 1
						? 'Finish the 1 remaining sub-task before checking this off.'
						: `Finish the ${openSubtasks} remaining sub-tasks before checking this off.`
				);
				return;
			}
		}
		noteLocalItemEdit();
		items = items.map((current) =>
			current.id === item.id ? { ...current, checked: nextChecked } : current
		);
		const wasExpanded = expandedItemIds.has(item.id);
		if (nextChecked) collapseIfComplete(item.id);
		if (nextChecked && !prefersReducedMotion) {
			checkAnimatingIds.add(item.id);
			setTimeout(() => checkAnimatingIds.delete(item.id), CHECK_ANIMATION_MS);
		} else {
			checkAnimatingIds.delete(item.id);
		}
		showUndo(nextChecked ? 'Item checked' : 'Item unchecked', () =>
			undoToggleChecked(item, nextChecked)
		);
		try {
			await updateItem(listId, item.id, { checked: nextChecked });
			void refreshBadgeCount();
		} catch (err) {
			// The optimistic collapse above assumed the completion would land — it didn't, so put
			// the panel back the way the user had it.
			if (wasExpanded && nextChecked && !expandedItemIds.has(item.id)) {
				expandedItemIds.add(item.id);
				setExpandedSubtaskIds(listId, [...expandedItemIds]);
			}
			if (
				err instanceof ApiError &&
				(isUncheckedLimitError(err) || isSubtasksIncompleteError(err))
			) {
				// This action's own undo is moot — the completion never happened.
				dismissUndo();
				showUncheckBlocked(err.message);
			} else {
				error = err instanceof ApiError ? err.message : 'Failed to update item.';
			}
			void refreshFromServer();
		}
	}

	/** A lighter-weight sibling of `loadAll` for the one thing checking a
	 * sub-task off might have changed server-side that the optimistic update
	 * above doesn't cover: the parent item's own `checked` state, if the
	 * list's sub-task auto-complete setting just fired. Re-running the *whole*
	 * `loadAll` for that — list, categories, stores, the category-learning
	 * cache warm-up, store-category-order overrides — fires a pile of
	 * unrelated requests on every single sub-task tap; refetching just the
	 * items covers it. Best-effort and silent on failure (offline, most
	 * commonly) — same as `loadAll`, the offline flush-outcome/realtime paths
	 * are what actually reconcile this device once it's back online. */
	async function refreshItemsAfterSubtaskChange() {
		const generationAtStart = loadGeneration;
		const itemRevisionAtStart = localItemRevision;
		try {
			const nextItems = await fetchItems(listId);
			if (destroyed || generationAtStart !== loadGeneration) return;
			if (itemRevisionAtStart !== localItemRevision) {
				// A newer local edit landed while this read was in flight; keep it and fetch a fresh
				// snapshot so the server's parent auto-complete is still applied.
				void refreshFromServer({ silent: true });
				return;
			}
			items = nextItems;
			reconcileExpandedSubtasks();
		} catch {
			// Best-effort — offline or a transient failure, no worse off than
			// before this call, and loadAll's own reload paths will catch up.
		}
	}

	async function toggleSubtaskChecked(item: ItemDto, subtask: SubItemDto) {
		if (isViewer) return;
		const nextChecked = !subtask.checked;
		noteLocalItemEdit();
		items = items.map((current) =>
			current.id === item.id
				? {
						...current,
						subItems: current.subItems?.map((row) =>
							row.id === subtask.id ? { ...row, checked: nextChecked } : row
						)
					}
				: current
		);
		try {
			const result = await updateSubItem(listId, item.id, subtask.id, { checked: nextChecked });
			// `updateSubItem` resolves to `undefined` when offline (or already
			// queued behind other pending work on this row) — the mutation was
			// only queued, not actually confirmed against the server, so there's
			// nothing new to refetch yet. Refetching anyway would be actively
			// harmful here, not just wasted: the API GET cache's NetworkFirst
			// strategy falls back to its last cached response when offline
			// instead of failing, so `refreshItemsAfterSubtaskChange` would
			// "succeed" with pre-change data and clobber the optimistic update
			// above with it. Once this device is back online, the flush loop's
			// own outcome reload (see onMount's onFlushOutcome) is what picks up
			// whatever the server actually did — including any auto-complete.
			if (result) {
				// The server may have auto-completed the parent (list's
				// useSubtaskAutoComplete setting) — refetch items to pick that up,
				// since the optimistic update above only touched the sub-task
				// itself. Collapses the panel too if that's what just happened
				// (see reconcileExpandedSubtasks).
				void refreshItemsAfterSubtaskChange();
			}
		} catch (err) {
			error = err instanceof ApiError ? err.message : 'Failed to update sub-task.';
			void refreshFromServer();
		}
	}

	let newSubtaskDrafts = $state<Record<number, string>>({});

	async function addSubtask(item: ItemDto) {
		// The add form isn't rendered for a viewer, so this can't actually be reached from the UI —
		// kept as defense-in-depth.
		/* v8 ignore next */
		if (isViewer) return;
		const name = (newSubtaskDrafts[item.id] ?? '').trim();
		if (!name) return;
		newSubtaskDrafts = { ...newSubtaskDrafts, [item.id]: '' };
		try {
			// Patch the new sub-item into `items` directly from the return value
			// (the optimistic temp row while offline, the real one once synced)
			// — same as `addItem` above does for top-level items — rather than
			// reloading from the network to pick it up. A reload here would be
			// actively wrong when offline: the API GET cache's NetworkFirst
			// strategy falls back to its last cached response instead of
			// failing, so it would "succeed" with the pre-add list and the new
			// sub-task just wouldn't appear until something else reloads later.
			const created = await createSubItem(listId, item.id, name);
			noteLocalItemEdit();
			items = items.map((current) =>
				current.id === item.id
					? { ...current, subItems: [...(current.subItems ?? []), created] }
					: current
			);
		} catch (err) {
			error = err instanceof ApiError ? err.message : 'Failed to add sub-task.';
		}
	}

	async function removeSubtask(item: ItemDto, subtask: SubItemDto) {
		// The delete button isn't rendered for a viewer, so this can't actually be reached from the
		// UI — kept as defense-in-depth.
		/* v8 ignore next */
		if (isViewer) return;
		noteLocalItemEdit();
		items = items.map((current) =>
			current.id === item.id
				? { ...current, subItems: current.subItems?.filter((row) => row.id !== subtask.id) }
				: current
		);
		try {
			await deleteSubItem(listId, item.id, subtask.id);
		} catch (err) {
			error = err instanceof ApiError ? err.message : 'Failed to delete sub-task.';
			void refreshFromServer();
		}
	}

	// Populated from localStorage in onMount (see getExpandedSubtaskIds) once
	// `listId` is known, so a row's expanded/collapsed state survives reloads
	// and revisits rather than always starting collapsed.
	const expandedItemIds = new SvelteSet<number>();

	function toggleSubtasksExpanded(itemId: number) {
		if (expandedItemIds.has(itemId)) expandedItemIds.delete(itemId);
		else expandedItemIds.add(itemId);
		setExpandedSubtaskIds(listId, [...expandedItemIds]);
	}

	/** The single decision for a short tap/click on an item row (outside its
	 *  checkbox and other controls). Open sub-tasks take priority so the tap
	 *  reveals them; otherwise only lists that opted into row-tap checking may
	 *  toggle the item. Checkbox-only lists do nothing here. */
	function handleItemRowTap(item: ItemDto) {
		if (list?.useSubtasks === true && openSubtaskCount(item) > 0) {
			toggleSubtasksExpanded(item.id);
			return;
		}
		if (list?.useRowTapCheck === true) void toggleChecked(item);
	}

	function canTapItemRow(item: ItemDto): boolean {
		return (
			(list?.useSubtasks === true && openSubtaskCount(item) > 0) ||
			(!isViewer && list?.useRowTapCheck === true)
		);
	}

	/** Desktop name click path. On coarse pointers swipeReveal.onTap handles it
	 *  (and swipeReveal is disabled on fine pointers), so only this branch needs
	 *  a click handler. Links and controls inside the row keep their own action. */
	function handleItemNameClick(event: MouseEvent, item: ItemDto) {
		if ((event.target as HTMLElement).closest('a, button, input, textarea, select, label')) return;
		handleItemRowTap(item);
	}

	/** Completing an item collapses its sub-tasks panel back down, since there's nothing left to
	 * act on there. Only called once the item is already marked checked in `items` (see
	 * `toggleChecked`); loads that pick up a completion this device didn't cause itself go
	 * through `reconcileExpandedSubtasks` instead. */
	function collapseIfComplete(itemId: number) {
		if (!expandedItemIds.delete(itemId)) return;
		setExpandedSubtaskIds(listId, [...expandedItemIds]);
	}

	/** Same idea as `collapseIfComplete`, swept across every currently-expanded
	 * item after `items` gets reloaded wholesale — `loadAll` is what actually
	 * picks up a completion this device didn't just cause itself: a queued
	 * sub-task check's auto-complete landing only once the offline flush loop
	 * replays it, a conflict reconciliation, a realtime broadcast from another
	 * device, or another tab/device completing the item while this one was
	 * offline. Those all go through `items = await fetchItems(...)` (or the
	 * Dexie cache read on first paint) with no single mutation to hang a
	 * targeted `collapseIfComplete` call off of. */
	function reconcileExpandedSubtasks() {
		if (expandedItemIds.size === 0) return;
		let changed = false;
		for (const id of [...expandedItemIds]) {
			const current = items.find((row) => row.id === id);
			if (current?.checked) {
				expandedItemIds.delete(id);
				changed = true;
			}
		}
		if (changed) setExpandedSubtaskIds(listId, [...expandedItemIds]);
	}

	// Fires once, on release, with the dragged item's new immediate
	// neighbors (see sortable-reorder.ts) — `sortOrder` is derived from
	// *their* real sortOrder values (fractional indexing), never from a flat
	// position. A flat index collides with whatever other item already had
	// that value (everything gets its sortOrder from an ever-increasing
	// per-list counter at creation time — see items_controller.ts's
	// `nextSortOrder`), and since SQLite doesn't define a tiebreak for equal
	// `ORDER BY sortOrder` values, a collision could silently reshuffle the
	// list on the next load even though nothing else changed.
	async function handleItemDrop(params: {
		itemId: number;
		toContainerId: number | null;
		beforeItemId: number | null;
		afterItemId: number | null;
	}) {
		// Drag-reorder is disabled for a viewer (see sortableReorder's `disabled` option below), so
		// this can't actually be reached from the UI — kept as defense-in-depth.
		/* v8 ignore next */
		if (isViewer) return;
		const draggedItem = items.find((current) => current.id === params.itemId);
		// The dragged row is always still present at drop time — nothing
		// mutates `items` mid-gesture.
		/* v8 ignore next */
		if (!draggedItem) return;

		const withoutDragged = items.filter((current) => current.id !== draggedItem.id);
		const beforeItem = withoutDragged.find((current) => current.id === params.beforeItemId);
		const afterItem = withoutDragged.find((current) => current.id === params.afterItemId);
		const insertAt = beforeItem
			? withoutDragged.indexOf(beforeItem) + 1
			: afterItem
				? withoutDragged.indexOf(afterItem)
				: withoutDragged.length;
		const newSortOrder = computeMidpointSortOrder(beforeItem?.sortOrder, afterItem?.sortOrder);

		// Reassigns categoryId when the drop lands in a different section —
		// matching AnyList's drag-to-recategorize. Categories-disabled lists have
		// only one (uncategorized) container, so leave categoryId untouched —
		// otherwise every drag would clear whatever value the item already had.
		const updatedItem: ItemDto = {
			...draggedItem,
			categoryId: list?.useCategories === false ? draggedItem.categoryId : params.toContainerId,
			sortOrder: newSortOrder
		};

		withoutDragged.splice(insertAt, 0, updatedItem);
		noteLocalItemEdit();
		items = withoutDragged;

		try {
			await updateItem(listId, draggedItem.id, {
				categoryId: updatedItem.categoryId,
				sortOrder: newSortOrder
			});
		} catch (err) {
			error = err instanceof ApiError ? err.message : 'Failed to reorder item.';
			void refreshFromServer();
		}
	}

	async function removeItem(item: ItemDto) {
		// Every caller (removeItemWithUndo, clearChecked, clearAllItems) is itself gated on
		// `!isViewer` before reaching here, so this can't actually be reached from the UI — kept
		// as defense-in-depth.
		/* v8 ignore next */
		if (isViewer) return;
		noteLocalItemEdit();
		items = items.filter((current) => current.id !== item.id);
		try {
			await deleteItem(listId, item.id);
		} catch (err) {
			error = err instanceof ApiError ? err.message : 'Failed to delete item.';
			void refreshFromServer();
		}
	}

	// Undo (PLAN_20_PHASE_UNDO_DELETE_TOAST.md, generalized in PLAN_21_PHASE_SHAKE_TO_UNDO.md) — the
	// toast itself is page-local `$state` (a shared cross-page reactive value, read directly by
	// every independently mounted page instance across a test run, broke Svelte's reactivity
	// tracking), but the actual undo callback is also registered into `$lib/undo.ts`'s plain,
	// non-reactive slot, which the app-wide shake gesture (wired up in the root layout, outside
	// this page's component tree) can trigger with no idea this page even exists. Either trigger —
	// this page's own toast button, or a shake — runs the same wrapped callback, which clears this
	// page's own toast state as its first step. One slot: a second undoable action while a toast is
	// showing replaces it outright, same as Gmail/Todoist's "latest wins" — the superseded action is
	// simply no longer undoable.
	let pendingUndo = $state<{ id: number; message: string } | null>(null);
	let undoIdCounter = 0;

	function showUndo(message: string, action: () => Promise<void>) {
		undoIdCounter += 1;
		pendingUndo = { id: undoIdCounter, message };
		registerUndo(async () => {
			pendingUndo = null;
			await action();
		});
	}

	function dismissUndo() {
		pendingUndo = null;
		clearUndo();
	}

	// Wraps only the two direct single-item delete gestures (swipe and the X button), not
	// `clearChecked`'s bulk path, which keeps calling `removeItem` directly.
	function removeItemWithUndo(item: ItemDto) {
		// The swipe gesture and the X delete button are both disabled/hidden for a viewer, so this
		// can't actually be reached from the UI — kept as defense-in-depth.
		/* v8 ignore next */
		if (isViewer) return;
		showUndo('Item deleted', () => undoRemove(item));
		void removeItem(item);
	}

	async function undoRemove(item: ItemDto) {
		// `removeItem`'s own delete request can fail independently (e.g. the server rejected it) and
		// self-heal via `loadAll()`, which may already have put the item back into `items` before
		// Undo is clicked — concatenating unconditionally would then duplicate it.
		if (!items.some((current) => current.id === item.id)) {
			markUndoAnimating(item.id, 'slide');
			noteLocalItemEdit();
			items = [...items, item].sort((a, b) => a.sortOrder - b.sortOrder);
		}
		try {
			await undoDeleteItem(listId, item.id);
		} catch (err) {
			error = err instanceof ApiError ? err.message : 'Failed to undo delete.';
			void refreshFromServer();
		}
	}

	// Shared by both the checked-toggle undo below and the add-item undo's "actually matched an
	// existing checked item" branch — reverts a single item's `checked` flag back to what it was
	// before `toggleChecked` (or the auto-uncheck-on-re-add) flipped it.
	async function undoToggleChecked(item: ItemDto, checkedApplied: boolean) {
		const revertTo = !checkedApplied;
		// Only unchecking brings the item back — the opposite direction (re-checking) removes it
		// when hidden, which `out:slide` already covers, or just re-strikes it in place, which the
		// ordinary check-off strike-wipe already covers. Whether the returning item was actually
		// hidden (and so needs a slide-in) or stayed visible in place (and so needs the reverse
		// strike instead) depends on `showChecked` *now*, not on whatever it was when it was
		// checked off.
		if (!revertTo) markUndoAnimating(item.id, showChecked ? 'unstrike' : 'slide');
		noteLocalItemEdit();
		items = items.map((current) =>
			current.id === item.id ? { ...current, checked: revertTo } : current
		);
		try {
			await updateItem(listId, item.id, { checked: revertTo });
			void refreshBadgeCount();
		} catch (err) {
			error = err instanceof ApiError ? err.message : 'Failed to undo update.';
			void refreshFromServer();
		}
	}

	async function undoAddItem(item: ItemDto) {
		noteLocalItemEdit();
		items = items.filter((current) => current.id !== item.id);
		try {
			await deleteItem(listId, item.id);
		} catch (err) {
			error = err instanceof ApiError ? err.message : 'Failed to undo add.';
			void refreshFromServer();
		}
	}

	// Bulk-deletes via the same soft-delete path as a single item, one request
	// per item rather than a new backend endpoint (PLAN_10_PHASE_VALIDATION_USABILITY.md #0.11) — each
	// call targets a different id, so there's no version-conflict risk running
	// them concurrently, and it inherits the offline-queue behavior for free.
	async function clearChecked() {
		confirmAction = null;
		await Promise.all(checkedItems.map((item) => removeItem(item)));
	}

	// Bulk-unchecks every checked item, optimistic in-memory first then one
	// update request per item — same shape as `clearChecked`, but reusing the
	// single-item update path (and its offline queue) instead of deleting.
	async function uncheckAllItems() {
		// Reachable only via the overflow menu's "Uncheck All Items" item, which is disabled for a
		// viewer — kept as defense-in-depth.
		/* v8 ignore next */
		if (isViewer) return;
		confirmAction = null;
		const toUncheck = items.filter((item) => item.checked);
		noteLocalItemEdit();
		items = items.map((item) => (item.checked ? { ...item, checked: false } : item));
		try {
			await Promise.all(toUncheck.map((item) => updateItem(listId, item.id, { checked: false })));
		} catch (err) {
			error = err instanceof ApiError ? err.message : 'Failed to update item.';
			void refreshFromServer();
		}
	}

	// Bulk-deletes every item on the list, checked or not — deliberately NOT
	// scoped to the currently-selected store's visible items (unlike the
	// checked-item actions); "ALL" means all.
	async function clearAllItems() {
		confirmAction = null;
		await Promise.all(items.map((item) => removeItem(item)));
	}

	function handleConfirm() {
		if (confirmAction === 'clearChecked') void clearChecked();
		if (confirmAction === 'uncheckAll') void uncheckAllItems();
		if (confirmAction === 'clearAll') void clearAllItems();
	}

	// The confirm dialog's own box — clicking anywhere outside it (i.e. on the
	// darkened overlay) dismisses the dialog, same as Cancel. The listeners are
	// only attached a tick after the dialog opens — the click that opens it
	// (e.g. a menu item) originates outside `confirmDialogEl` too, since the
	// dialog doesn't exist yet at dispatch time, so attaching synchronously
	// would have that same click immediately close what it just opened.
	let confirmDialogEl: HTMLDivElement | undefined = $state();

	$effect(() => {
		if (!confirmMessage) return;

		function handleClick(event: MouseEvent) {
			if (confirmDialogEl && !event.composedPath().includes(confirmDialogEl)) confirmAction = null;
		}
		function handleKeydown(event: KeyboardEvent) {
			if (event.key === 'Escape') confirmAction = null;
		}

		const timer = setTimeout(() => {
			window.addEventListener('click', handleClick);
			window.addEventListener('keydown', handleKeydown);
		}, 0);

		return () => {
			clearTimeout(timer);
			window.removeEventListener('click', handleClick);
			window.removeEventListener('keydown', handleKeydown);
		};
	});

	function resetShareState() {
		shareView = false;
		exportingEmail = false;
		exportEmail = '';
		exportStatus = 'idle';
		exportErrorMessage = '';
		copied = false;
	}

	// AnyList's own bulk-export text format (category headers in ALL CAPS,
	// bulleted items below), so a copied list round-trips through this app's
	// paste-import (see bulk_import_parser.ts) as cleanly as an AnyList export
	// does. Always unchecked items, regardless of the selected-store filter or
	// the showChecked toggle — sharing means "what's left to get."
	function buildShareText(): string {
		const unchecked = items.filter((item) => !item.checked);
		const byCategory = new SvelteMap<number | null, ItemDto[]>();
		for (const item of unchecked) {
			const key = item.categoryId;
			if (!byCategory.has(key)) byCategory.set(key, []);
			byCategory.get(key)!.push(item);
		}
		// Match the on-screen ordering for any computed sort (see sortItemsWithinBucket).
		for (const bucket of byCategory.values()) {
			sortItemsWithinBucket(bucket, list!.itemSortOrder);
		}

		const lines: string[] = [list!.name, ''];
		const appendSection = (header: string | null, sectionItems: ItemDto[]) => {
			if (sectionItems.length === 0) return;
			if (header) lines.push(header.toUpperCase());
			for (const item of sectionItems) {
				const quantity = item.quantity && list!.useQuantity !== false ? ` (${item.quantity})` : '';
				lines.push(`• ${item.name}${quantity}`);
			}
			lines.push('');
		};

		if (list!.useCategories === false) {
			appendSection(null, unchecked);
		} else {
			const orderedCategories = [...categories].sort((a, b) => a.sortOrder - b.sortOrder);
			for (const category of orderedCategories) {
				appendSection(category.name, byCategory.get(category.id) ?? []);
			}
			appendSection(null, byCategory.get(null) ?? []);
		}

		return lines.join('\n').trimEnd();
	}

	async function copyListToClipboard() {
		try {
			await navigator.clipboard.writeText(buildShareText());
			copied = true;
			if (copyTimeout) clearTimeout(copyTimeout);
			copyTimeout = setTimeout(() => {
				copied = false;
			}, 2000);
		} catch {
			// Clipboard access can be denied by the browser — there's no
			// server round-trip to retry, so this is a nice-to-have, not fatal.
		}
	}

	function printList(close: () => void) {
		close();
		// The popout panel is only in the DOM while `open` (see PopoutMenu),
		// and closing it clears that synchronously — but Svelte's own DOM
		// update from that state change hasn't flushed yet, so print
		// immediately would still capture the menu. Defer one tick.
		setTimeout(() => window.print(), 0);
	}

	async function sendEmailExport(event: SubmitEvent) {
		event.preventDefault();
		const trimmed = exportEmail.trim();
		if (!trimmed) return;
		exportStatus = 'idle';
		try {
			await emailExportList(listId, trimmed);
			exportStatus = 'sent';
			exportEmail = '';
		} catch (err) {
			exportStatus = 'error';
			exportErrorMessage = err instanceof ApiError ? err.message : 'Failed to send export.';
		}
	}
</script>

<svelte:window onclick={handleStoreMenuWindowClick} onkeydown={handleStoreMenuWindowKeydown} />

<main class="mx-auto flex app-max-w flex-col gap-4 px-4 pb-8">
	<PageHeader
		title={list?.name}
		htmlTitle={list ? list.name : 'List'}
		backHref={resolve('/lists')}
		backLabel="My Lists"
		onBack={returnToLists}
		fixed
		bind:height={stickyHeaderHeight}
	>
		{#snippet actions()}
			{#if list?.useShops !== false}
				<div class="relative" bind:this={storeMenuContainer}>
					<a
						href={resolve('/lists/[id]/stores', { id: String(listId) })}
						aria-label="Stores"
						bind:this={storeMenuAnchor}
						oncontextmenu={(event) => event.preventDefault()}
						onclick={rememberScrollForNavigation}
						class="store-trigger text-primary-600 hover:text-primary-700 dark:text-primary-400 dark:hover:text-primary-300"
						use:longPress={{
							disabled: stores.length === 0,
							onLongPress: () => (storeMenuOpen = true)
						}}
					>
						<span style:color={selectedStore?.color}>
							<Icon name="store" class="h-5 w-5" />
						</span>
					</a>

					{#if storeMenuOpen && storeMenuAnchor}
						<div
							use:anchorPanel={storeMenuAnchor}
							class="fixed z-30 min-w-48 rounded-lg border border-gray-200 bg-white p-2 shadow-lg dark:border-gray-700 dark:bg-gray-800"
						>
							<PopoutMenuItem onclick={() => selectStore(null)}>
								<span class="flex items-center gap-2">
									<span class="flex-1">No store selected</span>
									{#if selectedStoreId === null}
										<Icon name="checkCircle" class="h-5 w-5 shrink-0 text-primary-600" />
									{/if}
								</span>
							</PopoutMenuItem>
							{#each stores as store (store.id)}
								<PopoutMenuItem onclick={() => selectStore(store.id)}>
									<span class="flex items-center gap-2">
										<span
											class="h-3.5 w-3.5 shrink-0 rounded-full"
											style:background-color={store.color}
											aria-hidden="true"
										></span>
										<span class="flex-1">{store.name}</span>
										{#if selectedStoreId === store.id}
											<Icon name="checkCircle" class="h-5 w-5 shrink-0 text-primary-600" />
										{/if}
									</span>
								</PopoutMenuItem>
							{/each}
						</div>
					{/if}
				</div>
			{/if}
			<PopoutMenu
				label="List menu"
				iconName="dotsVertical"
				onOpenChange={(isOpen) => {
					if (!isOpen) resetShareState();
				}}
			>
				{#snippet children(close)}
					{#if shareView}
						<div
							class="mb-1 flex items-center gap-1 border-b border-gray-200 pb-1.5 dark:border-gray-700"
						>
							<button
								type="button"
								aria-label="Back to list menu"
								onclick={() => (shareView = false)}
								class="flex h-8 w-8 items-center justify-center rounded text-primary-700 hover:bg-gray-100 dark:text-primary-400 dark:hover:bg-gray-700"
							>
								<Icon name="chevronLeft" class="h-5 w-5" />
							</button>
							<span class="text-sm font-semibold text-gray-600 dark:text-gray-400">Share</span>
						</div>
						<PopoutMenuItem onclick={() => printList(close)}>Print list</PopoutMenuItem>
						<PopoutMenuItem onclick={copyListToClipboard}>
							{copied ? 'Copied!' : 'Copy to Clipboard'}
						</PopoutMenuItem>
						{#if exportingEmail}
							<form class="flex flex-col gap-2 px-3 py-2.5" onsubmit={sendEmailExport}>
								<Input
									type="email"
									placeholder="you@example.com"
									bind:value={exportEmail}
									required
								/>
								<div class="flex items-center gap-2">
									<Button type="submit" size="sm" disabled={!exportEmail.trim()}>Send</Button>
									<Button
										type="button"
										size="sm"
										color="alternative"
										onclick={() => (exportingEmail = false)}
									>
										Cancel
									</Button>
								</div>
								{#if exportStatus === 'sent'}
									<p class="text-xs text-green-600 dark:text-green-400">Export sent.</p>
								{:else if exportStatus === 'error'}
									<p class="text-xs text-red-600 dark:text-red-400">{exportErrorMessage}</p>
								{/if}
							</form>
						{:else}
							<PopoutMenuItem onclick={() => (exportingEmail = true)}>Email export…</PopoutMenuItem>
						{/if}
					{:else}
						<PopoutMenuItem
							disabled={checkedItems.length === 0 || isViewer}
							onclick={() => {
								confirmAction = 'clearChecked';
								close();
							}}
						>
							Clear Checked Off Items
						</PopoutMenuItem>
						<PopoutMenuItem
							disabled={checkedItems.length === 0 || isViewer}
							onclick={() => {
								confirmAction = 'uncheckAll';
								close();
							}}
						>
							Uncheck All Items
						</PopoutMenuItem>
						<PopoutMenuItem
							disabled={items.length === 0 || isViewer}
							onclick={() => {
								confirmAction = 'clearAll';
								close();
							}}
						>
							Clear ALL List Items
						</PopoutMenuItem>
						<PopoutMenuItem divider onclick={() => (shareView = true)}>Share</PopoutMenuItem>
						<PopoutMenuItem
							href={resolve('/lists/[id]/settings', { id: String(listId) })}
							onclick={rememberScrollForNavigation}
							disabled={isViewer}
						>
							List Settings
						</PopoutMenuItem>
					{/if}
				{/snippet}
			</PopoutMenu>
		{/snippet}
		{#snippet extra()}
			{#snippet pasteIcon()}
				<a
					href={resolve('/lists/[id]/import', { id: String(listId) })}
					aria-label="Paste in a list"
					onclick={rememberScrollForNavigation}
					class="pointer-events-auto flex h-6 w-6 items-center justify-center transition-opacity {itemInputFocused
						? 'opacity-100'
						: 'pointer-events-none opacity-0'}"
				>
					<Icon name="clipboardText" class="h-5 w-5" />
				</a>
			{/snippet}

			{#if list && unlocked && !isViewer}
				<form class="flex items-center gap-2 print:hidden" onsubmit={handleAddItem}>
					<div
						class="flex shrink-0 items-center gap-2 overflow-hidden transition-all duration-200 {itemInputFocused
							? 'pointer-events-none max-w-0 opacity-0'
							: 'max-w-28 opacity-100'}"
					>
						{#if list?.useFavorites !== false}
							<a
								href={resolve('/lists/[id]/favorites', { id: String(listId) })}
								aria-label="Favorites"
								onclick={rememberScrollForNavigation}
								class="flex h-11 w-11 shrink-0 items-center justify-center text-gray-600 dark:text-gray-400"
							>
								<Icon name="heart" class="h-5 w-5" />
							</a>
						{/if}
						{#if list?.useRecent !== false}
							<a
								href={resolve('/lists/[id]/recently-deleted', { id: String(listId) })}
								aria-label="Recently deleted"
								onclick={rememberScrollForNavigation}
								class="flex h-11 w-11 shrink-0 items-center justify-center text-gray-600 dark:text-gray-400"
							>
								<Icon name="history" class="h-5 w-5" />
							</a>
						{/if}
					</div>
					<ItemAutocomplete
						{listId}
						bind:value={newItemName}
						existingNames={items.map((item) => item.name)}
						disabled={limitReached}
						onselect={(name) => void addItem(name)}
						onfocuschange={(focused) => (itemInputFocused = focused)}
						right={pasteIcon}
					/>
					<div
						class="flex shrink-0 items-center overflow-hidden transition-all duration-200 {itemInputFocused
							? 'max-w-0 opacity-0'
							: 'max-w-11 opacity-100'}"
					>
						<button
							type="button"
							aria-label={showChecked ? 'Hide checked items' : 'Show checked items'}
							onclick={() => {
								showChecked = !showChecked;
								setShowChecked(listId, showChecked);
							}}
							class="flex h-11 w-11 shrink-0 items-center justify-center text-gray-600 dark:text-gray-400"
						>
							<Icon name={showChecked ? 'eyeOutline' : 'eyeOffOutline'} class="h-5 w-5" />
						</button>
					</div>
				</form>
			{/if}
		{/snippet}
	</PageHeader>

	<div style:padding-top={`${stickyHeaderHeight}px`}>
		{#if loading}
			<Loader />
		{:else if list}
			{#if list.passcodeHash && !unlocked}
				{#key unlockScopeKey}
					{@const unlockScope = unlockScopeKey}
					<PasscodeGate {list} onunlock={() => (unlockedGrantKey = unlockScope)} />
				{/key}
			{:else}
				{#if confirmMessage}
					<!-- Centered over a darkened overlay rather than inline in the list flow —
					     an inline banner at the top was invisible when scrolled to the bottom.
					     Dismissing on outside click/Escape is handled by the dedicated $effect
					     above (deferred one tick past the dialog opening so that same click
					     can't also close it). -->
					<div
						class="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4 print:hidden"
					>
						<div
							bind:this={confirmDialogEl}
							class="flex w-full max-w-sm flex-col gap-4 rounded-lg border border-gray-200 bg-white p-4 text-sm shadow-lg dark:border-gray-700 dark:bg-gray-800"
							role="alertdialog"
							aria-modal="true"
							aria-label={confirmMessage}
						>
							<p class="text-red-600 dark:text-red-400">{confirmMessage}</p>
							<div class="flex justify-end gap-2">
								<button
									type="button"
									class="rounded-lg border border-gray-200 px-3 py-1.5 text-gray-700 hover:bg-gray-100 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800"
									onclick={() => (confirmAction = null)}
								>
									Cancel
								</button>
								<button
									type="button"
									class="rounded-lg bg-red-600 px-3 py-1.5 text-white hover:bg-red-700"
									onclick={handleConfirm}
								>
									Confirm
								</button>
							</div>
						</div>
					</div>
				{/if}

				{#if error}
					<p class="text-sm text-red-600 dark:text-red-400 print:hidden">{error}</p>
				{/if}

				{#if isViewer}
					<p
						class="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-600 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400 print:hidden"
					>
						You have view-only access to this list — checking off, adding, and deleting items is
						turned off.
					</p>
				{/if}

				{#if items.length === 0}
					<div class="flex flex-col items-center gap-2 py-8 text-center">
						<span style:color={list.color}>
							<Icon name={list.icon ?? 'formatListChecks'} class="h-10 w-10" />
						</span>
						<p class="text-gray-600 dark:text-gray-400">
							Nothing here yet. Add your first item above.
						</p>
					</div>
				{:else if visibleItems.length === 0}
					<div
						class="flex flex-col items-center gap-2 py-8 text-center text-gray-400 dark:text-gray-500"
					>
						<Icon name="filterOutline" class="h-8 w-8" />
						<p class="text-sm">
							{`No items are tagged for ${selectedStore!.name}. Change which items are shown from the store icon above to see the rest of this list.`}
						</p>
					</div>
				{:else}
					<div class="flex flex-col gap-2 pb-16">
						{#each groups as group (group.category?.id ?? 'uncategorized')}
							<section>
								{#if list.useCategories !== false}
									<h2
										class="sticky z-10 mb-1 flex items-center gap-2 border-b bg-paper pb-1 text-sm font-semibold {group.category
											? ''
											: 'border-gray-200 text-gray-600 dark:border-gray-700 dark:text-gray-400'}"
										use:stickyTop={stickyHeaderHeight}
										style:touch-action="pan-x pan-y"
										style:color={group.category ? list.color : undefined}
										style:border-bottom-color={group.category ? list.color : undefined}
									>
										{#if group.category}
											<Icon name={group.category.icon} class="h-4 w-4" />
										{/if}
										<span>
											{group.category?.name ?? 'Uncategorized'}
										</span>
									</h2>
								{/if}
								<ul
									class="flex flex-col gap-1"
									data-container-id={group.category?.id ?? 'null'}
									use:sortableReorder={{
										group: 'list-items',
										fallbackAxis: 'y',
										onDrop: handleItemDrop,
										// Computed orders ignore manual rank, so dragging is
										// meaningless there ('alphabetical' today, 'deadline'
										// since PLAN_24) — same disable as a viewer role.
										disabled:
											list?.itemSortOrder === 'alphabetical' ||
											list?.itemSortOrder === 'deadline' ||
											isViewer,
										onDragStateChange: (active) => {
											dragActive = active;
										}
									}}
								>
									{#each group.items as item (item.id)}
										<li
											class="grid grid-cols-1 overflow-hidden rounded-lg"
											class:item-return-slide={undoSlideIds.has(item.id)}
											data-item-id={item.id}
											animate:flip={{ duration: prefersReducedMotion ? 0 : 250 }}
											out:slide={{ duration: prefersReducedMotion ? 0 : 200 }}
										>
											<div
												class="col-start-1 row-start-1 flex h-full w-24 items-center justify-center justify-self-start rounded-l-lg bg-red-600 text-white print:hidden"
												aria-hidden="true"
											>
												<Icon name="trashCanOutline" class="h-5 w-5" />
											</div>
											<div
												class="col-start-1 row-start-1 flex h-full w-24 items-center justify-center justify-self-end rounded-r-lg bg-blue-600 text-white print:hidden"
												aria-hidden="true"
											>
												<Icon name="pencil" class="h-5 w-5" />
											</div>
											<div
												class="item-row relative col-start-1 row-start-1 flex items-center gap-2 bg-paper {highlightedItemId ===
												item.id
													? 'item-row-highlight'
													: ''}"
												style="touch-action: pan-y;"
												use:swipeReveal={{
													disabled: !isCoarsePointer || isViewer || dragActive,
													onCommitRight: () => removeItemWithUndo(item),
													onCommitLeft: () => {
														rememberScrollForNavigation();
														void goto(
															resolve('/lists/[id]/items/[itemId]', {
																id: String(listId),
																itemId: String(item.id)
															})
														);
													},
													// Open sub-tasks open the panel; otherwise only a list
													// with useRowTapCheck explicitly on checks the item off.
													onTap: () => handleItemRowTap(item)
												}}
											>
												{#if list?.useSubtasks === true}
													<button
														type="button"
														aria-label={expandedItemIds.has(item.id)
															? `Collapse sub-tasks for ${item.name}`
															: `Expand sub-tasks for ${item.name}`}
														data-reorder-ignore
														class="flex h-6 w-6 shrink-0 items-center justify-center text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
														onclick={() => toggleSubtasksExpanded(item.id)}
													>
														<Icon
															name="chevronRight"
															class="h-3.5 w-3.5 transition-transform {expandedItemIds.has(item.id)
																? 'rotate-90'
																: ''}"
														/>
													</button>
												{/if}
												<button
													type="button"
													role="checkbox"
													aria-checked={item.checked}
													aria-disabled={isViewer}
													aria-label={item.name}
													title={isViewer ? 'You have view-only access to this list' : undefined}
													data-reorder-ignore
													onclick={() => toggleChecked(item)}
													class="check-glyph flex h-5 w-5 shrink-0 items-center justify-center rounded border-2 {isViewer
														? 'cursor-not-allowed border-gray-400 bg-gray-400 dark:border-gray-500 dark:bg-gray-500'
														: item.checked
															? 'border-signal bg-signal'
															: 'border-gray-300 bg-transparent dark:border-gray-600'}"
												>
													{#if item.checked}
														<svg
															class="h-3.5 w-3.5 text-white"
															viewBox="0 0 16 16"
															fill="none"
															stroke="currentColor"
															stroke-width="2.5"
															stroke-linecap="round"
															stroke-linejoin="round"
															aria-hidden="true"
														>
															<path d="M3 8.5l3.2 3.2L13 4.5" />
														</svg>
													{/if}
												</button>
												{#snippet itemNameContent()}
													<div class="flex min-w-0 items-center gap-2">
														<span
															class="wrap-anywhere"
															class:item-strike-wipe={checkAnimatingIds.has(item.id)}
															class:item-unstrike-wipe={undoUnstrikeIds.has(item.id)}
															class:text-gray-400={item.checked && !checkAnimatingIds.has(item.id)}
															class:line-through={item.checked && !checkAnimatingIds.has(item.id)}
														>
															{item.name}
														</span>
														{#if list?.useSubtasks === true && item.subItems && item.subItems.length > 0}
															{@const progress = subtaskProgress(item)}
															<span
																class="shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[11px] tabular-nums {progress.complete
																	? 'bg-signal/15 text-signal'
																	: 'bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400'}"
															>
																{progress.label}
															</span>
														{/if}
														{#if item.quantity && list?.useQuantity !== false}
															<span class="text-gray-600 dark:text-gray-400"
																>(<span>{item.quantity}</span>)</span
															>
														{/if}
														{#if item.price !== null && showPriceInList}
															<span
																class="ml-auto shrink-0 text-xs font-semibold text-primary-600 tabular-nums dark:text-primary-400"
															>
																{formatPrice(item.price)}
															</span>
														{/if}
													</div>
													{#if list?.useDeadline === true && item.deadline}
														{@const chip = deadlineChip(item.deadline)}
														<div class="flex items-center gap-1">
															<span
																class="text-xs font-medium"
																class:text-red-600={chip.overdue}
																class:dark:text-red-400={chip.overdue}
																class:text-amber-600={chip.dueToday}
																class:dark:text-amber-400={chip.dueToday}
																class:text-gray-500={!chip.overdue && !chip.dueToday}
																class:dark:text-gray-400={!chip.overdue && !chip.dueToday}
															>
																{chip.label}
															</span>
															{#if item.recurrence}
																{@const summary = formatRecurrence(ruleFromDto(item.recurrence))}
																<span
																	title={summary}
																	aria-label={summary}
																	role="img"
																	class="text-gray-500 dark:text-gray-400"
																>
																	<Icon name="repeat" class="h-3 w-3" />
																</span>
															{/if}
														</div>
													{/if}
													{#if item.storeId && showStoreInList}
														{@const itemStore = stores.find((store) => store.id === item.storeId)}
														{#if itemStore}
															<span class="text-xs" style:color={itemStore.color}>
																{itemStore.name}
															</span>
														{/if}
													{/if}
													{#if item.notes}
														<p
															class="text-xs whitespace-pre-line text-gray-500 italic dark:text-gray-400"
														>
															{#each splitTextWithLinks(item.notes) as segment, i (i)}
																{#if segment.type === 'link'}<NoteLink
																		url={segment.value}
																	/>{:else}{segment.value}{/if}
															{/each}
														</p>
													{/if}
												{/snippet}
												{#if !isCoarsePointer}
													<!-- Mouse-only convenience: keyboard/screen-reader users get the same actions from the
														chevron and checkbox buttons, so this deliberately isn't a role=button (it can contain
														note links, and nested interactive content inside a button is an a11y violation). -->
													<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
													<div
														class="item-name flex min-w-0 flex-1 flex-col"
														class:cursor-pointer={canTapItemRow(item)}
														style="touch-action: manipulation; -webkit-touch-callout: none;"
														onclick={(event) => handleItemNameClick(event, item)}
													>
														{@render itemNameContent()}
													</div>
												{:else}
													<div
														class="item-name flex min-w-0 flex-1 flex-col"
														style="touch-action: manipulation; -webkit-touch-callout: none;"
													>
														{@render itemNameContent()}
													</div>
												{/if}
												{#if !isCoarsePointer && !isViewer}
													<a
														href={resolve('/lists/[id]/items/[itemId]', {
															id: String(listId),
															itemId: String(item.id)
														})}
														onclick={rememberScrollForNavigation}
														aria-label={`Edit ${item.name}`}
														data-reorder-ignore
														class="flex h-11 w-11 shrink-0 items-center justify-center text-gray-400 hover:text-primary-600 dark:hover:text-primary-400 print:hidden"
													>
														<Icon name="pencil" class="h-5 w-5" />
													</a>
													<button
														type="button"
														aria-label={`Delete ${item.name}`}
														data-reorder-ignore
														class="flex h-11 w-11 shrink-0 items-center justify-center text-gray-400 hover:text-red-600 dark:hover:text-red-400 print:hidden"
														onclick={() => removeItemWithUndo(item)}
													>
														<Icon name="close" class="h-5 w-5" />
													</button>
												{/if}
											</div>
											{#if list?.useSubtasks === true && expandedItemIds.has(item.id)}
												<div class="col-start-1 row-start-2">
													<ul
														class="flex flex-col gap-1 py-1 pr-2 pl-11"
														transition:slide={{ duration: prefersReducedMotion ? 0 : 150 }}
													>
														{#each item.subItems ?? [] as subtask (subtask.id)}
															<li class="flex items-center gap-2">
																<button
																	type="button"
																	role="checkbox"
																	aria-checked={subtask.checked}
																	aria-disabled={isViewer}
																	aria-label={subtask.name}
																	onclick={() => toggleSubtaskChecked(item, subtask)}
																	class="check-glyph flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded border-2 {isViewer
																		? 'cursor-not-allowed border-gray-400 bg-gray-400 dark:border-gray-500 dark:bg-gray-500'
																		: subtask.checked
																			? 'border-signal bg-signal'
																			: 'border-gray-300 bg-transparent dark:border-gray-600'}"
																>
																	{#if subtask.checked}
																		<svg
																			class="h-2.5 w-2.5 text-white"
																			viewBox="0 0 16 16"
																			fill="none"
																			stroke="currentColor"
																			stroke-width="2.5"
																			stroke-linecap="round"
																			stroke-linejoin="round"
																			aria-hidden="true"
																		>
																			<path d="M3 8.5l3.2 3.2L13 4.5" />
																		</svg>
																	{/if}
																</button>
																<span
																	class="min-w-0 flex-1 text-sm wrap-anywhere"
																	class:text-gray-400={subtask.checked}
																	class:line-through={subtask.checked}
																>
																	{subtask.name}
																</span>
																{#if !isViewer}
																	<button
																		type="button"
																		aria-label={`Delete ${subtask.name}`}
																		class="flex h-8 w-8 shrink-0 items-center justify-center text-gray-400 hover:text-red-600 dark:hover:text-red-400"
																		onclick={() => removeSubtask(item, subtask)}
																	>
																		<Icon name="close" class="h-4 w-4" />
																	</button>
																{/if}
															</li>
														{/each}
														{#if !isViewer}
															<li>
																<form
																	class="flex items-center gap-2 pt-1"
																	onsubmit={(event) => {
																		event.preventDefault();
																		void addSubtask(item);
																	}}
																>
																	<Icon name="plus" class="h-4 w-4 shrink-0 text-gray-400" />
																	<input
																		type="text"
																		placeholder="Add sub-task"
																		class="min-w-0 flex-1 border-0 border-b border-gray-200 bg-transparent p-0 text-sm focus:border-primary-500 focus:ring-0 dark:border-gray-700"
																		value={newSubtaskDrafts[item.id] ?? ''}
																		oninput={(event) => {
																			newSubtaskDrafts = {
																				...newSubtaskDrafts,
																				[item.id]: (event.currentTarget as HTMLInputElement).value
																			};
																		}}
																	/>
																</form>
															</li>
														{/if}
													</ul>
												</div>
											{/if}
										</li>
									{/each}
								</ul>
							</section>
						{/each}
					</div>

					<div
						class="fixed inset-x-4 z-10 mx-auto flex app-max-w items-center justify-between rounded-t-xl border border-b-0 border-gray-200 bg-paper px-4 py-2 text-sm shadow-sm dark:border-gray-700 print:hidden"
						style="bottom: calc(var(--bottom-nav-h) + env(safe-area-inset-bottom));"
					>
						<span class="text-gray-600 dark:text-gray-400">
							{progressText}
						</span>
						<span class="flex items-center gap-3">
							{#if totalCents > 0 && showPriceInList}
								<span class="font-mono font-semibold tabular-nums">{totalText}</span>
							{/if}
							{#if openLimit !== null}
								<span
									class="font-mono font-semibold tabular-nums {limitReached
										? 'text-amber-600 dark:text-amber-400'
										: 'text-gray-600 dark:text-gray-400'}"
									aria-label={counterLabel}
								>
									{counterText}
								</span>
							{/if}
						</span>
					</div>
				{/if}
			{/if}
		{:else}
			<!-- Reachable only once loadAll's finally has run: loading is false, and
		     its catch always sets `error` when it leaves `list` unset. -->
			<p class="text-sm text-red-600 dark:text-red-400">{error}</p>
		{/if}
	</div>

	<!-- A blocked-action explanation outranks a lingering undo window: the undo stays registered
	     (and shake-to-undo keeps working) and reappears once the explanation is dismissed. -->
	{#if uncheckBlockedToast}
		{#key uncheckBlockedToast.id}
			<UndoToast
				message={uncheckBlockedToast.message}
				actionLabel="Dismiss"
				variant="error"
				onAction={() => (uncheckBlockedToast = null)}
				onDismiss={() => (uncheckBlockedToast = null)}
			/>
		{/key}
	{:else if pendingUndo}
		{#key pendingUndo.id}
			<UndoToast message={pendingUndo.message} onAction={() => runUndo()} onDismiss={dismissUndo} />
		{/key}
	{:else if rejectionToast}
		{#key rejectionToast.id}
			<UndoToast
				message={rejectionToast.message}
				actionLabel="Dismiss"
				onAction={() => (rejectionToast = null)}
				onDismiss={() => (rejectionToast = null)}
			/>
		{/key}
	{/if}
</main>

<style>
	/* SortableJS applies these classes to the dragged row (chosenClass while
	   held, dragClass while its fallback element is moving) — the
	   box-shadow/elevation would otherwise be clipped by this li's own
	   overflow-hidden, which exists only to mask the swipe-reveal panels. */
	:global(li.sortable-chosen),
	:global(li.sortable-drag) {
		overflow: visible;
		box-shadow: 0 8px 20px rgba(0, 0, 0, 0.25);
		z-index: 5;
	}

	/* The placeholder left in the source slot while dragging. */
	:global(li.sortable-ghost) {
		opacity: 0.4;
	}

	.item-row {
		min-height: 3rem;
		padding-block: 0.25rem;
		transition: background-color 600ms ease-out;
	}

	/* Same push-and-hold suppression as .list-card on the lists page: the
	   store icon is a link, so a long-press on it would otherwise show iOS's
	   touch-callout (Open/Copy/Share) or Android Chrome's context menu before
	   the long-press gesture is detected. -webkit-touch-callout covers iOS;
	   the oncontextmenu handler on the element covers Android. */
	.store-trigger {
		-webkit-touch-callout: none;
		-webkit-user-select: none;
		user-select: none;
	}

	/* A tap on the item name can trigger the browser's native
	   text-selection/copy menu on mobile instead of registering as a tap —
	   same fix as .header-title in PageHeader.svelte. */
	.item-name {
		user-select: none;
		-webkit-user-select: none;
	}

	.item-row-highlight {
		/* Mixed against the opaque paper background, not "transparent" — this row
		   sits in front of the swipe-reveal delete/edit panels (absolutely
		   positioned behind it), which a translucent highlight would let show
		   through underneath. */
		background-color: color-mix(in srgb, var(--color-primary-500) 25%, var(--color-paper) 75%);
		transition: none;
	}

	@media (prefers-reduced-motion: no-preference) {
		.check-glyph[aria-checked='true'] svg {
			animation: check-settle 180ms ease-out;
		}
	}

	/* Crosses the item name off left-to-right when it's checked, instead of
	   the line-through classes applying instantly — a plain background
	   (not a ::after overlay) so it paints correctly across wrapped lines
	   too, the same way a background-color highlight would. Swapped back to
	   the static text-gray-400/line-through classes once CHECK_ANIMATION_MS
	   elapses (see `toggleChecked`), which is what actually keeps the strike
	   once the list re-groups/hides the item. `.item-unstrike-wipe` reuses the
	   same gradient for undoing an uncheck-off while the item stayed visible in
	   place (`showChecked` on) — there's nothing to slide in from since nothing
	   left, so the strike erases from the opposite end it was drawn from instead. */
	.item-strike-wipe,
	.item-unstrike-wipe {
		background-image: linear-gradient(currentColor, currentColor);
		background-repeat: no-repeat;
		background-position: left center;
		background-size: 0% 2px;
	}

	@media (prefers-reduced-motion: no-preference) {
		.item-strike-wipe {
			animation: strike-wipe 320ms ease-out forwards;
		}

		.item-unstrike-wipe {
			animation: unstrike-wipe 200ms ease-out forwards;
		}
	}

	@keyframes strike-wipe {
		to {
			background-size: 100% 2px;
		}
	}

	@keyframes unstrike-wipe {
		from {
			background-size: 100% 2px;
		}
	}

	@keyframes check-settle {
		0% {
			transform: scale(0.5);
			opacity: 0;
		}
		60% {
			transform: scale(1.15);
			opacity: 1;
		}
		100% {
			transform: scale(1);
		}
	}

	/* A CSS keyframe animation, not a Svelte in: transition, so it plays reliably on a
	   freshly-inserted <li> (undoing a delete, or unchecking while "Hide checked items" hid it)
	   — a Svelte in: transition can silently no-op when the item is the last one in its category
	   section, since re-populating an emptied-out #each block doesn't reliably re-run its
	   children's in: transitions. Only used when the item actually left and re-enters the DOM;
	   see `.item-unstrike-wipe` above for the case where it stayed visible in place the whole
	   time. See markUndoAnimating. */
	@media (prefers-reduced-motion: no-preference) {
		.item-return-slide {
			animation: item-return-slide 200ms ease-out;
		}
	}

	@keyframes item-return-slide {
		from {
			opacity: 0;
			transform: translateY(-8px);
		}
	}
</style>
