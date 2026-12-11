import { page } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { ItemDto } from '@everylist/shared';
import { setToken, clearToken } from '$lib/api/token';
import { ApiError } from '$lib/api/client';

vi.mock('$app/state', () => ({ page: { params: { id: '1' } } }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/api/lists', () => ({ fetchList: vi.fn() }));
vi.mock('$lib/api/items', () => ({
	fetchRecentItems: vi.fn(),
	restoreItem: vi.fn(),
	purgeItem: vi.fn()
}));

const { fetchList } = await import('$lib/api/lists');
const { fetchRecentItems, restoreItem, purgeItem } = await import('$lib/api/items');
const { goto } = await import('$app/navigation');
const RecentlyDeletedPage = (await import('./+page.svelte')).default;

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
		deletedAt: TS,
		version: 1,
		...overrides
	};
}

describe('Recently Deleted +page.svelte', () => {
	beforeEach(() => {
		setToken('test-token');
		vi.mocked(fetchList).mockResolvedValue(list);
		vi.mocked(fetchRecentItems).mockResolvedValue([]);
		vi.mocked(goto).mockResolvedValue(undefined);
	});

	afterEach(() => {
		vi.clearAllMocks();
		clearToken();
	});

	it('redirects to /login when there is no token', async () => {
		clearToken();

		render(RecentlyDeletedPage);

		await expect.poll(() => vi.mocked(goto).mock.calls.length).toBe(1);
	});

	it('pushes a fresh navigation back to the list when the header back arrow is used normally', async () => {
		render(RecentlyDeletedPage);
		await expect.element(page.getByRole('link', { name: 'Back to list' })).toBeInTheDocument();

		await page.getByRole('link', { name: 'Back to list' }).click();

		await expect.poll(() => vi.mocked(goto).mock.calls.length).toBe(1);
		expect(goto).toHaveBeenCalledWith('/lists/1');
	});

	it('sets the document title to the loading fallback before the list resolves, then to the list recently-deleted title', async () => {
		let resolveFetch!: (value: typeof list) => void;
		vi.mocked(fetchList).mockReturnValue(
			new Promise((resolve) => {
				resolveFetch = resolve;
			})
		);

		render(RecentlyDeletedPage);

		expect(document.title).toBe('Recently Deleted — EveryList');

		resolveFetch(list);

		await expect.poll(() => document.title).toBe('Groceries recently deleted — EveryList');
	});

	it('shows a generic error message when loading fails without an ApiError', async () => {
		vi.mocked(fetchRecentItems).mockRejectedValue(new TypeError('network down'));

		render(RecentlyDeletedPage);

		await expect
			.element(page.getByText('Failed to load recently deleted items.'))
			.toBeInTheDocument();
	});

	it('shows the ApiError message when loading fails', async () => {
		vi.mocked(fetchRecentItems).mockRejectedValue(new ApiError(500, 'Could not load recent'));

		render(RecentlyDeletedPage);

		await expect.element(page.getByText('Could not load recent')).toBeInTheDocument();
	});

	it('shows an empty state when nothing is recently deleted', async () => {
		render(RecentlyDeletedPage);

		await expect.element(page.getByText('Nothing recently deleted.')).toBeInTheDocument();
	});

	it('shows recently deleted items and restores one', async () => {
		vi.mocked(fetchRecentItems).mockResolvedValue([makeItem({ id: 300, name: 'Eggs' })]);
		vi.mocked(restoreItem).mockResolvedValue(makeItem({ id: 300, name: 'Eggs', deletedAt: null }));

		render(RecentlyDeletedPage);
		await expect.element(page.getByText('Eggs')).toBeInTheDocument();

		await page.getByRole('button', { name: 'Restore Eggs to list' }).click();

		expect(restoreItem).toHaveBeenCalledWith(1, 300);
		await expect.element(page.getByText('Nothing recently deleted.')).toBeInTheDocument();
	});

	it('restores an item and opens its editor when Edit is tapped', async () => {
		vi.mocked(fetchRecentItems).mockResolvedValue([makeItem({ id: 300, name: 'Eggs' })]);
		vi.mocked(restoreItem).mockResolvedValue(makeItem({ id: 300, name: 'Eggs', deletedAt: null }));

		render(RecentlyDeletedPage);
		await expect.element(page.getByText('Eggs')).toBeInTheDocument();

		await page.getByRole('button', { name: 'Edit Eggs' }).click();

		expect(restoreItem).toHaveBeenCalledWith(1, 300);
		await expect.poll(() => vi.mocked(goto).mock.calls.length).toBe(1);
		expect(goto).toHaveBeenCalledWith('/lists/1/items/300');
	});

	it('ignores further edit or restore taps while that item is restoring', async () => {
		vi.mocked(fetchRecentItems).mockResolvedValue([makeItem({ id: 300, name: 'Eggs' })]);
		let resolveRestore!: (value: ItemDto) => void;
		vi.mocked(restoreItem).mockReturnValue(
			new Promise((resolve) => {
				resolveRestore = resolve;
			})
		);

		render(RecentlyDeletedPage);
		await expect.element(page.getByText('Eggs')).toBeInTheDocument();

		const edit = page.getByRole('button', { name: 'Edit Eggs' });
		const restore = page.getByRole('button', { name: 'Restore Eggs to list' });
		await edit.click();

		await expect.element(edit).toBeDisabled();
		await expect.element(restore).toBeDisabled();
		edit.element().dispatchEvent(new MouseEvent('click', { bubbles: true }));
		restore.element().dispatchEvent(new MouseEvent('click', { bubbles: true }));

		expect(restoreItem).toHaveBeenCalledTimes(1);
		resolveRestore(makeItem({ id: 300, name: 'Eggs', deletedAt: null }));
		await expect.poll(() => vi.mocked(goto).mock.calls.length).toBe(1);
	});

	it('blocks permanent deletion while that item is restoring for edit', async () => {
		vi.mocked(fetchRecentItems).mockResolvedValue([makeItem({ id: 300, name: 'Eggs' })]);
		let resolveRestore!: (value: ItemDto) => void;
		vi.mocked(restoreItem).mockReturnValue(
			new Promise((resolve) => {
				resolveRestore = resolve;
			})
		);

		render(RecentlyDeletedPage);
		await expect.element(page.getByText('Eggs')).toBeInTheDocument();

		const deleteButton = page.getByRole('button', { name: 'Permanently delete Eggs' });
		await deleteButton.click();
		await expect
			.element(page.getByText('Permanently delete "Eggs"? This can\'t be undone.'))
			.toBeInTheDocument();

		await page.getByRole('button', { name: 'Edit Eggs' }).click();

		await expect.element(deleteButton).toBeDisabled();
		deleteButton.element().dispatchEvent(new MouseEvent('click', { bubbles: true }));
		const confirm = page.getByRole('button', { name: 'Confirm' });
		await expect.element(confirm).toBeDisabled();
		confirm.element().dispatchEvent(new MouseEvent('click', { bubbles: true }));

		expect(purgeItem).not.toHaveBeenCalled();
		resolveRestore(makeItem({ id: 300, name: 'Eggs', deletedAt: null }));
		await expect.poll(() => vi.mocked(goto).mock.calls.length).toBe(1);
	});

	it('blocks edit and restore while that item is being purged', async () => {
		vi.mocked(fetchRecentItems).mockResolvedValue([
			makeItem({ id: 300, name: 'Eggs' }),
			makeItem({ id: 301, name: 'Milk' })
		]);
		let resolvePurge!: () => void;
		vi.mocked(purgeItem).mockReturnValue(
			new Promise((resolve) => {
				resolvePurge = () => resolve(undefined);
			})
		);

		render(RecentlyDeletedPage);
		await expect.element(page.getByText('Eggs')).toBeInTheDocument();

		await page.getByRole('button', { name: 'Permanently delete Eggs' }).click();
		await page.getByRole('button', { name: 'Confirm' }).click();

		const edit = page.getByRole('button', { name: 'Edit Eggs' });
		const restore = page.getByRole('button', { name: 'Restore Eggs to list' });
		const otherDelete = page.getByRole('button', { name: 'Permanently delete Milk' });
		await expect.element(edit).toBeDisabled();
		await expect.element(restore).toBeDisabled();
		await expect.element(otherDelete).toBeDisabled();
		edit.element().dispatchEvent(new MouseEvent('click', { bubbles: true }));
		restore.element().dispatchEvent(new MouseEvent('click', { bubbles: true }));
		otherDelete.element().dispatchEvent(new MouseEvent('click', { bubbles: true }));

		expect(restoreItem).not.toHaveBeenCalled();
		expect(goto).not.toHaveBeenCalled();
		await expect
			.element(page.getByText('Permanently delete "Milk"? This can\'t be undone.'))
			.not.toBeInTheDocument();
		resolvePurge();
		await expect.element(page.getByText('Eggs')).not.toBeInTheDocument();
		await expect.element(page.getByText('Milk')).toBeInTheDocument();
	});

	it('shows the ApiError message and reloads when restoring before edit fails', async () => {
		let resolveReload: (items: ItemDto[]) => void = () => {};
		vi.mocked(fetchRecentItems)
			.mockResolvedValueOnce([makeItem({ id: 300, name: 'Eggs' })])
			.mockImplementationOnce(() => new Promise((resolve) => (resolveReload = resolve)));
		vi.mocked(restoreItem).mockRejectedValue(new ApiError(500, 'Could not restore'));

		render(RecentlyDeletedPage);
		await expect.element(page.getByText('Eggs')).toBeInTheDocument();

		await page.getByRole('button', { name: 'Edit Eggs' }).click();

		await expect.element(page.getByText('Could not restore')).toBeInTheDocument();
		expect(goto).not.toHaveBeenCalled();
		resolveReload([]);
		await expect.element(page.getByText('Could not restore')).toBeInTheDocument();
	});

	it('shows a generic error and reloads when restoring before edit fails without an ApiError', async () => {
		let resolveReload: (items: ItemDto[]) => void = () => {};
		vi.mocked(fetchRecentItems)
			.mockResolvedValueOnce([makeItem({ id: 300, name: 'Eggs' })])
			.mockImplementationOnce(() => new Promise((resolve) => (resolveReload = resolve)));
		vi.mocked(restoreItem).mockRejectedValue(new TypeError('network down'));

		render(RecentlyDeletedPage);
		await expect.element(page.getByText('Eggs')).toBeInTheDocument();

		await page.getByRole('button', { name: 'Edit Eggs' }).click();

		await expect.element(page.getByText('Failed to restore item.')).toBeInTheDocument();
		expect(goto).not.toHaveBeenCalled();
		resolveReload([]);
		await expect.element(page.getByText('Failed to restore item.')).toBeInTheDocument();
	});

	it('filters recently deleted items by name as you type, case-insensitively', async () => {
		vi.mocked(fetchRecentItems).mockResolvedValue([
			makeItem({ id: 300, name: 'Eggs' }),
			makeItem({ id: 301, name: 'Milk' }),
			makeItem({ id: 302, name: 'Eggplant' })
		]);

		render(RecentlyDeletedPage);
		await expect.element(page.getByText('Milk')).toBeInTheDocument();

		await page.getByPlaceholder('Search deleted items…').fill('EGG');

		await expect.element(page.getByText('Eggs')).toBeInTheDocument();
		await expect.element(page.getByText('Eggplant')).toBeInTheDocument();
		await expect.element(page.getByText('Milk')).not.toBeInTheDocument();
	});

	it('shows a no-match message when the search matches nothing', async () => {
		vi.mocked(fetchRecentItems).mockResolvedValue([makeItem({ id: 300, name: 'Eggs' })]);

		render(RecentlyDeletedPage);
		await expect.element(page.getByText('Eggs')).toBeInTheDocument();

		await page.getByPlaceholder('Search deleted items…').fill('zzz');

		await expect.element(page.getByText('No items match "zzz".')).toBeInTheDocument();
	});

	it('reloads the list when restoring an item fails without an ApiError', async () => {
		// restoreRecentItem's catch, like the list-detail page's remove/toggle
		// handlers, sets `error` and then reloads — the reload's `loading =
		// true` collapses the page before the message paints, so what's
		// observable here is the reload itself.
		vi.mocked(fetchRecentItems).mockResolvedValue([makeItem({ id: 300, name: 'Eggs' })]);
		vi.mocked(restoreItem).mockRejectedValue(new TypeError('network down'));

		render(RecentlyDeletedPage);
		await expect.element(page.getByText('Eggs')).toBeInTheDocument();

		await page.getByRole('button', { name: 'Restore Eggs to list' }).click();

		await expect.poll(() => vi.mocked(fetchRecentItems).mock.calls.length).toBe(2);
		await expect.element(page.getByText('Eggs')).toBeInTheDocument();
	});

	it('reloads the list when restoring an item fails with an ApiError', async () => {
		vi.mocked(fetchRecentItems).mockResolvedValue([makeItem({ id: 300, name: 'Eggs' })]);
		vi.mocked(restoreItem).mockRejectedValue(new ApiError(500, 'Could not restore'));

		render(RecentlyDeletedPage);
		await expect.element(page.getByText('Eggs')).toBeInTheDocument();

		await page.getByRole('button', { name: 'Restore Eggs to list' }).click();

		await expect.poll(() => vi.mocked(fetchRecentItems).mock.calls.length).toBe(2);
		await expect.element(page.getByText('Eggs')).toBeInTheDocument();
	});

	it('asks for confirmation before permanently deleting an item, and cancel backs out without purging', async () => {
		vi.mocked(fetchRecentItems).mockResolvedValue([makeItem({ id: 300, name: 'Eggs' })]);

		render(RecentlyDeletedPage);
		await expect.element(page.getByText('Eggs')).toBeInTheDocument();

		await page.getByRole('button', { name: 'Permanently delete Eggs' }).click();
		await expect
			.element(page.getByText('Permanently delete "Eggs"? This can\'t be undone.'))
			.toBeInTheDocument();

		await page.getByRole('button', { name: 'Cancel' }).click();
		expect(purgeItem).not.toHaveBeenCalled();
		await expect
			.element(page.getByText('Permanently delete "Eggs"? This can\'t be undone.'))
			.not.toBeInTheDocument();
		await expect.element(page.getByText('Eggs')).toBeInTheDocument();
	});

	it('permanently deletes an item after confirming, showing a pending state while in flight', async () => {
		vi.mocked(fetchRecentItems).mockResolvedValue([makeItem({ id: 300, name: 'Eggs' })]);
		let resolvePurge!: () => void;
		vi.mocked(purgeItem).mockReturnValue(
			new Promise((resolve) => {
				resolvePurge = () => resolve(undefined);
			})
		);

		render(RecentlyDeletedPage);
		await expect.element(page.getByText('Eggs')).toBeInTheDocument();

		await page.getByRole('button', { name: 'Permanently delete Eggs' }).click();
		await page.getByRole('button', { name: 'Confirm' }).click();

		expect(purgeItem).toHaveBeenCalledWith(1, 300);
		await expect.element(page.getByRole('button', { name: 'Deleting…' })).toBeInTheDocument();

		resolvePurge();
		await expect.element(page.getByText('Nothing recently deleted.')).toBeInTheDocument();
	});

	it('shows an error and keeps the confirm panel open when purging fails', async () => {
		vi.mocked(fetchRecentItems).mockResolvedValue([makeItem({ id: 300, name: 'Eggs' })]);
		vi.mocked(purgeItem).mockRejectedValue(new ApiError(500, 'Could not delete'));

		render(RecentlyDeletedPage);
		await expect.element(page.getByText('Eggs')).toBeInTheDocument();

		await page.getByRole('button', { name: 'Permanently delete Eggs' }).click();
		await page.getByRole('button', { name: 'Confirm' }).click();

		await expect.element(page.getByText('Could not delete')).toBeInTheDocument();
		await expect.element(page.getByText('Eggs', { exact: true })).toBeInTheDocument();
	});

	it('shows a generic error when purging fails without an ApiError', async () => {
		vi.mocked(fetchRecentItems).mockResolvedValue([makeItem({ id: 300, name: 'Eggs' })]);
		vi.mocked(purgeItem).mockRejectedValue(new TypeError('network down'));

		render(RecentlyDeletedPage);
		await expect.element(page.getByText('Eggs')).toBeInTheDocument();

		await page.getByRole('button', { name: 'Permanently delete Eggs' }).click();
		await page.getByRole('button', { name: 'Confirm' }).click();

		await expect.element(page.getByText('Failed to delete item.')).toBeInTheDocument();
	});
});
