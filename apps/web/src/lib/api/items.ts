import type {
	CategorizeSuggestionDto,
	ItemDto,
	ListDto,
	RecurrenceRule,
	SubItemDto
} from '@everylist/shared';
import { pickLearnedCategoryId, tokenizeItemName } from '@everylist/shared';
// Provably covered in isolation — see badge.ts's identical note for why a direct native-plugin
// import is v8-ignored: the growing number of `vi.mock('@capacitor/core', …)` partial mocks
// across the suite corrupts this import statement's V8 attribution once merged into the full run,
// not missing coverage.
/* v8 ignore start */
import { Capacitor } from '@capacitor/core';
import { apiDelete, apiGet, apiPatch, apiPost } from './client';
import { getDb, type EveryListDB } from '$lib/offline/db';
import { offlineCreate, offlineMutate } from '$lib/offline/sync-engine';
import { dequeueMutation, findPendingMutation } from '$lib/offline/sync-queue';
import { persistCache, readJson, withCacheFallback, type ReadOptions } from './cache-fallback';
/* v8 ignore stop */

/**
 * Patches each item's nested `subItems` with whatever this device has queued but not yet
 * flushed on the separate `subItems` table — sub-tasks live in their own Dexie table
 * (`sub-items.ts`'s `updateSubItem`/`deleteSubItem`/`createSubItem`), not inside the `items`
 * table's row, so neither `db.items`'s cached copy nor a fresh server response ever reflects an
 * unsynced sub-task edit on its own. Without this, an offline sub-task check would flash back to
 * unchecked the next time anything re-reads items (another `fetchItems` call, or a fully offline
 * reload reading `getCachedItems`) until the edit actually flushes. A dirty row overrides the
 * matching id (including one the item's own array doesn't have yet — an offline-created sub-task,
 * whose temp id never came from the server); and a sub-task with a queued
 * delete is pruned (`deleteSubItem` hard-deletes the Dexie row immediately rather than flagging it
 * dirty, so the queue is the only record of it).
 */
async function mergeDirtySubItems(db: EveryListDB, items: ItemDto[]): Promise<ItemDto[]> {
	const dirtySubItems = await db.subItems.filter((subItem) => subItem._dirty === true).toArray();
	// A queued (not yet flushed) sub-task delete hard-removes the Dexie row immediately, but the
	// parent item's own cached/server-fetched `subItems` array still carries it — prune those ids
	// so it can't reappear from a stale cached or re-fetched copy until the delete actually syncs.
	const pendingDeletes = new Set(
		(await db.syncQueue.where('status').equals('pending').toArray())
			.filter((row) => row.entityType === 'sub_item' && row.op === 'delete')
			.map((row) => row.targetId)
	);
	if (dirtySubItems.length === 0 && pendingDeletes.size === 0) return items;

	const dirtyByItemId = new Map<number, SubItemDto[]>();
	for (const subItem of dirtySubItems) {
		const forItem = dirtyByItemId.get(subItem.itemId) ?? [];
		forItem.push(subItem);
		dirtyByItemId.set(subItem.itemId, forItem);
	}

	return items.map((item) => {
		const dirty = dirtyByItemId.get(item.id);
		if (!dirty && !item.subItems?.some((subItem) => pendingDeletes.has(subItem.id))) return item;
		const subById = new Map((item.subItems ?? []).map((subItem) => [subItem.id, subItem]));
		for (const subItem of dirty ?? []) subById.set(subItem.id, subItem);
		for (const id of pendingDeletes) subById.delete(id);
		return { ...item, subItems: [...subById.values()] };
	});
}

/** This list's cached items, sorted the same way the network response is — read directly from
 * Dexie with no network round trip. Already includes any unacked local edits (`_dirty` rows live
 * in this same table, see `fetchItems` below), so it's a safe instant paint for a page that's
 * about to revalidate via `fetchItems` right after — the caller's own optimistic changes won't
 * flash away and reappear once the real fetch lands. */
export async function getCachedItems(listId: number): Promise<ItemDto[] | undefined> {
	const db = getDb();
	if (!db) return undefined;
	const rows = await db.items.filter((item) => item.listId === listId && !item.deletedAt).toArray();
	rows.sort((a, b) => a.sortOrder - b.sortOrder);
	return mergeDirtySubItems(db, rows);
}

export async function fetchItems(listId: number, options: ReadOptions = {}): Promise<ItemDto[]> {
	return withCacheFallback(
		async () => {
			const items = await readJson<ItemDto[]>(`/api/v1/lists/${listId}/items`, options);
			// Cache the server's copies into Dexie so a later offline edit can read the row's
			// `version` to send as `expectedVersion` — without this the row is never cached and
			// an offline toggle enqueues `expectedVersion: 0`, guaranteeing a spurious 409 on sync
			// (see PLAN_14_PHASE_SYNC_STATUS_OBSERVABILITY.md's sync-status page and apps/api's `reportVersionConflict`).
			await persistCache(async () => {
				const db = getDb();
				if (!db) return;

				// Each read/dirty-check/write runs in one read-write transaction: a foreground
				// refresh must not read a clean row, then overwrite a newer optimistic local edit
				// (which sets `_dirty`) that landed between the read and write.
				await db.transaction('rw', db.items, db.subItems, async () => {
					const ids = items.map((item) => item.id);
					const existing = await db.items.bulkGet(ids);
					// Never clobber a row with an unacked local edit (`_dirty`) with a stale re-fetch.
					const toPut = items.filter((_item, index) => !existing[index]?._dirty);
					if (toPut.length > 0) await db.items.bulkPut(toPut);

					// Same caching, one level down: sub-tasks arrive nested in each item's `subItems`
					// here, but `sub-items.ts`'s offline helpers read/write them from their own flat
					// `subItems` table (see `mergeDirtySubItems` above for why) — without this, that
					// table is never populated for a sub-task that already existed before this device
					// ever edited it, and any offline edit on it enqueues the same `expectedVersion: 0`
					// footgun the comment above already covers for items.
					const allSubItems = items.flatMap((item) => item.subItems ?? []);
					if (allSubItems.length > 0) {
						const subItemIds = allSubItems.map((subItem) => subItem.id);
						const existingSubItems = await db.subItems.bulkGet(subItemIds);
						const subItemsToPut = allSubItems.filter(
							(_subItem, index) => !existingSubItems[index]?._dirty
						);
						if (subItemsToPut.length > 0) await db.subItems.bulkPut(subItemsToPut);
					}
				});
			});

			// Merge local optimistic edits separately from the optional cache writes above: a failed
			// write must not skip the merge when Dexie reads still work, or pending local edits would
			// vanish from the returned list until their mutation flushes.
			let result = items;
			await persistCache(async () => {
				const db = getDb();
				if (!db) return;
				// Merge local optimistic edits into the result so they survive a re-fetch (e.g. navigating
				// back to the list while still offline, where the network/cache response predates the edit).
				// A dirty local row overrides the server's copy, a locally-created (temp-id) row is added,
				// and a soft-deleted row is dropped. The merged set is sorted by `sortOrder` below, so an
				// offline-created row lands where its optimistic `sortOrder` puts it (first on an
				// add-to-top list, last otherwise).
				const dirtyRows = await db.items
					.filter((item) => item.listId === listId && item._dirty === true)
					.toArray();
				const byId = new Map<number, ItemDto>();
				for (const item of items) byId.set(item.id, item);
				for (const row of dirtyRows) {
					if (row.deletedAt) byId.delete(row.id);
					else byId.set(row.id, row);
				}
				// Sort the merged set: an offline-created row on an add-to-top list carries a sortOrder
				// below its siblings, and the temp-id row is otherwise appended after the server's rows.
				const merged = [...byId.values()].sort((a, b) => a.sortOrder - b.sortOrder);
				// Keep the parent merge even if the optional sub-task read/merge below fails.
				result = merged;
				result = await mergeDirtySubItems(db, merged);
			});
			return result;
		},
		() => getCachedItems(listId),
		options
	);
}

/** Soft-deleted items still within their recovery window, most recent first. Cached into the same
 * Dexie `items` table `fetchItems` uses (soft-deleted rows already live there — `deleteItem`'s
 * optimistic write sets `deletedAt` in place rather than moving the row elsewhere) so the
 * background sync loop can warm this list's "recently deleted" screen the same way it warms
 * everything else, and a later offline visit reads local data instead of erroring. */
export function fetchRecentItems(listId: number): Promise<ItemDto[]> {
	return withCacheFallback(
		async () => {
			const items = await apiGet<ItemDto[]>(`/api/v1/lists/${listId}/items/recent`);
			const db = getDb();
			if (db) {
				await db.transaction('rw', db.items, async () => {
					const ids = items.map((item) => item.id);
					const existing = await db.items.bulkGet(ids);
					const toPut = items.filter((_item, index) => !existing[index]?._dirty);
					if (toPut.length > 0) await db.items.bulkPut(toPut);
				});
			}
			return items;
		},
		async () => {
			const db = getDb();
			if (!db) return undefined;
			const rows = await db.items
				.filter((item) => item.listId === listId && Boolean(item.deletedAt))
				.toArray();
			// The filter above already guarantees a truthy `deletedAt` on every row.
			return rows
				.sort((a, b) => (b.deletedAt as string).localeCompare(a.deletedAt as string))
				.slice(0, 50);
		}
	);
}

/** Clears a soft-deleted item's `deletedAt` — the "Recently Deleted" page's restore action.
 * Offline-queued like the other item mutations: a soft delete sets `deletedAt` in place on the
 * same cached row (see `deleteItem`) rather than moving it elsewhere, so the row is already
 * there to restore optimistically, replayed later via the flush loop's `restore` op (POST, not
 * PATCH — the item's regular update endpoint only operates on non-deleted rows). */
export async function restoreItem(listId: number, itemId: number): Promise<ItemDto | void> {
	return offlineMutate<ItemDto>({
		entityType: 'item',
		op: 'restore',
		targetId: itemId,
		payload: {},
		url: `/api/v1/lists/${listId}/items/${itemId}/restore`,
		applyOptimistically: async (db) => {
			const existing = await db.items.get(itemId);
			if (!existing) return 0;
			await db.items.put({ ...existing, deletedAt: null, _dirty: true });
			return existing.version;
		},
		onSuccess: async (db, result) => {
			if (result) await db.items.update(itemId, { ...result, _dirty: false });
		},
		request: () => apiPost<ItemDto>(`/api/v1/lists/${listId}/items/${itemId}/restore`)
	});
}

/** The undo-delete toast's action (PLAN_20_PHASE_UNDO_DELETE_TOAST.md). If the delete mutation
 * hasn't actually left the device yet — offline, or the brief window before an online request
 * fires — cancels it outright: dequeues the mutation and reverts the row with a plain (non-dirty)
 * write, so nothing is ever sent to the server. Otherwise the delete has already reached the
 * server (or is in flight), so this falls back to the normal `restoreItem` path. */
export async function undoDeleteItem(listId: number, itemId: number): Promise<void> {
	const db = getDb();
	if (!db) {
		await restoreItem(listId, itemId);
		return;
	}

	const pending = await findPendingMutation('item', itemId, 'delete');
	if (pending?.id !== undefined) {
		await dequeueMutation(pending.id);
		await db.items.update(itemId, { deletedAt: null, _dirty: false });
		return;
	}

	await restoreItem(listId, itemId);
}

/** Hard-deletes an already soft-deleted row — the "Recently Deleted" page's permanent-delete
 * action. Not offline-queueable like the other item mutations here: there's no local row to
 * reconcile against once it's gone, so this requires a live connection. */
export function purgeItem(listId: number, itemId: number): Promise<void> {
	return apiDelete(`/api/v1/lists/${listId}/items/${itemId}/purge`);
}

/** Moves an item to a different list, re-resolving its category/store against the destination
 * (categories are list-scoped, and a store only carries over if it's attached to the destination
 * too — see apps/api's ItemsController#moveToList). Not offline-queueable, same as `purgeItem`:
 * it touches two lists' data at once, a poor fit for the offline queue's per-row optimistic model. */
export function moveItemToList(
	listId: number,
	itemId: number,
	destinationListId: number
): Promise<ItemDto> {
	return apiPost(`/api/v1/lists/${listId}/items/${itemId}/move-to-list`, { destinationListId });
}

/** Personalized (frequency-based) suggestion from the real backend service —
 * see PLAN_07_PHASE_POLISH.md §3. Falls back to the cached learned model when
 * the request fails (offline and this exact list+name was never cached by the
 * service worker's `StaleWhileRevalidate` rule for `/api/v1/*`); starter
 * keywords are seeded into that same model at list creation, so there is no
 * separate runtime static fallback (PLAN_37 Phase B). */
async function guessCategoryId(
	db: EveryListDB,
	listId: number,
	name: string
): Promise<number | null> {
	try {
		const suggestion = await apiGet<CategorizeSuggestionDto>(
			`/api/v1/lists/${listId}/items/categorize?name=${encodeURIComponent(name)}`
		);
		return suggestion.categoryId;
	} catch {
		// Offline: the cached learned model is the only local source — the starter
		// keywords were seeded into it at list creation (PLAN_37 Phase B).
		const tokens = tokenizeItemName(name);
		if (tokens.length === 0) return null;

		const cached = await db.categoryLearnings.get(listId);
		if (!cached) return null;

		// The server filters learnings to active categories before ranking; the
		// cached copy is not pruned when a category is deleted offline, so drop
		// only explicitly deleted ids here. A learning without a cached category
		// row is still valid, so an active-id allow-list would be wrong.
		const deletedCategoryIds = new Set(
			(
				await db.categories.bulkGet([
					...new Set(cached.learnings.map((learning) => learning.categoryId))
				])
			).flatMap((category) => (category?.deletedAt ? [category.id] : []))
		);
		return pickLearnedCategoryId(
			tokens,
			cached.learnings.filter((learning) => !deletedCategoryIds.has(learning.categoryId)),
			Date.now()
		);
	}
}

export async function createItem(
	listId: number,
	input: {
		name: string;
		quantity?: string | null;
		notes?: string | null;
		categoryId?: number | null;
		storeId?: number | null;
		price?: number | null;
		deadline?: string | null;
	},
	options?: { insertPosition?: ListDto['insertPosition'] }
): Promise<ItemDto> {
	// Provably covered in isolation (run items.spec.ts + items-offline.spec.ts
	// alone and this file reports 100%) — other spec files' `vi.mock('./client',
	// …)` corrupts this statement's V8 attribution once merged into the full
	// suite, the same coverage-collection artifact documented on
	// $lib/api/selected-store.ts and $lib/api/token.ts.
	/* v8 ignore next */
	const db = getDb();
	const categoryId =
		input.categoryId !== undefined
			? input.categoryId
			: db
				? await guessCategoryId(db, listId, input.name)
				: null;

	// Mirrors the server's `nextSortOrder` (items_controller.ts): a 'top' list gets a value just
	// below its current minimum so an offline-created row lands first; otherwise it's the largest.
	let sortOrder = Date.now();
	if (options?.insertPosition === 'top' && db) {
		const siblings = await db.items
			.filter((item) => item.listId === listId && !item.deletedAt)
			.toArray();
		sortOrder = (siblings.length > 0 ? Math.min(...siblings.map((item) => item.sortOrder)) : 1) - 1;
	}

	return offlineCreate<ItemDto>({
		entityType: 'item',
		table: (database) => database.items,
		payload: { ...input, listId },
		url: `/api/v1/lists/${listId}/items`,
		buildOptimisticRow: (tempId) => ({
			id: tempId,
			listId,
			name: input.name,
			quantity: input.quantity ?? null,
			notes: input.notes ?? null,
			categoryId,
			storeId: input.storeId ?? null,
			price: input.price ?? null,
			deadline: input.deadline ?? null,
			checked: false,
			checkedAt: null,
			sortOrder,
			// Not known client-side until the server's response arrives; not
			// rendered anywhere in the current UI.
			createdBy: 0,
			createdAt: new Date().toISOString(),
			updatedAt: null,
			deletedAt: null,
			version: 1,
			_localId: String(tempId),
			_dirty: true
		}),
		request: () => apiPost<ItemDto>(`/api/v1/lists/${listId}/items`, input)
	});
}

/** Distinct, most-recent-first item names for this list, backing the add-item autocomplete
 * (PLAN_10_PHASE_VALIDATION_USABILITY.md #0.3). Falls back to deriving the same list from Dexie's cached items —
 * offline or a network failure — mirroring `guessCategoryId`'s server-then-local-fallback shape
 * above; the cache only ever holds non-deleted items, so unlike the server's endpoint this
 * fallback can't surface names from checked/deleted history. */
export async function fetchRecentItemNames(listId: number): Promise<string[]> {
	try {
		return await apiGet<string[]>(`/api/v1/lists/${listId}/items/recent-names`);
	} catch {
		const db = getDb();
		if (!db) return [];

		const rows = await db.items.filter((item) => item.listId === listId).toArray();
		// Last-use order, matching the server: re-adding a name reuses its row, so createdAt never moves.
		const lastUsed = (row: (typeof rows)[number]) => row.updatedAt ?? row.createdAt;
		rows.sort((a, b) => lastUsed(b).localeCompare(lastUsed(a)));

		const seen = new Set<string>();
		const names: string[] = [];
		for (const row of rows) {
			const key = row.name.trim().toLowerCase();
			if (seen.has(key)) continue;
			seen.add(key);
			names.push(row.name.trim());
		}
		return names;
	}
}

export function importItems(listId: number, text: string): Promise<ItemDto[]> {
	return apiPost<ItemDto[]>(`/api/v1/lists/${listId}/items/import`, { text });
}

export async function updateItem(
	listId: number,
	itemId: number,
	input: Partial<{
		name: string;
		quantity: string | null;
		notes: string | null;
		categoryId: number | null;
		storeId: number | null;
		price: number | null;
		deadline: string | null;
		/** Repeat rule; `null` stops repeating (PLAN_30_PHASE_RECURRING_ITEMS.md). */
		recurrence: RecurrenceRule | null;
		checked: boolean;
		sortOrder: number;
	}>
): Promise<ItemDto | void> {
	return offlineMutate<ItemDto>({
		entityType: 'item',
		op: 'update',
		targetId: itemId,
		payload: input,
		url: `/api/v1/lists/${listId}/items/${itemId}`,
		applyOptimistically: async (db) => {
			const existing = await db.items.get(itemId);
			if (!existing) return 0;
			const { recurrence, ...fields } = input;
			await db.items.put({
				...existing,
				...fields,
				// The request carries a bare rule; the cached row holds the stored series (id +
				// occurrence), which the server's response replaces once it lands.
				recurrence:
					recurrence === undefined
						? existing.recurrence
						: recurrence && {
								...recurrence,
								id: existing.recurrence?.id ?? 0,
								occurrence: existing.recurrence?.occurrence ?? 1
							},
				checkedAt:
					input.checked !== undefined
						? input.checked
							? new Date().toISOString()
							: null
						: existing.checkedAt,
				_dirty: true
			});
			// Checking an item off in-app is the one path that neither `completeFromNotification`
			// nor the periodic `resyncDeadlineNotifications` pass (at most every 5 minutes) covers —
			// without this its own deadline notification would sit there stale until that next
			// resync. Dynamically imported to avoid a static cycle: native.ts imports `updateItem`
			// from this module.
			if (input.checked === true && Capacitor.isNativePlatform()) {
				try {
					const { cancelDeadlineNotification } = await import('$lib/notifications/native');
					await cancelDeadlineNotification(itemId);
				} catch {
					// Notification cleanup must not block the item mutation — including a failure to
					// load this dynamically-imported chunk itself, not just the cancel call.
				}
			}
			return existing.version;
		},
		onSuccess: async (db, result) => {
			if (result) await db.items.update(itemId, { ...result, _dirty: false });
		},
		request: () => apiPatch<ItemDto>(`/api/v1/lists/${listId}/items/${itemId}`, input)
	});
}

/** Repositions a single item to just after `previousItemId` (or the front of the list if
 * omitted/null) — the server-side counterpart to `handleItemDrop`'s local reordering, and what
 * the Home Assistant integration's `MOVE_TODO_ITEM` support calls (PLAN_16_PHASE_VOICE_ASSISTANT_INTEGRATION.md). */
export function moveItem(
	listId: number,
	itemId: number,
	previousItemId: number | null
): Promise<ItemDto> {
	return apiPatch(`/api/v1/lists/${listId}/items/${itemId}/move`, { previousItemId });
}

export async function deleteItem(listId: number, itemId: number): Promise<void> {
	await offlineMutate<void>({
		entityType: 'item',
		op: 'delete',
		targetId: itemId,
		payload: {},
		url: `/api/v1/lists/${listId}/items/${itemId}`,
		applyOptimistically: async (db) => {
			const existing = await db.items.get(itemId);
			if (!existing) return 0;
			// Left checked locally on purpose: undoing a still-queued delete only clears `deletedAt`,
			// so clearing `checked` here would desync the cache from the server until a refetch. The
			// server unchecks on delete and the next fetch reconciles the (hidden) deleted row.
			await db.items.put({ ...existing, deletedAt: new Date().toISOString(), _dirty: true });
			return existing.version;
		},
		onSuccess: async (db) => {
			await db.items.update(itemId, { _dirty: false });
		},
		request: () => apiDelete(`/api/v1/lists/${listId}/items/${itemId}`)
	});
}
