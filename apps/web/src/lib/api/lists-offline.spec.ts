import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./client', () => ({
	apiGet: vi.fn(),
	apiPost: vi.fn(),
	apiPatch: vi.fn(),
	apiDelete: vi.fn(),
	ApiError: class ApiError extends Error {
		status: number;
		constructor(status: number, message: string) {
			super(message);
			this.status = status;
		}
	}
}));

const { apiGet, apiDelete } = await import('./client');
const { getDb, resetDbForTesting } = await import('$lib/offline/db');
const { fetchList, fetchLists, deleteList } = await import('./lists');

afterEach(async () => {
	vi.clearAllMocks();
	await resetDbForTesting();
});

function listRow(id: number, name: string) {
	return {
		id,
		name,
		color: '#3b82f6',
		icon: null,
		ownerId: 1,
		folderId: null,
		badgeExcluded: false,
		passcodeHash: null,
		archived: false,
		itemCount: 0,
		createdAt: '2026-08-01T00:00:00.000Z',
		updatedAt: null,
		version: 1
	};
}

describe('fetchLists (cache hydration)', () => {
	it('caches the response into Dexie with _localSortOrder positions', async () => {
		vi.mocked(apiGet).mockResolvedValue([listRow(2, 'Groceries'), listRow(1, 'Chores')]);

		await fetchLists();

		const db = getDb()!;
		expect((await db.lists.get(2))?._localSortOrder).toBe(0);
		expect((await db.lists.get(1))?._localSortOrder).toBe(1);
	});

	it('falls back to the cached lists, in their last-known order, when the network fails', async () => {
		vi.mocked(apiGet).mockResolvedValue([listRow(2, 'Groceries'), listRow(1, 'Chores')]);
		await fetchLists();
		vi.mocked(apiGet).mockRejectedValue(new TypeError('network down'));

		const result = await fetchLists();

		expect(result.map((list) => list.id)).toEqual([2, 1]);
	});

	it('resolves to an empty array, not a rethrow, when the network fails and nothing is cached', async () => {
		vi.mocked(apiGet).mockRejectedValue(new TypeError('network down'));

		await expect(fetchLists()).resolves.toEqual([]);
	});

	it('treats a row with no _localSortOrder (e.g. cached only via fetchList) as position 0', async () => {
		// fetchList preserves an existing row's _localSortOrder, which is undefined for a row
		// that's never been through a fetchLists call — this fallback sort must still order it
		// sensibly rather than sorting `undefined` against a real number, regardless of which
		// side of the comparison it lands on.
		await getDb()!.lists.put(listRow(3, 'Uncategorized A'));
		await getDb()!.lists.put(listRow(4, 'Uncategorized B'));
		await getDb()!.lists.put({ ...listRow(1, 'Groceries'), _localSortOrder: 1 });
		await getDb()!.lists.put({ ...listRow(2, 'Chores'), _localSortOrder: 0 });
		vi.mocked(apiGet).mockRejectedValue(new TypeError('network down'));

		const result = await fetchLists();

		// The two undefined-order rows (treated as position 0) and the explicit-0 row are all
		// tied for first; the only firm guarantee is that the explicit-1 row sorts last.
		expect(result.map((list) => list.id)).toContain(3);
		expect(result.map((list) => list.id)).toContain(4);
		expect(result[result.length - 1].id).toBe(1);
	});

	it('keeps a newer cached row while adopting the response ordering', async () => {
		const db = getDb()!;
		await db.lists.put({
			...listRow(1, 'A'),
			passcodeHash: 'new-policy',
			version: 5,
			_localSortOrder: 0
		});
		await db.lists.put({ ...listRow(2, 'B'), version: 1, _localSortOrder: 2 });
		vi.mocked(apiGet).mockResolvedValue([
			{ ...listRow(2, 'B'), version: 2 },
			{ ...listRow(1, 'A'), version: 4, passcodeHash: null }
		]);

		await fetchLists();

		const a = await db.lists.get(1);
		const b = await db.lists.get(2);
		expect(a).toEqual(
			expect.objectContaining({ version: 5, passcodeHash: 'new-policy', _localSortOrder: 1 })
		);
		expect(b).toEqual(expect.objectContaining({ version: 2, _localSortOrder: 0 }));
	});

	it('still fetches from the server when the pre-request cache snapshot fails', async () => {
		const db = getDb()!;
		await db.lists.put(listRow(1, 'Old cached name'));
		vi.spyOn(db.lists, 'toArray').mockRejectedValueOnce(new TypeError('IndexedDB failed'));
		vi.mocked(apiGet).mockResolvedValue([{ ...listRow(1, 'Fresh server name'), version: 2 }]);

		const result = await fetchLists();

		expect(result).toEqual([expect.objectContaining({ name: 'Fresh server name', version: 2 })]);
		expect(await db.lists.get(1)).toEqual(
			expect.objectContaining({ name: 'Fresh server name', version: 2 })
		);
	});

	it('does not prune a row refreshed by fetchList while fetchLists was in flight', async () => {
		const db = getDb()!;
		await db.lists.put({ ...listRow(2, 'Shared'), version: 1 });
		let resolveFetchLists!: (rows: ReturnType<typeof listRow>[]) => void;
		vi.mocked(apiGet)
			.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						resolveFetchLists = resolve;
					})
			)
			.mockResolvedValueOnce({ ...listRow(2, 'Shared (updated)'), version: 2 });
		const pending = fetchLists();
		await expect.poll(() => vi.mocked(apiGet).mock.calls.length).toBe(1);

		await fetchList(2);
		resolveFetchLists([listRow(1, 'Groceries')]);
		await pending;

		expect(await db.lists.get(2)).toEqual(
			expect.objectContaining({ version: 2, name: 'Shared (updated)' })
		);
	});

	it('does not prune a list cached while an older fetchLists request was in flight', async () => {
		let resolveFetchLists!: (rows: ReturnType<typeof listRow>[]) => void;
		vi.mocked(apiGet)
			.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						resolveFetchLists = resolve;
					})
			)
			.mockResolvedValueOnce(listRow(2, 'Newly shared'));
		const pending = fetchLists();
		await expect.poll(() => vi.mocked(apiGet).mock.calls.length).toBe(1);

		await fetchList(2);
		resolveFetchLists([listRow(1, 'Groceries')]);
		await pending;

		expect(await getDb()!.lists.get(2)).toBeDefined();
	});

	it('prunes a cached list that the server no longer returns (deleted elsewhere)', async () => {
		vi.mocked(apiGet).mockResolvedValue([listRow(1, 'Groceries'), listRow(2, 'Chores')]);
		await fetchLists();

		vi.mocked(apiGet).mockResolvedValue([listRow(1, 'Groceries')]);
		await fetchLists();

		expect(await getDb()!.lists.get(2)).toBeUndefined();
	});
});

describe('deleteList', () => {
	it('removes the cached row so it does not flash back in on the next cache-first paint', async () => {
		vi.mocked(apiGet).mockResolvedValue([listRow(1, 'Groceries')]);
		await fetchLists();
		vi.mocked(apiDelete).mockResolvedValue(undefined);

		await deleteList(1);

		expect(await getDb()!.lists.get(1)).toBeUndefined();
	});
});

describe('fetchList (cache hydration)', () => {
	it('caches the fetched row without clobbering its existing _localSortOrder', async () => {
		await getDb()!.lists.put({ ...listRow(1, 'Groceries'), _localSortOrder: 3 });
		vi.mocked(apiGet).mockResolvedValue(listRow(1, 'Groceries (renamed)'));

		await fetchList(1);

		const cached = await getDb()!.lists.get(1);
		expect(cached?.name).toBe('Groceries (renamed)');
		expect(cached?._localSortOrder).toBe(3);
	});

	it('keeps a newer cached passcode policy when an older response arrives later', async () => {
		await getDb()!.lists.put({
			...listRow(1, 'Groceries'),
			passcodeHash: 'new-policy',
			version: 5
		});
		vi.mocked(apiGet).mockResolvedValue({
			...listRow(1, 'Groceries'),
			passcodeHash: null,
			version: 4
		});

		const result = await fetchList(1);

		const cached = await getDb()!.lists.get(1);
		expect(cached?.passcodeHash).toBe('new-policy');
		expect(cached?.version).toBe(5);
		expect(result).toEqual(expect.objectContaining({ passcodeHash: 'new-policy', version: 5 }));
	});

	it('falls back to the cached row when the network fails', async () => {
		vi.mocked(apiGet).mockResolvedValue(listRow(1, 'Groceries'));
		await fetchList(1);
		vi.mocked(apiGet).mockRejectedValue(new TypeError('network down'));

		await expect(fetchList(1)).resolves.toEqual(expect.objectContaining({ name: 'Groceries' }));
	});

	it('rethrows instead of falling back when a fresh reconciliation read fails', async () => {
		vi.mocked(apiGet).mockResolvedValue(listRow(1, 'Groceries'));
		await fetchList(1);
		vi.mocked(apiGet).mockRejectedValueOnce(new TypeError('network down'));

		await expect(fetchList(1, { fresh: true })).rejects.toThrow('network down');
		expect(vi.mocked(apiGet)).toHaveBeenLastCalledWith('/api/v1/lists/1', { fresh: true });
	});

	it('forwards an abort signal through the cache-backed read helper', async () => {
		const controller = new AbortController();
		vi.mocked(apiGet).mockResolvedValue(listRow(1, 'Groceries'));

		await fetchList(1, { signal: controller.signal });

		expect(vi.mocked(apiGet)).toHaveBeenLastCalledWith('/api/v1/lists/1', {
			signal: controller.signal
		});
	});

	it('rethrows when the row was never cached and the network fails', async () => {
		vi.mocked(apiGet).mockRejectedValue(new TypeError('network down'));

		await expect(fetchList(1)).rejects.toThrow('network down');
	});
});
