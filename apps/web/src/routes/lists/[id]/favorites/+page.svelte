<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import type { FavoriteItemDto, ItemDto, ListDto, StoreDto } from '@everylist/shared';
	import { getToken } from '$lib/api/token';
	import { addFavoriteToList, deleteFavorite, fetchFavorites } from '$lib/api/favorites';
	import { fetchList } from '$lib/api/lists';
	import { fetchItems, updateItem } from '$lib/api/items';
	import { fetchStores } from '$lib/api/stores';
	import { ApiError } from '$lib/api/client';
	import FilterableListScreen from '$lib/components/FilterableListScreen.svelte';
	import Icon from '$lib/components/Icon.svelte';

	const listId = $derived(Number(page.params.id));

	let list = $state<ListDto | null>(null);
	let favorites = $state<FavoriteItemDto[]>([]);
	let items = $state<ItemDto[]>([]);
	let stores = $state<StoreDto[]>([]);
	let loading = $state(true);
	let error = $state<string | null>(null);

	let addingToList = $state<number | null>(null);
	let addedMessage = $state<string | null>(null);

	// An item blocks re-adding only while it's unchecked — a checked-off item
	// has already been "used up", so tapping the favorite again to add a
	// fresh one is allowed.
	const blockingItemNames = $derived(
		new Set(items.filter((item) => !item.checked).map((item) => item.name.trim().toLowerCase()))
	);

	async function loadAll() {
		loading = true;
		try {
			[list, favorites, items, stores] = await Promise.all([
				fetchList(listId),
				fetchFavorites(listId),
				fetchItems(listId),
				fetchStores(listId)
			]);
			error = null;
		} catch (err) {
			error = err instanceof ApiError ? err.message : 'Failed to load favorites.';
		} finally {
			loading = false;
		}
	}

	onMount(() => {
		if (!getToken()) {
			void goto(resolve('/login'));
			return;
		}
		void loadAll();
	});

	// Back always returns to this list — its structural parent — never
	// `history.back()`, which can land on an earlier item edit or submenu.
	async function returnToList() {
		await goto(resolve('/lists/[id]', { id: String(listId) }));
	}

	async function removeFavorite(favorite: FavoriteItemDto) {
		favorites = favorites.filter((current) => current.id !== favorite.id);
		try {
			await deleteFavorite(listId, favorite.id);
		} catch (err) {
			error = err instanceof ApiError ? err.message : 'Failed to delete favorite.';
			void loadAll();
		}
	}

	async function handleAddToList(favorite: FavoriteItemDto) {
		addingToList = favorite.id;
		addedMessage = null;
		// A checked-off item with the same name is already "on the list" — just
		// uncheck it instead of creating a duplicate.
		const checkedMatch = items.find(
			(current) =>
				current.checked && current.name.trim().toLowerCase() === favorite.name.trim().toLowerCase()
		);
		try {
			if (checkedMatch) {
				items = items.map((current) =>
					current.id === checkedMatch.id ? { ...current, checked: false } : current
				);
				await updateItem(listId, checkedMatch.id, { checked: false });
			} else {
				const item = await addFavoriteToList(listId, favorite.id);
				items = [...items.filter((current) => current.id !== item.id), item];
			}
			// `list` is always loaded by the time this button is interactable
			// (loading gates the whole form); the `?? 'the list'` only satisfies
			// the `ListDto | null` return type.
			/* v8 ignore next */
			addedMessage = `Added "${favorite.name}" to ${list?.name ?? 'the list'}.`;
		} catch (err) {
			error = err instanceof ApiError ? err.message : 'Failed to add item to list.';
		} finally {
			addingToList = null;
		}
	}
</script>

<FilterableListScreen
	title={list ? 'Favorites' : undefined}
	subtitle={list?.name}
	htmlTitle={list ? `${list.name} favorites` : 'Favorites'}
	backHref={resolve('/lists/[id]', { id: String(listId) })}
	backLabel="Back to list"
	onBack={returnToList}
	description="Tap an item to add it back to the list."
	{error}
	message={addedMessage}
	{loading}
	items={favorites}
	itemKey={(favorite) => favorite.id}
	searchText={(favorite) => favorite.name}
	searchPlaceholder="Search favorites…"
	emptyMessage="No favorites yet — tap + to add one."
>
	{#snippet actions()}
		<a
			href={resolve('/lists/[id]/favorites/new', { id: String(listId) })}
			aria-label="New favorite"
			class="flex h-9 w-9 shrink-0 items-center justify-center text-primary-700 dark:text-primary-400"
		>
			<Icon name="plus" class="h-6 w-6" />
		</a>
	{/snippet}

	{#snippet row(favorite: FavoriteItemDto)}
		{@const onList = blockingItemNames.has(favorite.name.trim().toLowerCase())}
		<div class="flex items-center gap-2">
			<button
				type="button"
				aria-label={`Add ${favorite.name} to list`}
				class="flex min-w-0 flex-1 items-center gap-2 text-left disabled:opacity-50"
				disabled={onList || addingToList === favorite.id}
				onclick={() => handleAddToList(favorite)}
			>
				{#if onList}
					<span title="Already on this list">
						<Icon name="checkCircle" class="h-4 w-4 shrink-0 text-gray-400 dark:text-gray-500" />
					</span>
				{/if}
				<div class="flex min-w-0 flex-col">
					<div class="flex min-w-0 items-center gap-1">
						<span class="wrap-anywhere">{favorite.name}</span>
						{#if favorite.defaultQuantity}
							<span class="text-gray-600 dark:text-gray-400"
								>(<span class="font-mono tabular-nums">{favorite.defaultQuantity}</span>)</span
							>
						{/if}
					</div>
					{#if favorite.storeId}
						{@const favoriteStore = stores.find((store) => store.id === favorite.storeId)}
						{#if favoriteStore}
							<span class="text-xs" style:color={favoriteStore.color}>{favoriteStore.name}</span>
						{/if}
					{/if}
				</div>
			</button>
			<div class="ml-auto flex items-center gap-1">
				<a
					href={resolve('/lists/[id]/favorites/[favoriteId]', {
						id: String(listId),
						favoriteId: String(favorite.id)
					})}
					aria-label={`Edit ${favorite.name}`}
					class="flex h-11 w-11 shrink-0 items-center justify-center text-primary-600 dark:text-primary-400"
				>
					<Icon name="pencil" class="h-5 w-5" />
				</a>
				<button
					type="button"
					aria-label={`Remove ${favorite.name} from favorites`}
					class="flex h-11 w-11 shrink-0 items-center justify-center text-gray-400 hover:text-red-600 dark:hover:text-red-400"
					onclick={() => removeFavorite(favorite)}
				>
					<Icon name="delete" class="h-5 w-5" />
				</button>
			</div>
		</div>
	{/snippet}
</FilterableListScreen>
