import { page } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { AfterNavigate, BeforeNavigate } from '@sveltejs/kit';
import type { CategoryDto, FavoriteItemDto, ItemDto, ListDto, StoreDto } from '@everylist/shared';
import { setToken, clearToken } from '$lib/api/token';
import { ApiError } from '$lib/api/client';

const beforeNavigateHandlers: Array<(navigation: BeforeNavigate) => void> = [];
const afterNavigateHandlers: Array<(navigation: AfterNavigate) => void> = [];

// Only `params` is reactive ($state, plain strings only) — needed so a test can simulate
// SvelteKit reusing this mounted component for a same-route navigation to a different item
// (see the reactive reload-on-itemId-change effect in +page.svelte). `url` stays a plain,
// reassignable field: wrapping a `URL` instance itself in `$state`'s deep proxy broke it badly
// enough to hang the whole test run, so this file compiles with rune support (see vite.config.ts's
// `src/**/*.svelte.{test,spec}.{ts,js}` pattern) but only `params` opts into it.
const pageParams = $state({ id: '1', itemId: '100' });
const pageMock: {
	readonly params: { id: string; itemId: string };
	url: URL;
	state: Record<string, unknown>;
} = {
	get params() {
		return pageParams;
	},
	url: new URL('https://everylist.example/lists/1/items/100'),
	state: {}
};
vi.mock('$app/state', () => ({ page: pageMock }));
vi.mock('$app/navigation', () => ({
	goto: vi.fn(),
	replaceState: vi.fn(),
	beforeNavigate: (handler: (navigation: BeforeNavigate) => void) => {
		beforeNavigateHandlers.push(handler);
	},
	afterNavigate: (handler: (navigation: AfterNavigate) => void) => {
		afterNavigateHandlers.push(handler);
	}
}));
vi.mock('$lib/api/lists', () => ({ fetchList: vi.fn(), fetchLists: vi.fn() }));
vi.mock('$lib/api/categories', () => ({ fetchCategories: vi.fn() }));
vi.mock('$lib/api/items', () => ({
	fetchItems: vi.fn(),
	updateItem: vi.fn(),
	moveItemToList: vi.fn()
}));
vi.mock('$lib/api/stores', () => ({ fetchStores: vi.fn() }));
vi.mock('$lib/api/favorites', () => ({
	fetchFavorites: vi.fn(),
	createFavorite: vi.fn(),
	deleteFavorite: vi.fn()
}));
vi.mock('$lib/offline/db', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/offline/db')>();
	return { ...actual, getDb: vi.fn(actual.getDb) };
});
vi.mock('$lib/notifications/sync', () => ({
	getDeadlineNotificationsPreference: vi.fn().mockReturnValue(false),
	resyncDeadlineNotifications: vi.fn().mockResolvedValue(undefined)
}));

const { fetchList, fetchLists } = await import('$lib/api/lists');
const { fetchCategories } = await import('$lib/api/categories');
const { fetchItems, updateItem, moveItemToList } = await import('$lib/api/items');
const { fetchStores } = await import('$lib/api/stores');
const { fetchFavorites, createFavorite, deleteFavorite } = await import('$lib/api/favorites');
const { goto, replaceState } = await import('$app/navigation');
const { getDb, resetDbForTesting } = await import('$lib/offline/db');
const { getDeadlineNotificationsPreference, resyncDeadlineNotifications } =
	await import('$lib/notifications/sync');
const { setServerUnavailableForTesting, resetConnectivityForTesting } =
	await import('$lib/offline/connectivity.svelte');
const ItemDetailPage = (await import('./+page.svelte')).default;

const TS = '2026-08-01T00:00:00.000Z';

const list = {
	id: 1,
	name: 'Groceries',
	color: '#3b82f6',
	icon: null,
	ownerId: 1,
	folderId: null,
	badgeExcluded: false,
	passcodeHash: null,
	archived: false,
	itemCount: 0,
	createdAt: TS,
	updatedAt: null,
	version: 1
};

const produce: CategoryDto = {
	id: 10,
	listId: null,
	name: 'Produce',
	icon: 'apple',
	sortOrder: 0,
	isDefault: true,
	createdAt: TS,
	updatedAt: null,
	deletedAt: null,
	version: 1
};

const otherOwnedList: ListDto = { ...list, id: 2, name: 'Camping', role: 'owner' };
const viewerOnlyList: ListDto = { ...list, id: 3, name: 'Shared Read-Only', role: 'viewer' };

const corner: StoreDto = {
	id: 20,
	name: 'Corner Shop',
	color: '#3b82f6',
	createdBy: 1,
	createdAt: TS,
	updatedAt: null,
	deletedAt: null,
	version: 1
};

function makeFavorite(
	overrides: Partial<FavoriteItemDto> & Pick<FavoriteItemDto, 'id' | 'name'>
): FavoriteItemDto {
	return {
		listId: 1,
		userId: 1,
		defaultCategoryId: null,
		defaultQuantity: null,
		storeId: null,
		notes: null,
		price: null,
		createdAt: TS,
		updatedAt: null,
		deletedAt: null,
		version: 1,
		...overrides
	};
}

function makeAfterNavigate(
	from: string | null,
	options: { type?: AfterNavigate['type']; to?: string } = {}
): AfterNavigate {
	const to = options.to ?? 'https://everylist.example/lists/1/items/100';
	return {
		from: from ? { url: new URL(from, 'https://everylist.example') } : null,
		to: { url: new URL(to) },
		type: options.type ?? 'link',
		delta: options.type === 'popstate' ? -1 : null
	} as unknown as AfterNavigate;
}

function makeNavigation(to: string | null): BeforeNavigate {
	return {
		from: null,
		to: to ? { url: new URL(to, 'http://localhost') } : null,
		type: 'link',
		willUnload: false,
		complete: Promise.resolve(),
		cancel: vi.fn()
	} as unknown as BeforeNavigate;
}

function makeItem(overrides: Partial<ItemDto> & Pick<ItemDto, 'id' | 'name'>): ItemDto {
	return {
		listId: 1,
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
		createdAt: TS,
		updatedAt: null,
		deletedAt: null,
		version: 1,
		...overrides
	};
}

describe('Item detail +page.svelte', () => {
	beforeEach(() => {
		pageParams.id = '1';
		pageParams.itemId = '100';
		pageMock.url = new URL('https://everylist.example/lists/1/items/100');
		pageMock.state = {};
		setToken('test-token');
		vi.mocked(fetchList).mockResolvedValue(list);
		vi.mocked(fetchLists).mockResolvedValue([list]);
		vi.mocked(fetchCategories).mockResolvedValue([produce]);
		vi.mocked(fetchStores).mockResolvedValue([]);
		vi.mocked(fetchItems).mockResolvedValue([]);
		vi.mocked(fetchFavorites).mockResolvedValue([]);
		vi.mocked(goto).mockResolvedValue(undefined);
		vi.mocked(getDeadlineNotificationsPreference).mockReturnValue(false);
		vi.mocked(resyncDeadlineNotifications).mockResolvedValue(undefined);
		beforeNavigateHandlers.length = 0;
		afterNavigateHandlers.length = 0;
	});

	afterEach(async () => {
		vi.clearAllMocks();
		clearToken();
		await resetDbForTesting();
		resetConnectivityForTesting();
	});

	it('redirects to /login when there is no token', async () => {
		clearToken();

		render(ItemDetailPage);

		await expect.poll(() => vi.mocked(goto).mock.calls.length).toBe(1);
	});

	it('sets the document title to the loading fallback before the item resolves, then to the item name', async () => {
		let resolveFetch!: (value: ItemDto[]) => void;
		vi.mocked(fetchItems).mockReturnValue(
			new Promise((resolve) => {
				resolveFetch = resolve;
			})
		);

		render(ItemDetailPage);

		expect(document.title).toBe('Item — EveryList');

		resolveFetch([makeItem({ id: 100, name: 'Bananas' })]);

		await expect.poll(() => document.title).toBe('Bananas — EveryList');
	});

	it('reads the item from the offline cache when present, without a network fetch', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas', quantity: '2' }));

		render(ItemDetailPage);

		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');
		expect(fetchItems).not.toHaveBeenCalled();
	});

	it('falls back to fetching the full item list when the item is not cached', async () => {
		vi.mocked(fetchItems).mockResolvedValue([makeItem({ id: 100, name: 'Bananas' })]);

		render(ItemDetailPage);

		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');
		expect(fetchItems).toHaveBeenCalledWith(1);
	});

	it('falls back to fetching the full item list when no offline database is available', async () => {
		vi.mocked(getDb).mockReturnValueOnce(null);
		vi.mocked(fetchItems).mockResolvedValue([makeItem({ id: 100, name: 'Bananas' })]);

		render(ItemDetailPage);

		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');
		expect(fetchItems).toHaveBeenCalledWith(1);
	});

	it('reloads the item when the route navigates to a different item without remounting', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		await db.items.put(makeItem({ id: 200, name: 'Apples' }));

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		// SvelteKit reuses this mounted component for a same-route navigation to a different item
		// (e.g. +layout.svelte's onTap/onReschedule) rather than remounting it.
		pageParams.itemId = '200';

		await expect.element(page.getByLabelText('Name')).toHaveValue('Apples');
	});

	it('discards a stale response from a superseded item load instead of overwriting the current one', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		await db.items.put(makeItem({ id: 200, name: 'Apples' }));

		// fetchList is part of every load's Promise.all — holding its first call open simulates a
		// slow response for item 100's load, which the item-200 navigation below then supersedes.
		let resolveFirstFetchList!: (value: ListDto) => void;
		vi.mocked(fetchList).mockReturnValueOnce(
			new Promise((resolve) => {
				resolveFirstFetchList = resolve;
			})
		);

		render(ItemDetailPage);
		await expect.poll(() => vi.mocked(fetchList).mock.calls.length).toBe(1);

		pageParams.itemId = '200';
		// The second (item-200) load's own fetchList call resolves immediately (the default mock),
		// so it completes and renders well before the first, now-stale one is let through below.
		await expect.element(page.getByLabelText('Name')).toHaveValue('Apples');

		resolveFirstFetchList(list);
		await Promise.resolve();
		await Promise.resolve();

		// Item 100's stale response must not have clobbered item 200's already-rendered data.
		await expect.element(page.getByLabelText('Name')).toHaveValue('Apples');
	});

	it('discards a stale error from a superseded item load instead of clobbering the current one', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		await db.items.put(makeItem({ id: 200, name: 'Apples' }));

		let rejectFirstFetchList!: (reason: unknown) => void;
		vi.mocked(fetchList).mockReturnValueOnce(
			new Promise((_resolve, reject) => {
				rejectFirstFetchList = reject;
			})
		);

		render(ItemDetailPage);
		await expect.poll(() => vi.mocked(fetchList).mock.calls.length).toBe(1);

		pageParams.itemId = '200';
		await expect.element(page.getByLabelText('Name')).toHaveValue('Apples');

		rejectFirstFetchList(new Error('network error'));
		await Promise.resolve();
		await Promise.resolve();

		// Item 100's stale failure must not surface as this page's error, or a request that's still
		// in flight (or already succeeded) would appear to have failed.
		await expect.element(page.getByLabelText('Name')).toHaveValue('Apples');
		expect(page.getByText('Failed to load item.').elements()).toHaveLength(0);
	});

	it('shows "Item not found." when the item exists in neither the cache nor the list', async () => {
		vi.mocked(fetchItems).mockResolvedValue([]);

		render(ItemDetailPage);

		await expect.element(page.getByText('Item not found.')).toBeInTheDocument();
	});

	it('shows a generic error message when loading fails without an ApiError', async () => {
		vi.mocked(fetchList).mockRejectedValue(new TypeError('network down'));

		render(ItemDetailPage);

		await expect.element(page.getByText('Failed to load item.')).toBeInTheDocument();
	});

	it('shows the ApiError message when loading fails', async () => {
		vi.mocked(fetchList).mockRejectedValue(new ApiError(500, 'List not found'));

		render(ItemDetailPage);

		await expect.element(page.getByText('List not found')).toBeInTheDocument();
	});

	it('pre-fills quantity, price, category, store, and notes from the loaded item', async () => {
		const db = getDb()!;
		await db.items.put(
			makeItem({
				id: 100,
				name: 'Bananas',
				quantity: '2',
				price: 399,
				categoryId: 10,
				storeId: 20,
				notes: 'Organic if available'
			})
		);
		vi.mocked(fetchStores).mockResolvedValue([corner]);

		render(ItemDetailPage);

		await expect.element(page.getByLabelText('Quantity (optional)')).toHaveValue('2');
		await expect.element(page.getByLabelText('Price (optional)')).toHaveValue('3.99');
		await expect
			.element(page.getByLabelText('Notes (optional)'))
			.toHaveValue('Organic if available');
	});

	it('saves all fields via a single updateItem call, then navigates back to the list', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(fetchStores).mockResolvedValue([corner]);
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await page.getByLabelText('Name').fill('Ripe Bananas');
		await page.getByLabelText('Quantity (optional)').fill('3');
		await page.getByLabelText('Price (optional)').fill('4.50');
		await page.getByLabelText('Notes (optional)').fill('Yellow, not green');
		await page.getByRole('button', { name: 'Save' }).click();

		expect(updateItem).toHaveBeenCalledWith(1, 100, {
			name: 'Ripe Bananas',
			quantity: '3',
			notes: 'Yellow, not green',
			price: 450,
			categoryId: null,
			storeId: null,
			deadline: null
		});
		await expect.poll(() => vi.mocked(goto).mock.calls.length).toBe(1);
		expect(vi.mocked(goto).mock.calls[0]?.[0]).toBe('/lists/1');
		expect(vi.mocked(goto).mock.calls[0]?.[1]).toEqual({ replaceState: true });
	});

	it('records the list origin on the edit entry and pops it on Save', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(updateItem).mockResolvedValue(undefined);
		const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');
		afterNavigateHandlers.at(-1)!(makeAfterNavigate('https://everylist.example/lists/1'));
		expect(replaceState).toHaveBeenCalledWith(expect.any(URL), { fromListId: 1 });

		await page.getByLabelText('Name').fill('Ripe Bananas');
		await page.getByRole('button', { name: 'Save' }).click();

		await expect.poll(() => backSpy.mock.calls.length).toBe(1);
		expect(goto).not.toHaveBeenCalled();
		backSpy.mockRestore();
	});

	it('pops the edit entry on the Back arrow when the list was the entry behind it', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');
		afterNavigateHandlers.at(-1)!(makeAfterNavigate('https://everylist.example/lists/1'));

		await page.getByRole('link', { name: 'Back to list' }).click();

		expect(backSpy).toHaveBeenCalledTimes(1);
		expect(goto).not.toHaveBeenCalled();
		backSpy.mockRestore();
	});

	it('replaces the edit entry on Back after a cold reload (no previous entry)', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');
		afterNavigateHandlers.at(-1)!(makeAfterNavigate(null, { type: 'enter' }));

		await page.getByRole('link', { name: 'Back to list' }).click();

		expect(backSpy).not.toHaveBeenCalled();
		await expect.poll(() => vi.mocked(goto).mock.calls.length).toBe(1);
		expect(vi.mocked(goto).mock.calls[0]?.[0]).toBe('/lists/1');
		expect(vi.mocked(goto).mock.calls[0]?.[1]).toEqual({ replaceState: true });
		backSpy.mockRestore();
	});

	it('replaces the edit entry when arrived from a screen other than the list', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');
		afterNavigateHandlers.at(-1)!(
			makeAfterNavigate('https://everylist.example/lists/1/recently-deleted')
		);
		expect(replaceState).toHaveBeenCalledWith(expect.any(URL), { fromListId: null });

		await page.getByRole('link', { name: 'Back to list' }).click();

		expect(backSpy).not.toHaveBeenCalled();
		await expect.poll(() => vi.mocked(goto).mock.calls.length).toBe(1);
		expect(vi.mocked(goto).mock.calls[0]?.[1]).toEqual({ replaceState: true });
		backSpy.mockRestore();
	});

	it('treats a link navigation with no previous entry as not from the list', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');
		afterNavigateHandlers.at(-1)!(makeAfterNavigate(null));
		expect(replaceState).toHaveBeenCalledWith(expect.any(URL), { fromListId: null });

		await page.getByRole('link', { name: 'Back to list' }).click();

		expect(backSpy).not.toHaveBeenCalled();
		expect(goto).toHaveBeenCalledWith('/lists/1', { replaceState: true });
		backSpy.mockRestore();
	});

	it('reads the recorded origin back on a popstate traversal instead of the screen just left', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});
		pageMock.state = { fromListId: 1 };

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');
		afterNavigateHandlers.at(-1)!(
			makeAfterNavigate('https://everylist.example/lists/2', { type: 'popstate' })
		);

		await page.getByRole('link', { name: 'Back to list' }).click();

		expect(backSpy).toHaveBeenCalledTimes(1);
		expect(goto).not.toHaveBeenCalled();
		backSpy.mockRestore();
	});

	it('keeps the recorded origin across a same-route search-param replacement', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});
		pageMock.state = { fromListId: 1 };
		vi.mocked(replaceState).mockClear();

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');
		afterNavigateHandlers.at(-1)!(
			makeAfterNavigate('https://everylist.example/lists/1/items/100', {
				type: 'goto',
				to: 'https://everylist.example/lists/1/items/100?reschedule=1'
			})
		);
		expect(replaceState).not.toHaveBeenCalled();

		await page.getByRole('link', { name: 'Back to list' }).click();

		expect(backSpy).toHaveBeenCalledTimes(1);
		expect(goto).not.toHaveBeenCalled();
		backSpy.mockRestore();
	});

	it('does not treat a pushed same-item duplicate entry as opened from the list', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');
		afterNavigateHandlers.at(-1)!(makeAfterNavigate('https://everylist.example/lists/1'));
		vi.mocked(goto).mockClear();
		pageMock.state = {};
		afterNavigateHandlers.at(-1)!(
			makeAfterNavigate('https://everylist.example/lists/1/items/100', {
				type: 'goto',
				to: 'https://everylist.example/lists/1/items/100?reschedule=1'
			})
		);

		await page.getByRole('link', { name: 'Back to list' }).click();

		expect(backSpy).not.toHaveBeenCalled();
		await expect.poll(() => vi.mocked(goto).mock.calls.length).toBe(1);
		expect(vi.mocked(goto).mock.calls[0]?.[1]).toEqual({ replaceState: true });
		backSpy.mockRestore();
	});

	it('does not resync native deadline notifications on save when the preference is off', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');
		await page.getByRole('button', { name: 'Save' }).click();

		await expect.poll(() => vi.mocked(goto).mock.calls.length).toBe(1);
		expect(resyncDeadlineNotifications).not.toHaveBeenCalled();
	});

	it('resyncs native deadline notifications after a successful save when the preference is on', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(updateItem).mockResolvedValue(undefined);
		vi.mocked(getDeadlineNotificationsPreference).mockReturnValue(true);

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');
		await page.getByRole('button', { name: 'Save' }).click();

		await expect.poll(() => vi.mocked(goto).mock.calls.length).toBe(1);
		expect(resyncDeadlineNotifications).toHaveBeenCalledTimes(1);
	});

	it('clears quantity, price, and notes back to null when submitted empty', async () => {
		const db = getDb()!;
		await db.items.put(
			makeItem({ id: 100, name: 'Bananas', quantity: '2', price: 399, notes: 'old note' })
		);
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Quantity (optional)')).toHaveValue('2');

		await page.getByLabelText('Quantity (optional)').clear();
		await page.getByLabelText('Price (optional)').clear();
		await page.getByLabelText('Notes (optional)').clear();
		await page.getByRole('button', { name: 'Save' }).click();

		expect(updateItem).toHaveBeenCalledWith(1, 100, {
			name: 'Bananas',
			quantity: null,
			notes: null,
			price: null,
			categoryId: null,
			storeId: null,
			deadline: null
		});
	});

	it('hides the deadline fields when the list does not have deadlines enabled', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas', deadline: '2026-09-11' }));

		render(ItemDetailPage);

		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');
		await expect.element(page.getByLabelText('Required by (optional)')).not.toBeInTheDocument();
	});

	it('shows the time input only once a deadline date is set', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(fetchList).mockResolvedValue({ ...list, useDeadline: true });

		render(ItemDetailPage);

		const dateInput = page.getByLabelText('Required by (optional)');
		await expect.element(dateInput).toHaveValue('');
		await expect.element(page.getByLabelText('Time (optional)')).not.toBeInTheDocument();

		await dateInput.fill('2026-09-11');
		const timeInput = page.getByLabelText('Time (optional)');
		await expect.element(timeInput).toBeInTheDocument();

		// Typing a time writes it back into the draft, and saving must combine
		// it with the date into the API's single 'YYYY-MM-DDTHH:mm' string.
		await timeInput.fill('08:15');
		await page.getByRole('button', { name: 'Save' }).click();
		expect(updateItem).toHaveBeenCalledWith(
			1,
			100,
			expect.objectContaining({ deadline: '2026-09-11T08:15' })
		);
	});

	it('pre-fills a datetime deadline from the item and saves it back unchanged', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas', deadline: '2026-09-11T17:30' }));
		vi.mocked(fetchList).mockResolvedValue({ ...list, useDeadline: true });
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);

		await expect.element(page.getByLabelText('Required by (optional)')).toHaveValue('2026-09-11');
		await expect.element(page.getByLabelText('Time (optional)')).toHaveValue('17:30');

		await page.getByRole('button', { name: 'Save' }).click();

		expect(updateItem).toHaveBeenCalledWith(
			1,
			100,
			expect.objectContaining({ deadline: '2026-09-11T17:30' })
		);
	});

	it('saves a date-only deadline without a time part', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(fetchList).mockResolvedValue({ ...list, useDeadline: true });
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		await page.getByLabelText('Required by (optional)').fill('2026-09-11');
		await page.getByRole('button', { name: 'Save' }).click();

		expect(updateItem).toHaveBeenCalledWith(
			1,
			100,
			expect.objectContaining({ deadline: '2026-09-11' })
		);
	});

	it('only offers the repeat editor once a date is set', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bins' }));
		vi.mocked(fetchList).mockResolvedValue({ ...list, useDeadline: true });

		render(ItemDetailPage);

		const repeat = page.getByRole('checkbox', { name: 'Repeat', exact: true });
		await expect.element(repeat).not.toBeInTheDocument();
		await page.getByLabelText('Required by (optional)').fill('2026-09-11');
		await expect.element(repeat).toBeInTheDocument();
	});

	it('saves a repeat rule and snaps the deadline onto its grid', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bins' }));
		vi.mocked(fetchList).mockResolvedValue({ ...list, useDeadline: true });
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		// 2026-09-10 is a Thursday; the rule below is Mondays only, so the deadline moves to Sep 14.
		await page.getByLabelText('Required by (optional)').fill('2026-09-10');
		await page.getByRole('checkbox', { name: 'Repeat', exact: true }).click();
		await page.getByRole('button', { name: 'Monday' }).click();
		await page.getByRole('button', { name: 'Thursday' }).click();
		await page.getByRole('button', { name: 'Save' }).click();

		expect(updateItem).toHaveBeenCalledWith(
			1,
			100,
			expect.objectContaining({
				deadline: '2026-09-14',
				recurrence: expect.objectContaining({
					unit: 'week',
					weekdays: [1],
					startDate: '2026-09-10'
				})
			})
		);
	});

	it('keeps the time of day on a repeating deadline', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bins' }));
		vi.mocked(fetchList).mockResolvedValue({ ...list, useDeadline: true });
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		await page.getByLabelText('Required by (optional)').fill('2026-09-11');
		await page.getByLabelText('Time (optional)').fill('07:45');
		await page.getByRole('checkbox', { name: 'Repeat', exact: true }).click();
		await page.getByRole('button', { name: 'Save' }).click();

		expect(updateItem).toHaveBeenCalledWith(
			1,
			100,
			expect.objectContaining({ deadline: '2026-09-11T07:45' })
		);
	});

	it('pre-fills an existing repeat rule and does not resend it when unchanged', async () => {
		const db = getDb()!;
		await db.items.put(
			makeItem({
				id: 100,
				name: 'Bins',
				deadline: '2026-09-11',
				recurrence: {
					id: 7,
					occurrence: 3,
					interval: 2,
					unit: 'week',
					weekdays: [5],
					monthly: null,
					startDate: '2026-08-28',
					end: { type: 'never' }
				}
			})
		);
		vi.mocked(fetchList).mockResolvedValue({ ...list, useDeadline: true });
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Repeat every')).toHaveValue(2);
		await page.getByRole('button', { name: 'Save' }).click();

		const [, , body] = vi.mocked(updateItem).mock.calls[0]!;
		expect(body).not.toHaveProperty('recurrence');
	});

	it('sends null to stop repeating', async () => {
		const db = getDb()!;
		await db.items.put(
			makeItem({
				id: 100,
				name: 'Bins',
				deadline: '2026-09-11',
				recurrence: {
					id: 7,
					occurrence: 1,
					interval: 1,
					unit: 'day',
					weekdays: [],
					monthly: null,
					startDate: '2026-09-11',
					end: { type: 'never' }
				}
			})
		);
		vi.mocked(fetchList).mockResolvedValue({ ...list, useDeadline: true });
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		await page.getByRole('checkbox', { name: 'Repeat', exact: true }).click();
		await page.getByRole('button', { name: 'Save' }).click();

		expect(updateItem).toHaveBeenCalledWith(
			1,
			100,
			expect.objectContaining({ deadline: '2026-09-11', recurrence: null })
		);
	});

	it('drops the repeat when the date is cleared', async () => {
		const db = getDb()!;
		await db.items.put(
			makeItem({
				id: 100,
				name: 'Bins',
				deadline: '2026-09-11',
				recurrence: {
					id: 7,
					occurrence: 1,
					interval: 1,
					unit: 'day',
					weekdays: [],
					monthly: null,
					startDate: '2026-09-11',
					end: { type: 'never' }
				}
			})
		);
		vi.mocked(fetchList).mockResolvedValue({ ...list, useDeadline: true });
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		await page.getByLabelText('Required by (optional)').fill('');
		await page.getByRole('button', { name: 'Save' }).click();

		expect(updateItem).toHaveBeenCalledWith(
			1,
			100,
			expect.objectContaining({ deadline: null, recurrence: null })
		);
	});

	it('declines to save an invalid repeat rule, showing the message once', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bins', deadline: '2026-09-11' }));
		vi.mocked(fetchList).mockResolvedValue({ ...list, useDeadline: true });

		render(ItemDetailPage);
		await page.getByRole('checkbox', { name: 'Repeat', exact: true }).click();
		await page.getByLabelText('Ends').selectOptions('on');
		await page.getByLabelText('End date').fill('2026-09-01');
		await page.getByRole('button', { name: 'Save' }).click();

		// Only the editor's own inline alert — Save adds no second copy.
		await expect
			.element(page.getByText('The end date cannot be before the start date'))
			.toBeInTheDocument();
		expect(updateItem).not.toHaveBeenCalled();
	});

	it('does not move an off-grid deadline when only an unrelated field changes', async () => {
		const db = getDb()!;
		// Mondays only, but the deadline was rescheduled to a Thursday (2026-09-10) on purpose.
		await db.items.put(
			makeItem({
				id: 100,
				name: 'Bins',
				deadline: '2026-09-10',
				recurrence: {
					id: 7,
					occurrence: 2,
					interval: 1,
					unit: 'week',
					weekdays: [1],
					monthly: null,
					startDate: '2026-09-07',
					end: { type: 'never' }
				}
			})
		);
		vi.mocked(fetchList).mockResolvedValue({ ...list, useDeadline: true });
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		await page.getByLabelText('Notes (optional)').fill('Blue bin too');
		await page.getByRole('button', { name: 'Save' }).click();

		const [, , body] = vi.mocked(updateItem).mock.calls[0]!;
		expect(body).toMatchObject({ deadline: '2026-09-10', notes: 'Blue bin too' });
		expect(body).not.toHaveProperty('recurrence');
	});

	it('does snap the deadline once the rule itself is edited', async () => {
		const db = getDb()!;
		await db.items.put(
			makeItem({
				id: 100,
				name: 'Bins',
				deadline: '2026-09-10',
				recurrence: {
					id: 7,
					occurrence: 2,
					interval: 1,
					unit: 'week',
					weekdays: [1],
					monthly: null,
					startDate: '2026-09-07',
					end: { type: 'never' }
				}
			})
		);
		vi.mocked(fetchList).mockResolvedValue({ ...list, useDeadline: true });
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		await page.getByLabelText('Repeat every').fill('2');
		await page.getByRole('button', { name: 'Save' }).click();

		expect(updateItem).toHaveBeenCalledWith(
			1,
			100,
			expect.objectContaining({
				// Every 2 weeks from the week of Sep 7: the week of Sep 14 is skipped.
				deadline: '2026-09-21',
				recurrence: expect.objectContaining({ interval: 2 })
			})
		);
	});

	it('clears the time when the deadline date is cleared, and saves null', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas', deadline: '2026-09-11T17:30' }));
		vi.mocked(fetchList).mockResolvedValue({ ...list, useDeadline: true });
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Time (optional)')).toHaveValue('17:30');

		await page.getByLabelText('Required by (optional)').fill('');
		await expect.element(page.getByLabelText('Time (optional)')).not.toBeInTheDocument();

		await page.getByRole('button', { name: 'Save' }).click();
		expect(updateItem).toHaveBeenCalledWith(1, 100, expect.objectContaining({ deadline: null }));
	});

	it('opens the reschedule overlay when reached via ?reschedule=1', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas', deadline: '2026-09-11T17:30' }));
		pageMock.url = new URL('https://everylist.example/lists/1/items/100?reschedule=1');

		render(ItemDetailPage);

		await expect.element(page.getByText('Reschedule')).toBeInTheDocument();
	});

	it('reschedules the item for this list/item id via the overlay', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas', deadline: '2026-09-11T17:30' }));
		pageMock.url = new URL('https://everylist.example/lists/1/items/100?reschedule=1');
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		await page.getByRole('button', { name: /Tomorrow/ }).click();

		expect(updateItem).toHaveBeenCalledWith(1, 100, {
			deadline: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T17:30$/)
		});
	});

	it('feeds the rescheduled deadline back into the form, so a later Save does not revert it', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas', deadline: '2026-09-11T17:30' }));
		pageMock.url = new URL('https://everylist.example/lists/1/items/100?reschedule=1');
		vi.mocked(fetchList).mockResolvedValue({ ...list, useDeadline: true });
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		await page.getByRole('button', { name: /Tomorrow/ }).click();
		await expect.element(page.getByText('Reschedule')).not.toBeInTheDocument();

		const [, , rescheduleBody] = vi.mocked(updateItem).mock.calls[0];
		const newDeadline = (rescheduleBody as { deadline: string }).deadline;
		await expect.element(page.getByLabelText('Time (optional)')).toHaveValue(newDeadline.slice(11));

		await page.getByRole('button', { name: 'Save' }).click();

		expect(updateItem).toHaveBeenCalledWith(
			1,
			100,
			expect.objectContaining({ deadline: newDeadline })
		);
	});

	it('does not open the reschedule overlay for a plain visit', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas', deadline: '2026-09-11T17:30' }));

		render(ItemDetailPage);

		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');
		expect(page.getByText('Reschedule').elements()).toHaveLength(0);
	});

	it('strips the reschedule query param on close, so it does not reopen on refresh', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas', deadline: '2026-09-11T17:30' }));
		pageMock.url = new URL('https://everylist.example/lists/1/items/100?reschedule=1');

		render(ItemDetailPage);
		await page.getByRole('button', { name: 'Cancel' }).click();

		expect(replaceState).toHaveBeenCalled();
		const [urlArg] = vi.mocked(replaceState).mock.calls[0];
		expect(String(urlArg)).not.toContain('reschedule');
	});

	it('saves via the form submit event, not just the header Save button', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		const nameInput = page.getByLabelText('Name');
		await expect.element(nameInput).toHaveValue('Bananas');

		nameInput
			.element()
			.closest('form')
			?.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));

		await expect.poll(() => vi.mocked(updateItem).mock.calls.length).toBe(1);
	});

	it('saves on Cmd+Enter from within the notes textarea', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		const notesField = page.getByLabelText('Notes (optional)');
		await expect.element(notesField).toBeInTheDocument();

		notesField.element().dispatchEvent(
			new KeyboardEvent('keydown', {
				key: 'Enter',
				metaKey: true,
				bubbles: true,
				cancelable: true
			})
		);

		await expect.poll(() => vi.mocked(updateItem).mock.calls.length).toBe(1);
	});

	it('saves on Ctrl+Enter from within the notes textarea', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		const notesField = page.getByLabelText('Notes (optional)');
		await expect.element(notesField).toBeInTheDocument();

		notesField.element().dispatchEvent(
			new KeyboardEvent('keydown', {
				key: 'Enter',
				ctrlKey: true,
				bubbles: true,
				cancelable: true
			})
		);

		await expect.poll(() => vi.mocked(updateItem).mock.calls.length).toBe(1);
	});

	it('ignores a plain Enter keydown without the Cmd/Ctrl modifier', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));

		render(ItemDetailPage);
		const notesField = page.getByLabelText('Notes (optional)');
		await expect.element(notesField).toBeInTheDocument();

		notesField
			.element()
			.dispatchEvent(
				new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
			);

		expect(updateItem).not.toHaveBeenCalled();
	});

	it('does not save when the name is cleared to only whitespace', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await page.getByLabelText('Name').fill('   ');
		await expect.element(page.getByRole('button', { name: 'Save' })).toBeDisabled();

		// The Save button is disabled in this state, but save() carries its own
		// guard, reachable via a raw 'submit' event and not just a click.
		const form = page.getByLabelText('Name').element().closest('form');
		form?.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));

		expect(updateItem).not.toHaveBeenCalled();
	});

	it('strips a pasted currency symbol from the price so the edit still saves', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await page.getByLabelText('Price (optional)').fill('$4.50');
		await expect.element(page.getByLabelText('Price (optional)')).toHaveValue('4.50');
		await page.getByRole('button', { name: 'Save' }).click();

		expect(updateItem).toHaveBeenCalledWith(1, 100, expect.objectContaining({ price: 450 }));
	});

	it('clears the price to null when the entry has no digits at all', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await page.getByLabelText('Price (optional)').fill('abc');
		await expect.element(page.getByLabelText('Price (optional)')).toHaveValue('');
		await page.getByRole('button', { name: 'Save' }).click();

		expect(updateItem).toHaveBeenCalledWith(1, 100, expect.objectContaining({ price: null }));
	});

	it('clears the price to null instead of blocking the save when only a decimal point remains', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await page.getByLabelText('Price (optional)').fill('.');
		await expect.element(page.getByLabelText('Price (optional)')).toHaveValue('.');
		await page.getByRole('button', { name: 'Save' }).click();

		expect(updateItem).toHaveBeenCalledWith(1, 100, expect.objectContaining({ price: null }));
	});

	it('picks a category via the select', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await page.getByLabelText('Category').selectOptions('10');
		await page.getByRole('button', { name: 'Save' }).click();

		expect(updateItem).toHaveBeenCalledWith(1, 100, expect.objectContaining({ categoryId: 10 }));
	});

	it('clears the category selection back to uncategorized', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas', categoryId: 10 }));
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Category')).toHaveValue('10');

		await page.getByRole('button', { name: 'Close' }).first().click();
		await page.getByRole('button', { name: 'Save' }).click();

		expect(updateItem).toHaveBeenCalledWith(1, 100, expect.objectContaining({ categoryId: null }));
	});

	it('hides the Category field when the list opts out of categories', async () => {
		vi.mocked(fetchList).mockResolvedValue({ ...list, useCategories: false });
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await expect.element(page.getByLabelText('Category')).not.toBeInTheDocument();
	});

	it('hides the Quantity field when the list opts out of quantity', async () => {
		vi.mocked(fetchList).mockResolvedValue({ ...list, useQuantity: false });
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await expect.element(page.getByLabelText('Quantity (optional)')).not.toBeInTheDocument();
		await expect.element(page.getByLabelText('Price (optional)')).toBeInTheDocument();
	});

	it('hides the Price field when the list opts out of price', async () => {
		vi.mocked(fetchList).mockResolvedValue({ ...list, usePrice: false });
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await expect.element(page.getByLabelText('Price (optional)')).not.toBeInTheDocument();
		await expect.element(page.getByLabelText('Quantity (optional)')).toBeInTheDocument();
	});

	it('hides both Quantity and Price fields when the list opts out of both', async () => {
		vi.mocked(fetchList).mockResolvedValue({ ...list, useQuantity: false, usePrice: false });
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await expect.element(page.getByLabelText('Quantity (optional)')).not.toBeInTheDocument();
		await expect.element(page.getByLabelText('Price (optional)')).not.toBeInTheDocument();
	});

	it('hides the Store field when the list opts out of shops, even with stores available', async () => {
		vi.mocked(fetchList).mockResolvedValue({ ...list, useShops: false });
		vi.mocked(fetchStores).mockResolvedValue([corner]);
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await expect.element(page.getByLabelText('Store')).not.toBeInTheDocument();
	});

	it('picks a store via the select', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(fetchStores).mockResolvedValue([corner]);
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await page.getByLabelText('Store').selectOptions('20');
		await page.getByRole('button', { name: 'Save' }).click();

		expect(updateItem).toHaveBeenCalledWith(1, 100, expect.objectContaining({ storeId: 20 }));
	});

	it('clears the store selection back to no store', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas', storeId: 20 }));
		vi.mocked(fetchStores).mockResolvedValue([corner]);
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Store')).toHaveValue('20');

		await page.getByRole('button', { name: 'Close' }).last().click();
		await page.getByRole('button', { name: 'Save' }).click();

		expect(updateItem).toHaveBeenCalledWith(1, 100, expect.objectContaining({ storeId: null }));
	});

	it('shows a generic error message when saving fails without an ApiError', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(updateItem).mockRejectedValue(new TypeError('network down'));

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await page.getByRole('button', { name: 'Save' }).click();

		await expect.element(page.getByText('Failed to save item.')).toBeInTheDocument();
	});

	it('shows the ApiError message when saving fails', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(updateItem).mockRejectedValue(new ApiError(409, 'Item was changed elsewhere'));

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await page.getByRole('button', { name: 'Save' }).click();

		await expect.element(page.getByText('Item was changed elsewhere')).toBeInTheDocument();
	});

	it('adds the item to favorites when the heart button is not yet favorited', async () => {
		const db = getDb()!;
		await db.items.put(
			makeItem({ id: 100, name: 'Bananas', quantity: '2', storeId: 20, notes: 'ripe', price: 150 })
		);
		vi.mocked(fetchStores).mockResolvedValue([corner]);
		vi.mocked(createFavorite).mockResolvedValue(makeFavorite({ id: 1, name: 'Bananas' }));

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		const heartButton = page.getByRole('button', { name: 'Add to favorites' });
		await heartButton.click();

		expect(createFavorite).toHaveBeenCalledWith(1, {
			name: 'Bananas',
			defaultQuantity: '2',
			storeId: 20,
			notes: 'ripe',
			price: 150
		});
		await expect
			.element(page.getByRole('button', { name: 'Remove from favorites' }))
			.toBeInTheDocument();
	});

	it('removes the item from favorites when the heart button is already favorited', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(fetchFavorites).mockResolvedValue([makeFavorite({ id: 5, name: 'Bananas' })]);
		vi.mocked(deleteFavorite).mockResolvedValue(undefined);

		render(ItemDetailPage);
		await expect
			.element(page.getByRole('button', { name: 'Remove from favorites' }))
			.toBeInTheDocument();

		await page.getByRole('button', { name: 'Remove from favorites' }).click();

		expect(deleteFavorite).toHaveBeenCalledWith(1, 5);
		await expect
			.element(page.getByRole('button', { name: 'Add to favorites' }))
			.toBeInTheDocument();
	});

	it('matches an existing favorite by name case-insensitively, ignoring surrounding whitespace', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: '  Bananas  ' }));
		vi.mocked(fetchFavorites).mockResolvedValue([makeFavorite({ id: 5, name: 'bananas' })]);

		render(ItemDetailPage);

		await expect
			.element(page.getByRole('button', { name: 'Remove from favorites' }))
			.toBeInTheDocument();
	});

	it('shows an error message when toggling a favorite fails', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(createFavorite).mockRejectedValue(new ApiError(500, 'Could not save favorite'));

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await page.getByRole('button', { name: 'Add to favorites' }).click();

		await expect.element(page.getByText('Could not save favorite')).toBeInTheDocument();
	});

	it('ignores a second click while a favorite toggle is already in flight', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		let resolveCreate: (favorite: FavoriteItemDto) => void = () => {};
		vi.mocked(createFavorite).mockReturnValue(
			new Promise((resolve) => {
				resolveCreate = resolve;
			})
		);

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		const heartButtonEl = page.getByRole('button', { name: 'Add to favorites' }).element();
		heartButtonEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		heartButtonEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		resolveCreate(makeFavorite({ id: 1, name: 'Bananas' }));

		await expect.poll(() => vi.mocked(createFavorite).mock.calls.length).toBe(1);
	});

	it('shows a generic error message when toggling a favorite fails without an ApiError', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(createFavorite).mockRejectedValue(new TypeError('network down'));

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await page.getByRole('button', { name: 'Add to favorites' }).click();

		await expect.element(page.getByText('Failed to update favorites.')).toBeInTheDocument();
	});

	it('offers only lists the user owns or can edit as move targets, excluding the current list', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(fetchLists).mockResolvedValue([list, otherOwnedList, viewerOnlyList]);

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		const select = page.getByLabelText('Move to list').element() as HTMLSelectElement;
		const optionLabels = Array.from(select.options).map((option) => option.textContent);
		expect(optionLabels).toContain('Camping');
		expect(optionLabels).not.toContain('Shared Read-Only');
		expect(optionLabels).not.toContain('Groceries');
	});

	it('hides the move-to-list control when there is nowhere to move the item', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(fetchLists).mockResolvedValue([list, viewerOnlyList]);

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await expect.element(page.getByLabelText('Move to list')).not.toBeInTheDocument();
	});

	it('moves the item to the chosen list, then navigates there', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(fetchLists).mockResolvedValue([list, otherOwnedList]);
		vi.mocked(moveItemToList).mockResolvedValue(makeItem({ id: 100, name: 'Bananas', listId: 2 }));

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await page.getByLabelText('Move to list').selectOptions('2');
		await page.getByRole('button', { name: 'Move' }).click();

		expect(moveItemToList).toHaveBeenCalledWith(1, 100, 2);
		await expect.poll(() => vi.mocked(goto).mock.calls.length).toBe(1);
		expect(vi.mocked(goto).mock.calls[0]?.[0]).toBe('/lists/2');
		expect(vi.mocked(goto).mock.calls[0]?.[1]).toEqual({ replaceState: true });
	});

	it('clears the chosen destination back to unset, disabling the Move button again', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(fetchLists).mockResolvedValue([list, otherOwnedList]);

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await page.getByLabelText('Move to list').selectOptions('2');
		await expect.element(page.getByRole('button', { name: 'Move' })).not.toBeDisabled();

		await page.getByRole('button', { name: 'Close' }).click();

		await expect.element(page.getByRole('button', { name: 'Move' })).toBeDisabled();
	});

	it('ignores a second click while a move is already in flight', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(fetchLists).mockResolvedValue([list, otherOwnedList]);
		let resolveMove: (item: ItemDto) => void = () => {};
		vi.mocked(moveItemToList).mockReturnValue(
			new Promise((resolve) => {
				resolveMove = resolve;
			})
		);

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');
		await page.getByLabelText('Move to list').selectOptions('2');

		const moveButtonEl = page.getByRole('button', { name: 'Move' }).element();
		moveButtonEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		moveButtonEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		resolveMove(makeItem({ id: 100, name: 'Bananas', listId: 2 }));

		await expect.poll(() => vi.mocked(moveItemToList).mock.calls.length).toBe(1);
	});

	it('shows a generic error message when moving fails without an ApiError', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(fetchLists).mockResolvedValue([list, otherOwnedList]);
		vi.mocked(moveItemToList).mockRejectedValue(new TypeError('network down'));

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await page.getByLabelText('Move to list').selectOptions('2');
		await page.getByRole('button', { name: 'Move' }).click();

		await expect.element(page.getByText('Failed to move item.')).toBeInTheDocument();
	});

	it('disables the Move button until a destination list is chosen', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(fetchLists).mockResolvedValue([list, otherOwnedList]);

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await expect.element(page.getByRole('button', { name: 'Move' })).toBeDisabled();
		await page.getByLabelText('Move to list').selectOptions('2');
		await expect.element(page.getByRole('button', { name: 'Move' })).not.toBeDisabled();
	});

	it('shows the ApiError message when moving fails', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(fetchLists).mockResolvedValue([list, otherOwnedList]);
		vi.mocked(moveItemToList).mockRejectedValue(new ApiError(403, 'No edit access to that list'));

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await page.getByLabelText('Move to list').selectOptions('2');
		await page.getByRole('button', { name: 'Move' }).click();

		await expect.element(page.getByText('No edit access to that list')).toBeInTheDocument();
	});

	it('prompts before discarding an unsaved edit, and keeps the draft on cancel', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');
		await page.getByLabelText('Notes (optional)').fill('Check they are ripe');

		const handler = beforeNavigateHandlers.at(-1)!;
		const navigation = makeNavigation('/lists/1');
		handler(navigation);

		expect(navigation.cancel).toHaveBeenCalled();
		await expect
			.element(page.getByText('You have unsaved changes to this item. Discard them?'))
			.toBeInTheDocument();

		await page.getByRole('button', { name: 'Cancel' }).click();
		await expect
			.element(page.getByLabelText('Notes (optional)'))
			.toHaveValue('Check they are ripe');
		expect(goto).not.toHaveBeenCalled();
	});

	it('navigates away once discarding the edit is confirmed', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');
		await page.getByLabelText('Notes (optional)').fill('Check they are ripe');

		const handler = beforeNavigateHandlers.at(-1)!;
		handler(makeNavigation('/lists/1'));
		await page.getByRole('button', { name: 'Discard' }).click();

		expect(goto).toHaveBeenCalledTimes(1);
	});

	it('does not prompt when leaving after a successful save', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(updateItem).mockResolvedValue(undefined);

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');
		await page.getByLabelText('Notes (optional)').fill('Check they are ripe');
		await page.getByRole('button', { name: 'Save' }).click();

		await expect.poll(() => vi.mocked(goto).mock.calls.length).toBe(1);
		const handler = beforeNavigateHandlers.at(-1)!;
		const navigation = makeNavigation('/lists/1');
		handler(navigation);
		expect(navigation.cancel).not.toHaveBeenCalled();
	});

	it('warns before an actual tab close/refresh only while the item draft is dirty', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		const clean = new Event('beforeunload', { cancelable: true });
		window.dispatchEvent(clean);
		expect(clean.defaultPrevented).toBe(false);

		await page.getByLabelText('Notes (optional)').fill('Check they are ripe');
		const dirty = new Event('beforeunload', { cancelable: true });
		window.dispatchEvent(dirty);
		expect(dirty.defaultPrevented).toBe(true);
	});

	it('disables move-to-list while the server is unavailable', async () => {
		const db = getDb()!;
		await db.items.put(makeItem({ id: 100, name: 'Bananas' }));
		vi.mocked(fetchLists).mockResolvedValue([list, otherOwnedList]);
		setServerUnavailableForTesting(true);

		render(ItemDetailPage);
		await expect.element(page.getByLabelText('Name')).toHaveValue('Bananas');

		await expect.element(page.getByLabelText('Move to list')).toBeDisabled();
		await expect.element(page.getByRole('button', { name: 'Move' })).toBeDisabled();
	});
});
