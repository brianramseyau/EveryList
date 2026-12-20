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

const { apiGet, apiPost, apiPatch, apiDelete, ApiError } = await import('./client');
const { getDb, resetDbForTesting } = await import('$lib/offline/db');
const { createCategory, updateCategory, deleteCategory, fetchCategories, reorderCategories } =
	await import('./categories');

function setOnline(online: boolean) {
	Object.defineProperty(globalThis, 'navigator', {
		value: { onLine: online },
		configurable: true
	});
}

afterEach(async () => {
	vi.clearAllMocks();
	setOnline(true);
	await resetDbForTesting();
});

async function seedCategory(db: ReturnType<typeof getDb>, id: number, sortOrder: number) {
	await db!.categories.put({
		id,
		name: `Category ${id}`,
		icon: 'cookie',
		sortOrder,
		listId: 1,
		isDefault: false,
		createdAt: '2026-08-01T00:00:00.000Z',
		updatedAt: null,
		deletedAt: null,
		version: 1
	});
}

describe('createCategory (Dexie available)', () => {
	it('writes an optimistic row and resolves the server response', async () => {
		vi.mocked(apiPost).mockResolvedValue({ id: 42, name: 'Snacks', icon: 'cookie', version: 1 });

		const result = await createCategory(1, { name: 'Snacks', icon: 'cookie' });

		expect(result).toEqual({ id: 42, name: 'Snacks', icon: 'cookie', version: 1 });
		expect(apiPost).toHaveBeenCalledWith('/api/v1/lists/1/categories', {
			name: 'Snacks',
			icon: 'cookie'
		});
	});
});

describe('updateCategory (Dexie available)', () => {
	it('merges the server response into the cached row on success', async () => {
		const db = getDb()!;
		await db.categories.put({
			id: 9,
			name: 'Produce',
			icon: 'fruit',
			sortOrder: 0,
			listId: 1,
			isDefault: false,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 1
		});
		vi.mocked(apiPatch).mockResolvedValue({ id: 9, name: 'Fruit & Veg', version: 2 });

		await updateCategory(1, 9, { name: 'Fruit & Veg' });

		expect(apiPatch).toHaveBeenCalledWith('/api/v1/lists/1/categories/9', { name: 'Fruit & Veg' });
		const cached = await db.categories.get(9);
		expect(cached?.name).toBe('Fruit & Veg');
		expect(cached?.version).toBe(2);
	});

	it('is a no-op against Dexie when the row was never cached', async () => {
		vi.mocked(apiPatch).mockResolvedValue({ id: 999, version: 1 });
		await expect(updateCategory(1, 999, { name: 'X' })).resolves.toEqual({ id: 999, version: 1 });
	});

	it('skips cache reconciliation when the server response is empty', async () => {
		const db = getDb()!;
		await db.categories.put({
			id: 9,
			name: 'Produce',
			icon: 'fruit',
			sortOrder: 0,
			listId: 1,
			isDefault: false,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 1
		});
		vi.mocked(apiPatch).mockResolvedValue(undefined);

		await expect(updateCategory(1, 9, { name: 'Fruit & Veg' })).resolves.toBeUndefined();

		const cached = await db.categories.get(9);
		expect(cached?.name).toBe('Fruit & Veg');
	});
});

describe('deleteCategory (Dexie available)', () => {
	it('soft-deletes the cached row', async () => {
		const db = getDb()!;
		await db.categories.put({
			id: 9,
			name: 'Produce',
			icon: 'fruit',
			sortOrder: 0,
			listId: 1,
			isDefault: false,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 1
		});
		vi.mocked(apiDelete).mockResolvedValue(undefined);

		await deleteCategory(1, 9);

		expect(apiDelete).toHaveBeenCalledWith('/api/v1/lists/1/categories/9');
		const cached = await db.categories.get(9);
		expect(cached?.deletedAt).not.toBeNull();
	});

	it('is a no-op against Dexie when the row was never cached', async () => {
		vi.mocked(apiDelete).mockResolvedValue(undefined);
		await expect(deleteCategory(1, 999)).resolves.toBeUndefined();
	});
});

describe('fetchCategories (cache hydration)', () => {
	it('caches fetched rows so a later offline edit reads their version', async () => {
		vi.mocked(apiGet).mockResolvedValue([{ id: 9, name: 'Produce', version: 2 }]);

		await fetchCategories(1);

		expect((await getDb()!.categories.get(9))?.version).toBe(2);
	});

	it('does not clobber a row with an unacked local edit during a re-fetch', async () => {
		const db = getDb()!;
		await db.categories.put({
			id: 9,
			name: 'Produce (edited)',
			icon: 'fruit',
			sortOrder: 0,
			listId: 1,
			isDefault: false,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 2,
			_dirty: true
		});
		vi.mocked(apiGet).mockResolvedValue([{ id: 9, name: 'Produce', version: 2 }]);

		await fetchCategories(1);

		expect((await db.categories.get(9))?.name).toBe('Produce (edited)');
	});

	it('falls back to cached rows, sorted by sortOrder, when the network fails', async () => {
		vi.mocked(apiGet).mockResolvedValue([
			{ id: 9, name: 'Produce', listId: 1, sortOrder: 1 },
			{ id: 8, name: 'Dairy', listId: 1, sortOrder: 0 }
		]);
		await fetchCategories(1);
		vi.mocked(apiGet).mockRejectedValue(new TypeError('network down'));

		const result = await fetchCategories(1);

		expect(result.map((category) => category.id)).toEqual([8, 9]);
	});

	it('rethrows instead of falling back when a fresh reconciliation read fails', async () => {
		vi.mocked(apiGet).mockResolvedValue([{ id: 9, name: 'Produce', version: 2 }]);
		await fetchCategories(1);
		vi.mocked(apiGet).mockRejectedValueOnce(new TypeError('network down'));

		await expect(fetchCategories(1, { fresh: true })).rejects.toThrow('network down');
		expect(vi.mocked(apiGet)).toHaveBeenLastCalledWith('/api/v1/lists/1/categories', {
			fresh: true
		});
	});

	it('rethrows an ApiError without falling back to cache', async () => {
		const db = getDb()!;
		await db.categories.put({
			id: 9,
			name: 'Produce',
			icon: 'fruit',
			sortOrder: 0,
			listId: 1,
			isDefault: false,
			createdAt: '2026-08-01T00:00:00.000Z',
			updatedAt: null,
			deletedAt: null,
			version: 1
		});
		vi.mocked(apiGet).mockRejectedValue(new ApiError(403, 'Forbidden'));

		await expect(fetchCategories(1)).rejects.toThrow('Forbidden');
	});
});

describe('reorderCategories (Dexie available)', () => {
	it('applies the new sortOrder optimistically and clears dirty on the server response', async () => {
		const db = getDb();
		await seedCategory(db, 1, 0);
		await seedCategory(db, 2, 1);
		vi.mocked(apiPatch).mockResolvedValue([
			{ id: 2, name: 'Category 2', sortOrder: 0, version: 2 },
			{ id: 1, name: 'Category 1', sortOrder: 1, version: 2 }
		]);

		const result = await reorderCategories(1, [2, 1]);

		expect(apiPatch).toHaveBeenCalledWith('/api/v1/lists/1/categories/reorder', {
			order: [2, 1]
		});
		expect(result).toEqual([
			{ id: 2, name: 'Category 2', sortOrder: 0, version: 2 },
			{ id: 1, name: 'Category 1', sortOrder: 1, version: 2 }
		]);
		expect((await db!.categories.get(2))?._dirty).toBe(false);
		expect((await db!.categories.get(1))?._dirty).toBe(false);
	});

	it('skips an id with no cached local row', async () => {
		const db = getDb();
		await seedCategory(db, 1, 0);
		vi.mocked(apiPatch).mockResolvedValue([{ id: 1, sortOrder: 1, version: 2 }]);

		await reorderCategories(1, [999, 1]);

		expect((await db!.categories.get(1))?.sortOrder).toBe(1);
	});

	it('marks every touched row dirty and queues while offline', async () => {
		const db = getDb();
		await seedCategory(db, 1, 0);
		await seedCategory(db, 2, 1);
		setOnline(false);

		const result = await reorderCategories(1, [2, 1]);

		expect(result).toEqual([
			expect.objectContaining({ id: 2, sortOrder: 0, _dirty: true }),
			expect.objectContaining({ id: 1, sortOrder: 1, _dirty: true })
		]);
		expect((await db!.categories.get(2))?._dirty).toBe(true);
		expect(apiPatch).not.toHaveBeenCalled();
	});
});
