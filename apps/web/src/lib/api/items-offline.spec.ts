import 'fake-indexeddb/auto';
import Dexie from 'dexie';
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

const capacitorMock = vi.hoisted(() => ({ isNativePlatform: vi.fn(() => false) }));
vi.mock('@capacitor/core', () => ({ Capacitor: capacitorMock }));
vi.mock('$lib/notifications/native', () => ({
	cancelDeadlineNotification: vi.fn().mockResolvedValue(undefined)
}));

const { apiGet, apiPost, apiPatch, apiDelete, ApiError } = await import('./client');
const { cancelDeadlineNotification } = await import('$lib/notifications/native');
const { getDb, resetDbForTesting } = await import('$lib/offline/db');
const { pendingMutations } = await import('$lib/offline/sync-queue');
const {
	createItem,
	updateItem,
	deleteItem,
	undoDeleteItem,
	fetchItems,
	fetchRecentItemNames,
	fetchRecentItems,
	restoreItem
} = await import('./items');

afterEach(async () => {
	vi.clearAllMocks();
	vi.unstubAllGlobals();
	await resetDbForTesting();
});

describe('createItem (Dexie available)', () => {
	it('writes an optimistic row and resolves the server response', async () => {
		vi.mocked(apiPost).mockResolvedValue({ id: 42, name: 'Bananas', version: 1 });

		const result = await createItem(1, { name: 'Bananas' });

		expect(result).toEqual({ id: 42, name: 'Bananas', version: 1 });
		expect(apiPost).toHaveBeenCalledWith('/api/v1/lists/1/items', { name: 'Bananas' });
	});

	// Captures the optimistic row's deadline the same way
	// capturedOptimisticCategoryId does — offlineCreate deletes the temp row
	// once the (mocked) request resolves, so the read must happen mid-flight.
	it('carries the deadline into the optimistic row, defaulting to null', async () => {
		const db = getDb()!;
		const deadlines: Array<string | null | undefined> = [];
		vi.mocked(apiPost).mockImplementation(async () => {
			const [cached] = await db.items.toArray();
			deadlines.push(cached?.deadline);
			return { id: 42, name: 'x', version: 1 };
		});

		await createItem(1, { name: 'Return book', deadline: '2026-09-11T17:30' });
		await createItem(1, { name: 'No deadline' });

		expect(deadlines).toEqual(['2026-09-11T17:30', null]);
	});

	// Captures the optimistic Dexie row's categoryId at the moment apiPost is
	// invoked — by then offlineCreate has already written it (see
	// sync-engine.ts's offlineCreate: table.put happens before request()) —
	// rather than racing a timer against the write.
	async function capturedOptimisticCategoryId(): Promise<number | null | undefined> {
		const db = getDb()!;
		const [cached] = await db.items.toArray();
		return cached?.categoryId;
	}

	it("gives the optimistic row a sortOrder below every sibling when insertPosition is 'top'", async () => {
		const db = getDb()!;
		const base = {
			listId: 1,
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: null,
			checked: false,
			checkedAt: null,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 1
		};
		await db.items.bulkPut([
			{ ...base, id: 1, name: 'A', sortOrder: 5 },
			{ ...base, id: 2, name: 'B', sortOrder: 9 }
		]);
		let captured: number | undefined;
		vi.mocked(apiPost).mockImplementation(async () => {
			const rows = await db.items.filter((item) => item.name === 'Bananas').toArray();
			captured = rows[0]?.sortOrder;
			return { id: 42, name: 'Bananas', version: 1 };
		});

		await createItem(1, { name: 'Bananas' }, { insertPosition: 'top' });

		expect(captured).toBe(4);
	});

	it("falls back to 0 for the optimistic row's sortOrder on an empty 'top' list", async () => {
		let captured: number | undefined;
		vi.mocked(apiPost).mockImplementation(async () => {
			const [row] = await getDb()!.items.toArray();
			captured = row?.sortOrder;
			return { id: 42, name: 'Bananas', version: 1 };
		});

		await createItem(1, { name: 'Bananas' }, { insertPosition: 'top' });

		expect(captured).toBe(0);
	});

	it('uses the personalized suggestion from the categorize endpoint when it succeeds', async () => {
		vi.mocked(apiGet).mockResolvedValue({ categoryId: 77 });
		let captured: number | null | undefined;
		vi.mocked(apiPost).mockImplementation(async () => {
			captured = await capturedOptimisticCategoryId();
			return { id: 42, name: 'Bananas', version: 1 };
		});

		await createItem(1, { name: 'Bananas' });

		expect(apiGet).toHaveBeenCalledWith('/api/v1/lists/1/items/categorize?name=Bananas');
		expect(captured).toBe(77);
	});

	it('returns null offline when no learned model is cached', async () => {
		vi.mocked(apiGet).mockRejectedValue(new TypeError('Failed to fetch'));
		let captured: number | null | undefined;
		vi.mocked(apiPost).mockImplementation(async () => {
			captured = await capturedOptimisticCategoryId();
			return { id: 42, name: 'Bananas', version: 1 };
		});

		await createItem(1, { name: 'Bananas' });

		expect(captured).toBeNull();
	});

	it('leaves categoryId null when nothing matches the guess', async () => {
		let captured: number | null | undefined;
		vi.mocked(apiPost).mockImplementation(async () => {
			captured = await capturedOptimisticCategoryId();
			return { id: 42, name: 'xyzzy nonsense', version: 1 };
		});

		await createItem(1, { name: 'xyzzy nonsense' });

		expect(captured).toBeNull();
	});

	it('uses the cached learned category when the categorize endpoint fails', async () => {
		const db = getDb()!;
		await db.categoryLearnings.put({
			listId: 1,
			learnings: [
				{ categoryId: 99, token: 'banana', count: 3, lastSeenAt: '2026-08-20T00:00:00.000Z' }
			]
		});
		vi.mocked(apiGet).mockRejectedValue(new TypeError('Failed to fetch'));
		let captured: number | null | undefined;
		vi.mocked(apiPost).mockImplementation(async () => {
			captured = await capturedOptimisticCategoryId();
			return { id: 42, name: 'Bananas', version: 1 };
		});

		await createItem(1, { name: 'Bananas' });

		expect(captured).toBe(99);
	});

	it('uses distinctiveness-weighted cached learnings so a distinctive token wins offline', async () => {
		const db = getDb()!;
		await db.categoryLearnings.put({
			listId: 1,
			learnings: [
				{ categoryId: 99, token: 'peckish', count: 1, lastSeenAt: '2026-08-29T10:27:26.000Z' },
				{ categoryId: 99, token: 'cracker', count: 3, lastSeenAt: '2026-10-06T18:52:41.000Z' },
				{ categoryId: 99, token: 'rice', count: 1, lastSeenAt: '2026-08-29T10:27:26.000Z' },
				{ categoryId: 100, token: 'rice', count: 3, lastSeenAt: '2026-10-02T17:43:23.000Z' },
				{ categoryId: 101, token: 'rice', count: 2, lastSeenAt: '2026-10-02T10:56:35.000Z' },
				{ categoryId: 102, token: 'cracker', count: 1, lastSeenAt: '2026-08-24T13:15:37.000Z' },
				{ categoryId: 102, token: 'rice', count: 1, lastSeenAt: '2026-08-24T15:53:24.000Z' },
				{ categoryId: 103, token: 'rice', count: 1, lastSeenAt: '2026-09-12T13:09:48.000Z' }
			]
		});
		vi.mocked(apiGet).mockRejectedValue(new TypeError('Failed to fetch'));
		let captured: number | null | undefined;
		vi.mocked(apiPost).mockImplementation(async () => {
			captured = await capturedOptimisticCategoryId();
			return { id: 42, name: 'Peckish Rice Crackers Original', version: 1 };
		});

		await createItem(1, { name: 'Peckish Rice Crackers Original' });

		expect(captured).toBe(99);
	});

	it('ignores cached learnings for explicitly deleted categories before ranking', async () => {
		const db = getDb()!;
		// Category 100 was deleted offline; its stale learning must not inflate
		// "apple" to two categories and force the margin to abstain.
		await db.categories.put({
			id: 100,
			name: 'Produce',
			icon: 'fruit',
			sortOrder: 0,
			listId: 1,
			isDefault: false,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: '2026-09-01T00:00:00.000Z',
			version: 2
		});
		await db.categoryLearnings.put({
			listId: 1,
			learnings: [
				{ categoryId: 99, token: 'apple', count: 3, lastSeenAt: '2026-10-01T00:00:00.000Z' },
				{ categoryId: 100, token: 'apple', count: 2, lastSeenAt: '2026-10-01T00:00:00.000Z' }
			]
		});
		vi.mocked(apiGet).mockRejectedValue(new TypeError('Failed to fetch'));
		let captured: number | null | undefined;
		vi.mocked(apiPost).mockImplementation(async () => {
			captured = await capturedOptimisticCategoryId();
			return { id: 42, name: 'Apples', version: 1 };
		});

		await createItem(1, { name: 'Apples' });

		expect(captured).toBe(99);
	});

	it('returns null when the cached learned model has no matching token', async () => {
		const db = getDb()!;
		await db.categoryLearnings.put({
			listId: 1,
			learnings: [
				{ categoryId: 99, token: 'apple', count: 3, lastSeenAt: '2026-08-20T00:00:00.000Z' }
			]
		});
		vi.mocked(apiGet).mockRejectedValue(new TypeError('Failed to fetch'));
		let captured: number | null | undefined;
		vi.mocked(apiPost).mockImplementation(async () => {
			captured = await capturedOptimisticCategoryId();
			return { id: 42, name: 'Bananas', version: 1 };
		});

		await createItem(1, { name: 'Bananas' });

		expect(captured).toBeNull();
	});

	it('leaves categoryId null when the name tokenizes to nothing and the request fails', async () => {
		vi.mocked(apiGet).mockRejectedValue(new TypeError('Failed to fetch'));
		let captured: number | null | undefined;
		vi.mocked(apiPost).mockImplementation(async () => {
			captured = await capturedOptimisticCategoryId();
			return { id: 42, name: '123', version: 1 };
		});

		await createItem(1, { name: '123' });

		expect(captured).toBeNull();
	});

	it('respects an explicit categoryId over the guess', async () => {
		let captured: number | null | undefined;
		vi.mocked(apiPost).mockImplementation(async () => {
			captured = await capturedOptimisticCategoryId();
			return { id: 42, name: 'Bananas', version: 1 };
		});

		await createItem(1, { name: 'Bananas', categoryId: 3 });

		expect(captured).toBe(3);
	});
});

describe('updateItem (Dexie available)', () => {
	it('applies the change to the cached row, including checkedAt when toggling checked', async () => {
		const db = getDb()!;
		await db.items.put({
			id: 5,
			listId: 1,
			name: 'Milk',
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: null,
			checked: false,
			checkedAt: null,
			sortOrder: 0,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 3
		});
		vi.mocked(apiPatch).mockResolvedValue({ id: 5, checked: true, version: 4 });

		await updateItem(1, 5, { checked: true });

		expect(apiPatch).toHaveBeenCalledWith('/api/v1/lists/1/items/5', { checked: true });
		const cached = await db.items.get(5);
		expect(cached?.checked).toBe(true);
		expect(cached?.checkedAt).not.toBeNull();
		expect(cancelDeadlineNotification).not.toHaveBeenCalled();
	});

	it("cancels the item's own deadline notification immediately on native platforms when checked off", async () => {
		const db = getDb()!;
		await db.items.put({
			id: 5,
			listId: 1,
			name: 'Milk',
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: '2026-09-11T17:30',
			checked: false,
			checkedAt: null,
			sortOrder: 0,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 3
		});
		vi.mocked(apiPatch).mockResolvedValue({ id: 5, checked: true, version: 4 });
		capacitorMock.isNativePlatform.mockReturnValueOnce(true);

		await updateItem(1, 5, { checked: true });

		expect(cancelDeadlineNotification).toHaveBeenCalledWith(5);
	});

	it('does not let a failed notification cancel block checking the item off', async () => {
		const db = getDb()!;
		await db.items.put({
			id: 5,
			listId: 1,
			name: 'Milk',
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: '2026-09-11T17:30',
			checked: false,
			checkedAt: null,
			sortOrder: 0,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 3
		});
		vi.mocked(apiPatch).mockResolvedValue({ id: 5, checked: true, version: 4 });
		capacitorMock.isNativePlatform.mockReturnValueOnce(true);
		vi.mocked(cancelDeadlineNotification).mockRejectedValueOnce(new Error('plugin unavailable'));

		await expect(updateItem(1, 5, { checked: true })).resolves.toBeDefined();
	});

	it('does not cancel a notification when unchecking, even on native platforms', async () => {
		const db = getDb()!;
		await db.items.put({
			id: 5,
			listId: 1,
			name: 'Milk',
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: '2026-09-11T17:30',
			checked: true,
			checkedAt: '2026-08-01T00:00:00.000Z',
			sortOrder: 0,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 3
		});
		vi.mocked(apiPatch).mockResolvedValue({ id: 5, checked: false, version: 4 });

		await updateItem(1, 5, { checked: false });

		expect(capacitorMock.isNativePlatform).not.toHaveBeenCalled();
		expect(cancelDeadlineNotification).not.toHaveBeenCalled();
	});

	describe('repeat rule', () => {
		const rule = {
			interval: 1,
			unit: 'week' as const,
			weekdays: [1],
			monthly: null,
			startDate: '2026-09-14',
			end: { type: 'never' as const }
		};
		const baseRow = {
			id: 5,
			listId: 1,
			name: 'Bins',
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: '2026-09-14',
			checked: false,
			checkedAt: null,
			sortOrder: 0,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 3
		};

		it('caches a new rule with placeholder series bookkeeping and sends the bare rule', async () => {
			const db = getDb()!;
			await db.items.put(baseRow);
			vi.mocked(apiPatch).mockRejectedValue(new Error('offline'));

			await updateItem(1, 5, { recurrence: rule }).catch(() => {});

			expect(apiPatch).toHaveBeenCalledWith('/api/v1/lists/1/items/5', { recurrence: rule });
			expect((await db.items.get(5))?.recurrence).toEqual({ ...rule, id: 0, occurrence: 1 });
		});

		it('keeps the stored series id and occurrence when the rule is edited', async () => {
			const db = getDb()!;
			await db.items.put({
				...baseRow,
				recurrence: { ...rule, id: 9, occurrence: 4 }
			});
			vi.mocked(apiPatch).mockRejectedValue(new Error('offline'));

			await updateItem(1, 5, { recurrence: { ...rule, interval: 2 } }).catch(() => {});

			expect((await db.items.get(5))?.recurrence).toEqual({
				...rule,
				interval: 2,
				id: 9,
				occurrence: 4
			});
		});

		it('clears the cached rule when repeating is stopped', async () => {
			const db = getDb()!;
			await db.items.put({ ...baseRow, recurrence: { ...rule, id: 9, occurrence: 4 } });
			vi.mocked(apiPatch).mockRejectedValue(new Error('offline'));

			await updateItem(1, 5, { recurrence: null }).catch(() => {});

			expect((await db.items.get(5))?.recurrence).toBeNull();
		});

		it('leaves the cached rule alone for an unrelated change', async () => {
			const db = getDb()!;
			await db.items.put({ ...baseRow, recurrence: { ...rule, id: 9, occurrence: 4 } });
			vi.mocked(apiPatch).mockRejectedValue(new Error('offline'));

			await updateItem(1, 5, { notes: 'x' }).catch(() => {});

			expect((await db.items.get(5))?.recurrence).toEqual({ ...rule, id: 9, occurrence: 4 });
		});
	});

	it('clears checkedAt when unchecking', async () => {
		const db = getDb()!;
		await db.items.put({
			id: 5,
			listId: 1,
			name: 'Milk',
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: null,
			checked: true,
			checkedAt: '2026-08-01T00:00:00.000Z',
			sortOrder: 0,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 3
		});
		vi.mocked(apiPatch).mockResolvedValue({ id: 5, checked: false, version: 4 });

		await updateItem(1, 5, { checked: false });

		const cached = await db.items.get(5);
		expect(cached?.checkedAt).toBeNull();
	});

	it('is a no-op against Dexie when the row was never cached', async () => {
		vi.mocked(apiPatch).mockResolvedValue({ id: 999, version: 1 });
		await expect(updateItem(1, 999, { checked: true })).resolves.toEqual({ id: 999, version: 1 });
	});

	it('skips cache reconciliation when the server response is empty', async () => {
		const db = getDb()!;
		await db.items.put({
			id: 5,
			listId: 1,
			name: 'Milk',
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: null,
			checked: false,
			checkedAt: null,
			sortOrder: 0,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 3
		});
		vi.mocked(apiPatch).mockResolvedValue(undefined);

		await expect(updateItem(1, 5, { quantity: '2' })).resolves.toBeUndefined();

		const cached = await db.items.get(5);
		expect(cached?.quantity).toBe('2');
	});

	it('leaves checkedAt untouched when the update does not toggle checked', async () => {
		const db = getDb()!;
		await db.items.put({
			id: 5,
			listId: 1,
			name: 'Milk',
			quantity: '1',
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: null,
			checked: true,
			checkedAt: '2026-08-01T00:00:00.000Z',
			sortOrder: 0,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 3
		});
		vi.mocked(apiPatch).mockResolvedValue({ id: 5, quantity: '2', version: 4 });

		await updateItem(1, 5, { quantity: '2' });

		const cached = await db.items.get(5);
		expect(cached?.checkedAt).toBe('2026-08-01T00:00:00.000Z');
	});
});

describe('deleteItem (Dexie available)', () => {
	it('soft-deletes the cached row', async () => {
		const db = getDb()!;
		await db.items.put({
			id: 5,
			listId: 1,
			name: 'Milk',
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: null,
			checked: false,
			checkedAt: null,
			sortOrder: 0,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 1
		});
		vi.mocked(apiDelete).mockResolvedValue(undefined);

		await deleteItem(1, 5);

		expect(apiDelete).toHaveBeenCalledWith('/api/v1/lists/1/items/5');
		const cached = await db.items.get(5);
		expect(cached?.deletedAt).not.toBeNull();
	});

	it('leaves a checked row checked locally, since undoing a queued delete cannot restore it', async () => {
		const db = getDb()!;
		await db.items.put({
			id: 6,
			listId: 1,
			name: 'Bread',
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: null,
			checked: true,
			checkedAt: '2026-08-02T00:00:00.000Z',
			sortOrder: 0,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 1
		});
		vi.mocked(apiDelete).mockResolvedValue(undefined);

		await deleteItem(1, 6);

		const cached = await db.items.get(6);
		expect(cached?.deletedAt).not.toBeNull();
		expect(cached?.checked).toBe(true);
		expect(cached?.checkedAt).toBe('2026-08-02T00:00:00.000Z');
	});

	it('is a no-op against Dexie when the row was never cached', async () => {
		vi.mocked(apiDelete).mockResolvedValue(undefined);
		await expect(deleteItem(1, 999)).resolves.toBeUndefined();
	});
});

describe('undoDeleteItem (Dexie available)', () => {
	const baseItem = {
		id: 5,
		listId: 1,
		name: 'Milk',
		quantity: null,
		notes: null,
		categoryId: null,
		storeId: null,
		price: null,
		deadline: null,
		checked: false,
		checkedAt: null,
		sortOrder: 0,
		createdBy: 1,
		createdAt: '2026-08-01T00:00:00.000Z',
		updatedAt: null,
		deletedAt: null,
		version: 3
	};

	it('cancels a still-queued (offline) delete: dequeues it and reverts the row locally, never calling restore', async () => {
		const db = getDb()!;
		await db.items.put(baseItem);
		vi.stubGlobal('navigator', { onLine: false });

		await deleteItem(1, 5);
		expect(await pendingMutations()).toHaveLength(1);

		await undoDeleteItem(1, 5);

		expect(await pendingMutations()).toHaveLength(0);
		expect(apiPost).not.toHaveBeenCalled();
		const cached = await db.items.get(5);
		expect(cached?.deletedAt).toBeNull();
		expect(cached?._dirty).toBe(false);
		expect(cached?.version).toBe(3);
	});

	it('falls back to restoreItem once the delete has already reached the server', async () => {
		const db = getDb()!;
		await db.items.put(baseItem);
		vi.mocked(apiDelete).mockResolvedValue(undefined);
		await deleteItem(1, 5);
		expect(await pendingMutations()).toHaveLength(0);

		vi.mocked(apiPost).mockResolvedValue({ id: 5, deletedAt: null, version: 4 });
		await undoDeleteItem(1, 5);

		expect(apiPost).toHaveBeenCalledWith('/api/v1/lists/1/items/5/restore');
		const cached = await db.items.get(5);
		expect(cached?.deletedAt).toBeNull();
		expect(cached?.version).toBe(4);
	});
});

describe('restoreItem (Dexie available)', () => {
	it('clears the cached row deletedAt optimistically and adopts the server response on success', async () => {
		const db = getDb()!;
		await db.items.put({
			id: 5,
			listId: 1,
			name: 'Milk',
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: null,
			checked: false,
			checkedAt: null,
			sortOrder: 0,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: '2026-08-20T00:00:00.000Z',
			version: 1
		});
		vi.mocked(apiPost).mockResolvedValue({ id: 5, deletedAt: null, version: 2 });

		await restoreItem(1, 5);

		expect(apiPost).toHaveBeenCalledWith('/api/v1/lists/1/items/5/restore');
		const cached = await db.items.get(5);
		expect(cached?.deletedAt).toBeNull();
		expect(cached?.version).toBe(2);
		expect(cached?._dirty).toBe(false);
	});

	it('is a no-op against Dexie when the row was never cached', async () => {
		vi.mocked(apiPost).mockResolvedValue({ id: 999, deletedAt: null, version: 1 });
		await expect(restoreItem(1, 999)).resolves.toEqual({ id: 999, deletedAt: null, version: 1 });
	});

	it('skips cache reconciliation when the server response is empty', async () => {
		const db = getDb()!;
		await db.items.put({
			id: 5,
			listId: 1,
			name: 'Milk',
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: null,
			checked: false,
			checkedAt: null,
			sortOrder: 0,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: '2026-08-20T00:00:00.000Z',
			version: 1
		});
		vi.mocked(apiPost).mockResolvedValue(undefined);

		await expect(restoreItem(1, 5)).resolves.toBeUndefined();

		// The optimistic write already cleared `deletedAt` before the request fired — an empty
		// response just means there's no server row to reconcile onto it, not that the optimistic
		// state gets rolled back.
		const cached = await db.items.get(5);
		expect(cached?.deletedAt).toBeNull();
		expect(cached?.version).toBe(1);
	});
});

describe('fetchRecentItemNames', () => {
	it('returns the server response when the request succeeds', async () => {
		vi.mocked(apiGet).mockResolvedValue(['Bananas', 'Bread']);

		await expect(fetchRecentItemNames(1)).resolves.toEqual(['Bananas', 'Bread']);
		expect(apiGet).toHaveBeenCalledWith('/api/v1/lists/1/items/recent-names');
	});

	it('falls back to distinct, most-recent-first cached names for the list when the request fails', async () => {
		vi.mocked(apiGet).mockRejectedValue(new TypeError('network down'));
		const db = getDb()!;
		const base = {
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: null,
			checked: false,
			checkedAt: null,
			sortOrder: 0,
			createdBy: 1,
			updatedAt: null,
			deletedAt: null,
			version: 1
		};
		await db.items.put({
			...base,
			id: 1,
			listId: 1,
			name: 'Bananas',
			createdAt: '2026-08-01T00:00:00.000Z'
		});
		await db.items.put({
			...base,
			id: 2,
			listId: 1,
			name: 'bananas',
			createdAt: '2026-08-03T00:00:00.000Z'
		});
		await db.items.put({
			...base,
			id: 3,
			listId: 1,
			name: 'Bread',
			createdAt: '2026-08-02T00:00:00.000Z'
		});
		await db.items.put({
			...base,
			id: 4,
			listId: 2,
			name: 'Other list item',
			createdAt: '2026-08-04T00:00:00.000Z'
		});

		await expect(fetchRecentItemNames(1)).resolves.toEqual(['bananas', 'Bread']);
	});

	it('does not truncate the offline fallback at 50 names', async () => {
		vi.mocked(apiGet).mockRejectedValue(new TypeError('network down'));
		const db = getDb()!;
		const base = {
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: null,
			checked: false,
			checkedAt: null,
			sortOrder: 0,
			createdBy: 1,
			updatedAt: null,
			deletedAt: null,
			version: 1
		};
		for (let i = 0; i < 55; i++) {
			await db.items.put({
				...base,
				id: i + 1,
				listId: 1,
				name: `Item ${i}`,
				createdAt: `2026-08-01T00:${String(i).padStart(2, '0')}:00.000Z`
			});
		}

		const names = await fetchRecentItemNames(1);
		expect(names).toHaveLength(55);
	});
});

describe('fetchItems (cache hydration)', () => {
	it('caches fetched rows so a later offline edit reads their version', async () => {
		vi.mocked(apiGet).mockResolvedValue([{ id: 8, name: 'Milk', version: 7 }]);

		await fetchItems(1);

		expect((await getDb()!.items.get(8))?.version).toBe(7);
	});

	it('falls back to cached rows, sorted by sortOrder, when the network fails', async () => {
		vi.mocked(apiGet).mockResolvedValue([
			{ id: 9, listId: 1, name: 'Bread', sortOrder: 1 },
			{ id: 8, listId: 1, name: 'Milk', sortOrder: 0 }
		]);
		await fetchItems(1);
		vi.mocked(apiGet).mockRejectedValue(new TypeError('network down'));

		const result = await fetchItems(1);

		expect(result.map((item) => item.id)).toEqual([8, 9]);
	});

	it('rethrows instead of falling back when a fresh reconciliation read fails', async () => {
		vi.mocked(apiGet).mockResolvedValue([{ id: 9, listId: 1, name: 'Bread', sortOrder: 1 }]);
		await fetchItems(1);
		vi.mocked(apiGet).mockRejectedValueOnce(new TypeError('network down'));

		await expect(fetchItems(1, { fresh: true })).rejects.toThrow('network down');
		expect(vi.mocked(apiGet)).toHaveBeenLastCalledWith('/api/v1/lists/1/items', { fresh: true });
	});

	it('keeps a dirty local edit merged even when optional Dexie caching fails', async () => {
		const db = getDb()!;
		await db.items.put({
			id: 8,
			listId: 1,
			name: 'Milk',
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: null,
			checked: true,
			checkedAt: '2026-08-17T00:00:00.000Z',
			sortOrder: 0,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 7,
			_dirty: true
		});
		const bulkPut = vi
			.spyOn(db.items, 'bulkPut')
			.mockRejectedValueOnce(new Error('quota exceeded'));
		vi.mocked(apiGet).mockResolvedValue([
			{ id: 8, listId: 1, name: 'Milk', checked: false, sortOrder: 0, version: 7 },
			{ id: 9, listId: 1, name: 'Bread', checked: false, sortOrder: 1, version: 1 }
		]);

		const result = await fetchItems(1, { fresh: true });

		expect(bulkPut).toHaveBeenCalled();
		expect(result).toEqual([
			expect.objectContaining({ id: 8, listId: 1, name: 'Milk', checked: true, version: 7 }),
			expect.objectContaining({ id: 9, listId: 1, name: 'Bread', version: 1 })
		]);
	});

	it('keeps the dirty parent merge when the sub-task merge read fails', async () => {
		const db = getDb()!;
		await db.items.put({
			id: 8,
			listId: 1,
			name: 'Milk',
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: null,
			checked: true,
			checkedAt: '2026-08-17T00:00:00.000Z',
			sortOrder: 0,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 7,
			_dirty: true
		});
		vi.spyOn(db.subItems, 'filter').mockImplementationOnce(() => {
			throw new Error('sub-task read failed');
		});
		vi.mocked(apiGet).mockResolvedValue([
			{ id: 8, listId: 1, name: 'Milk', checked: false, sortOrder: 0, version: 7 }
		]);

		const result = await fetchItems(1, { fresh: true });

		expect(result).toEqual([
			expect.objectContaining({ id: 8, listId: 1, name: 'Milk', checked: true, version: 7 })
		]);
	});

	it('rethrows an ApiError without falling back to cache', async () => {
		await getDb()!.items.put({
			id: 8,
			listId: 1,
			name: 'Milk',
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: null,
			checked: false,
			checkedAt: null,
			sortOrder: 0,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 1
		});
		vi.mocked(apiGet).mockRejectedValue(new ApiError(403, 'Forbidden'));

		await expect(fetchItems(1)).rejects.toThrow('Forbidden');
	});

	it('does not clobber a row with an unacked local edit during a re-fetch', async () => {
		const db = getDb()!;
		await db.items.put({
			id: 8,
			listId: 1,
			name: 'Milk',
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: null,
			checked: true,
			checkedAt: '2026-08-17T00:00:00.000Z',
			sortOrder: 0,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 7,
			_dirty: true
		});
		vi.mocked(apiGet).mockResolvedValue([{ id: 8, name: 'Milk', checked: false, version: 7 }]);

		await fetchItems(1);

		const cached = await db.items.get(8);
		expect(cached?.checked).toBe(true);
		expect(cached?._dirty).toBe(true);
	});

	it('keeps an optimistic edit that lands while a refresh is caching the server copy', async () => {
		const db = getDb()!;
		const row = {
			id: 8,
			listId: 1,
			name: 'Milk',
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: null,
			checked: false,
			checkedAt: null,
			sortOrder: 0,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 7
		};
		await db.items.put(row);
		vi.stubGlobal('navigator', { onLine: false });
		const originalBulkGet = db.items.bulkGet.bind(db.items);
		let update: Promise<unknown> | undefined;
		vi.spyOn(db.items, 'bulkGet').mockImplementationOnce((ids) => {
			const read = originalBulkGet(ids);
			void read.then(() => {
				// Starts while the refresh's cache transaction is active; Dexie queues this write
				// until that transaction settles instead of letting a stale read clobber it.
				update = Dexie.ignoreTransaction(() => updateItem(1, 8, { checked: true }));
			});
			return read;
		});
		vi.mocked(apiGet).mockResolvedValue([
			{ id: 8, listId: 1, name: 'Milk', checked: false, sortOrder: 0, version: 7 }
		]);

		await fetchItems(1, { fresh: true });
		await update;

		const cached = await db.items.get(8);
		expect(cached?.checked).toBe(true);
		expect(cached?._dirty).toBe(true);
	});

	it('records the cached version as expectedVersion when toggling offline', async () => {
		vi.mocked(apiGet).mockResolvedValue([{ id: 8, name: 'Milk', version: 7 }]);
		await fetchItems(1);
		vi.stubGlobal('navigator', { onLine: false });

		await updateItem(1, 8, { checked: true });

		const [mutation] = await pendingMutations();
		expect(mutation.expectedVersion).toBe(7);
	});

	it('merges a dirty local edit over the server copy in the returned list', async () => {
		const db = getDb()!;
		await db.items.put({
			id: 8,
			listId: 1,
			name: 'Milk',
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: null,
			checked: true,
			checkedAt: '2026-08-17T00:00:00.000Z',
			sortOrder: 0,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 7,
			_dirty: true
		});
		vi.mocked(apiGet).mockResolvedValue([{ id: 8, name: 'Milk', checked: false, version: 7 }]);

		const items = await fetchItems(1);

		expect(items).toHaveLength(1);
		expect(items[0].checked).toBe(true);
	});

	it('appends a locally-created (temp-id) row that the server has not seen yet', async () => {
		const db = getDb()!;
		await db.items.put({
			id: -1,
			listId: 1,
			name: 'Bread',
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: null,
			checked: false,
			checkedAt: null,
			sortOrder: 999,
			createdBy: 0,
			createdAt: '2026-08-17T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 1,
			_localId: '-1',
			_dirty: true
		});
		vi.mocked(apiGet).mockResolvedValue([{ id: 8, name: 'Milk', version: 7 }]);

		const items = await fetchItems(1);

		expect(items.map((item) => item.id)).toEqual([8, -1]);
		expect(items.map((item) => item.name)).toEqual(['Milk', 'Bread']);
	});

	it('sorts a locally-created row by sortOrder rather than appending it, so an add-to-top item stays first', async () => {
		await getDb()!.items.put({
			id: -1,
			listId: 1,
			name: 'Bread',
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: null,
			checked: false,
			checkedAt: null,
			sortOrder: 4,
			createdBy: 0,
			createdAt: '2026-08-17T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 1,
			_localId: '-1',
			_dirty: true
		});
		vi.mocked(apiGet).mockResolvedValue([{ id: 8, name: 'Milk', sortOrder: 5, version: 7 }]);

		const items = await fetchItems(1);

		expect(items.map((item) => item.name)).toEqual(['Bread', 'Milk']);
	});

	it('caches a fetched item’s nested sub-items into the subItems table so a later offline edit reads their version', async () => {
		vi.mocked(apiGet).mockResolvedValue([
			{
				id: 8,
				name: 'Plan birthday party',
				version: 1,
				subItems: [{ id: 3, itemId: 8, name: 'Book venue', checked: false, version: 5 }]
			}
		]);

		await fetchItems(1);

		expect((await getDb()!.subItems.get(3))?.version).toBe(5);
	});

	it('does not clobber a sub-item with an unacked local edit during a re-fetch', async () => {
		const db = getDb()!;
		await db.subItems.put({
			id: 3,
			itemId: 8,
			name: 'Book venue',
			checked: true,
			checkedAt: '2026-08-17T00:00:00.000Z',
			sortOrder: 0,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			version: 5,
			_dirty: true
		});
		vi.mocked(apiGet).mockResolvedValue([
			{
				id: 8,
				name: 'Plan birthday party',
				version: 1,
				subItems: [{ id: 3, itemId: 8, name: 'Book venue', checked: false, version: 5 }]
			}
		]);

		const items = await fetchItems(1);

		// Neither the raw Dexie cache nor the returned, merged list should have
		// reverted the checked sub-item back to the server's stale copy.
		expect((await db.subItems.get(3))?.checked).toBe(true);
		expect(items[0].subItems).toEqual([
			expect.objectContaining({ id: 3, checked: true, version: 5 })
		]);
	});

	it('appends a locally-created (temp-id) sub-item the server response does not have yet', async () => {
		const db = getDb()!;
		await db.subItems.put({
			id: -1,
			itemId: 8,
			name: 'New sub-task',
			checked: false,
			checkedAt: null,
			sortOrder: 999,
			createdBy: 0,
			createdAt: '2026-08-17T00:00:00.000Z',
			updatedAt: null,
			version: 1,
			_localId: '-1',
			_dirty: true
		});
		vi.mocked(apiGet).mockResolvedValue([{ id: 8, name: 'Plan birthday party', version: 1 }]);

		const items = await fetchItems(1);

		expect(items[0].subItems?.map((subItem) => subItem.id)).toEqual([-1]);
	});

	it('prunes a sub-task with a queued delete from the returned list until the delete syncs', async () => {
		const db = getDb()!;
		await db.syncQueue.add({
			entityType: 'sub_item',
			op: 'delete',
			targetId: 3,
			expectedVersion: 5,
			payload: {},
			url: '/api/v1/lists/1/items/8/subtasks/3',
			status: 'pending',
			attempts: 0,
			createdAt: Date.now()
		});
		vi.mocked(apiGet).mockResolvedValue([
			{
				id: 8,
				name: 'Plan birthday party',
				version: 1,
				subItems: [
					{ id: 3, itemId: 8, name: 'Book venue', checked: false, version: 5 },
					{ id: 4, itemId: 8, name: 'Order cake', checked: false, version: 1 }
				]
			}
		]);

		const items = await fetchItems(1);

		expect(items[0].subItems?.map((subItem) => subItem.id)).toEqual([4]);
	});

	it('leaves an item with no dirty sub-items of its own untouched when a sibling item does have one', async () => {
		const db = getDb()!;
		await db.subItems.put({
			id: 3,
			itemId: 8,
			name: 'Book venue',
			checked: true,
			checkedAt: '2026-08-17T00:00:00.000Z',
			sortOrder: 0,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			version: 5,
			_dirty: true
		});
		vi.mocked(apiGet).mockResolvedValue([
			{
				id: 8,
				name: 'Plan birthday party',
				version: 1,
				subItems: [{ id: 3, itemId: 8, name: 'Book venue', checked: false, version: 5 }]
			},
			{ id: 9, name: 'Buy milk', version: 1 }
		]);

		const items = await fetchItems(1);

		expect(items.find((item) => item.id === 9)).toEqual({ id: 9, name: 'Buy milk', version: 1 });
	});

	it('drops a soft-deleted local row so a stale server copy does not resurrect it', async () => {
		const db = getDb()!;
		await db.items.put({
			id: 8,
			listId: 1,
			name: 'Milk',
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: null,
			checked: false,
			checkedAt: null,
			sortOrder: 0,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: '2026-08-17T00:00:00.000Z',
			version: 7,
			_dirty: true
		});
		vi.mocked(apiGet).mockResolvedValue([{ id: 8, name: 'Milk', version: 7 }]);

		const items = await fetchItems(1);

		expect(items).toHaveLength(0);
	});
});

describe('fetchRecentItems (cache hydration)', () => {
	it('caches fetched rows so a later offline restore reads their version', async () => {
		vi.mocked(apiGet).mockResolvedValue([
			{ id: 8, listId: 1, name: 'Milk', deletedAt: '2026-08-20T00:00:00.000Z', version: 7 }
		]);

		await fetchRecentItems(1);

		expect((await getDb()!.items.get(8))?.version).toBe(7);
	});

	it('does not clobber a row with an unacked local edit during a re-fetch', async () => {
		const db = getDb()!;
		await db.items.put({
			id: 8,
			listId: 1,
			name: 'Milk (edited)',
			quantity: null,
			notes: null,
			categoryId: null,
			storeId: null,
			price: null,
			deadline: null,
			checked: false,
			checkedAt: null,
			sortOrder: 0,
			createdBy: 1,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: '2026-08-20T00:00:00.000Z',
			version: 2,
			_dirty: true
		});
		vi.mocked(apiGet).mockResolvedValue([
			{ id: 8, listId: 1, name: 'Milk', deletedAt: '2026-08-20T00:00:00.000Z', version: 2 }
		]);

		await fetchRecentItems(1);

		expect((await db.items.get(8))?.name).toBe('Milk (edited)');
	});

	it('falls back to cached, soft-deleted rows for this list, most-recently-deleted first, when the network fails', async () => {
		const db = getDb()!;
		await db.items.bulkPut([
			{
				id: 8,
				listId: 1,
				name: 'Milk',
				quantity: null,
				notes: null,
				categoryId: null,
				storeId: null,
				price: null,
				deadline: null,
				checked: false,
				checkedAt: null,
				sortOrder: 0,
				createdBy: 1,
				createdAt: '2026-08-01T00:00:00.000Z',
				updatedAt: null,
				deletedAt: '2026-08-19T00:00:00.000Z',
				version: 1
			},
			{
				id: 9,
				listId: 1,
				name: 'Bread',
				quantity: null,
				notes: null,
				categoryId: null,
				storeId: null,
				price: null,
				deadline: null,
				checked: false,
				checkedAt: null,
				sortOrder: 0,
				createdBy: 1,
				createdAt: '2026-08-01T00:00:00.000Z',
				updatedAt: null,
				deletedAt: '2026-08-20T00:00:00.000Z',
				version: 1
			},
			{
				id: 10,
				listId: 1,
				name: 'Eggs',
				quantity: null,
				notes: null,
				categoryId: null,
				storeId: null,
				price: null,
				deadline: null,
				checked: false,
				checkedAt: null,
				sortOrder: 0,
				createdBy: 1,
				createdAt: '2026-08-01T00:00:00.000Z',
				updatedAt: null,
				deletedAt: null,
				version: 1
			}
		]);
		vi.mocked(apiGet).mockRejectedValue(new TypeError('network down'));

		const result = await fetchRecentItems(1);

		expect(result.map((item) => item.id)).toEqual([9, 8]);
	});

	it('rethrows an ApiError without falling back to cache', async () => {
		vi.mocked(apiGet).mockRejectedValue(new ApiError(403, 'Forbidden'));

		await expect(fetchRecentItems(1)).rejects.toThrow('Forbidden');
	});
});
