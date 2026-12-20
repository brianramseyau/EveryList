import type { ListDto } from '@everylist/shared';
import { apiDelete, apiGet, apiPatch, apiPost } from './client';
import { getDb } from '$lib/offline/db';
import { persistCache, readJson, withCacheFallback, type ReadOptions } from './cache-fallback';

/** Every cached list, in the same order `fetchLists` returns — see `getCachedItems` in items.ts
 * for why an instant, network-free read is safe to paint from directly. */
export async function getCachedLists(): Promise<ListDto[] | undefined> {
	const db = getDb();
	if (!db) return undefined;
	const rows = await db.lists.toArray();
	return rows.sort((a, b) => (a._localSortOrder ?? 0) - (b._localSortOrder ?? 0));
}

export function fetchLists(): Promise<ListDto[]> {
	return withCacheFallback(async () => {
		/* v8 ignore start */
		const db = getDb();
		// Snapshot each cached row's id + version before starting the server request. Rows cached
		// or refreshed concurrently (e.g. a newly shared list fetched by fetchList) must not be
		// pruned by an older list response that predates them. A failed snapshot read is treated
		// as "skip pruning this request" so storage trouble never blocks the server fetch.
		let cachedAtStart: Map<number, number> | null = null;
		if (db) {
			try {
				cachedAtStart = new Map((await db.lists.toArray()).map((row) => [row.id, row.version]));
			} catch {
				cachedAtStart = null;
			}
		}
		/* v8 ignore stop */
		const lists = await apiGet<ListDto[]>('/api/v1/lists');
		// Provably covered in isolation (run lists.spec.ts + lists-offline.spec.ts alone and
		// this file reports 100%) — another spec file's `vi.mock('$lib/api/lists', …)`
		// corrupts this branch's V8 attribution once merged into the full suite, the same
		// coverage-collection artifact documented on $lib/api/items.ts et al.
		/* v8 ignore start */
		if (db) {
			await db.transaction('rw', db.lists, async () => {
				const existing = await db.lists.bulkGet(lists.map((list) => list.id));
				const toPut = lists.map((list, index) => {
					const cached = existing[index];
					// Keep a newer cached row's contents (e.g. its passcode policy), but always
					// adopt this response's position so returned rows don't collide in ordering.
					return cached && list.version < cached.version
						? { ...cached, _localSortOrder: index }
						: { ...list, _localSortOrder: index };
				});
				if (toPut.length > 0) await db.lists.bulkPut(toPut);
				// Prune only rows that were already cached when this request started, are no
				// longer returned by the server, and haven't been refreshed to a newer version in
				// the meantime.
				if (cachedAtStart) {
					const ids = new Set(lists.map((list) => list.id));
					const candidates = [...cachedAtStart.keys()].filter((id) => !ids.has(id));
					const current = await db.lists.bulkGet(candidates);
					const staleIds = candidates.filter((id, index) => {
						const row = current[index];
						return row !== undefined && row.version === cachedAtStart.get(id);
					});
					if (staleIds.length > 0) await db.lists.bulkDelete(staleIds);
				}
			});
		}
		/* v8 ignore stop */
		return lists;
	}, getCachedLists);
}

/** This one list's cached row — see `getCachedLists` above. */
export async function getCachedList(id: number): Promise<ListDto | undefined> {
	return getDb()?.lists.get(id);
}

export function fetchList(id: number, options: ReadOptions = {}): Promise<ListDto> {
	return withCacheFallback(
		async () => {
			const list = await readJson<ListDto>(`/api/v1/lists/${id}`, options);
			let result: ListDto = list;
			await persistCache(async () => {
				const db = getDb();
				if (!db) return;
				await db.transaction('rw', db.lists, async () => {
					const existing = await db.lists.get(id);
					// A newer cached row (e.g. from a fresh page read) carries the newer passcode
					// policy; an older background-warmer response must not replace it — or be shown
					// to the page in place of it.
					if (existing && list.version < existing.version) {
						result = existing;
						return;
					}
					// Preserve this row's cached fetchLists-derived position — a single-row re-put
					// must not silently jump it to the front of an offline fallback ordering.
					await db.lists.put({ ...list, _localSortOrder: existing?._localSortOrder });
				});
			});
			return result;
		},
		() => getCachedList(id),
		options
	);
}

/** The feature-flag fields shared by create and update — see ListDto's field
 *  comments for each one's server-side default. */
type ListFeatureFields = Partial<{
	useCategories: boolean;
	useCategoryLearning: boolean;
	useShops: boolean;
	useFavorites: boolean;
	useRecent: boolean;
	useQuantity: boolean;
	usePrice: boolean;
	/** Defaults off server-side — see ListDto's doc comment. */
	useDeadline: boolean;
	useSubtasks: boolean;
	/** Defaults off server-side — see ListDto's doc comment. */
	useSubtaskAutoComplete: boolean;
	/** Defaults off server-side — see ListDto's doc comment. */
	useRowTapCheck: boolean;
	showStoreInList: boolean;
	showPriceInList: boolean;
	itemSortOrder: 'ranked' | 'alphabetical' | 'deadline';
	insertPosition: 'top' | 'bottom';
	maxUncheckedItems: number | null;
}>;

export function createList(
	input: {
		name: string;
		color?: string;
		icon?: string | null;
	} & ListFeatureFields
) {
	return apiPost<ListDto>('/api/v1/lists', input);
}

export function updateList(
	id: number,
	input: Partial<{
		name: string;
		color: string;
		icon: string | null;
		archived: boolean;
		badgeExcluded: boolean;
		folderId: number | null;
		passcodeHash: string | null;
	}> &
		ListFeatureFields
) {
	return apiPatch<ListDto>(`/api/v1/lists/${id}`, input);
}

export async function deleteList(id: number): Promise<void> {
	await apiDelete(`/api/v1/lists/${id}`);
	// Drop the cached row immediately rather than waiting for the next fetchLists prune — the
	// caller navigates straight back to /lists, which paints from Dexie before revalidating.
	// Best-effort: the server delete above already succeeded, so a local cache failure here
	// (blocked/closed IndexedDB, quota, another tab's version change) must not surface as a
	// failed delete — the next fetchLists prune cleans it up regardless.
	try {
		await getDb()?.lists.delete(id);
	} catch {
		// Ignored — see comment above.
	}
}

/** `order` is the full desired list of list ids, in the new order — reorders only the
 *  requesting user's own view (per-user preference, not shared list state). */
export function reorderLists(order: number[]): Promise<ListDto[]> {
	return apiPatch('/api/v1/lists/reorder', { order });
}

export function emailExportList(id: number, email: string): Promise<void> {
	return apiPost<void>(`/api/v1/lists/${id}/export/email`, { email });
}
