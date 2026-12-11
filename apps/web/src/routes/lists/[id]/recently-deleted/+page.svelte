<script lang="ts">
	import { onMount } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import type { ItemDto, ListDto } from '@everylist/shared';
	import { getToken } from '$lib/api/token';
	import { fetchList } from '$lib/api/lists';
	import { fetchRecentItems, purgeItem, restoreItem } from '$lib/api/items';
	import { ApiError } from '$lib/api/client';
	import FilterableListScreen from '$lib/components/FilterableListScreen.svelte';
	import Icon from '$lib/components/Icon.svelte';

	const listId = $derived(Number(page.params.id));

	let list = $state<ListDto | null>(null);
	let recentItems = $state<ItemDto[]>([]);
	let loading = $state(true);
	let error = $state<string | null>(null);
	let confirmingPurgeId = $state<number | null>(null);
	let purging = $state(false);
	// Restores started by Edit can take a moment; guard against a second tap
	// enqueueing a duplicate restore for the same row while the first is in flight.
	const pendingRestores = new SvelteSet<number>();

	async function loadAll(preserveError = false) {
		loading = true;
		try {
			[list, recentItems] = await Promise.all([fetchList(listId), fetchRecentItems(listId)]);
			if (!preserveError) error = null;
		} catch (err) {
			error = err instanceof ApiError ? err.message : 'Failed to load recently deleted items.';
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

	async function restoreRecentItem(item: ItemDto) {
		if (pendingRestores.has(item.id) || (purging && confirmingPurgeId === item.id)) return;
		pendingRestores.add(item.id);
		error = null;
		recentItems = recentItems.filter((current) => current.id !== item.id);
		try {
			await restoreItem(listId, item.id);
		} catch (err) {
			error = err instanceof ApiError ? err.message : 'Failed to restore item.';
			void loadAll(true);
		} finally {
			pendingRestores.delete(item.id);
		}
	}

	// A deleted item can't be edited while it stays deleted (the update endpoint
	// only accepts active rows), so editing first restores it and then opens its
	// normal edit screen.
	async function editRecentItem(item: ItemDto) {
		if (pendingRestores.has(item.id) || (purging && confirmingPurgeId === item.id)) return;
		pendingRestores.add(item.id);
		error = null;
		try {
			await restoreItem(listId, item.id);
			await goto(
				resolve('/lists/[id]/items/[itemId]', {
					id: String(listId),
					itemId: String(item.id)
				})
			);
		} catch (err) {
			error = err instanceof ApiError ? err.message : 'Failed to restore item.';
			void loadAll(true);
		} finally {
			pendingRestores.delete(item.id);
		}
	}

	function beginPurge(item: ItemDto) {
		if (purging || pendingRestores.has(item.id)) return;
		confirmingPurgeId = item.id;
	}

	// A plain string built here (vs. an inline `{`...`}` template literal in the markup below)
	// avoids the Svelte compiler's defensive `?? ''` fallback around multi-part interpolated
	// text — item.name is never nullish, so that branch would sit permanently uncovered.
	function purgeConfirmMessage(item: ItemDto): string {
		return `Permanently delete "${item.name}"? This can't be undone.`;
	}

	async function confirmPurge(item: ItemDto) {
		if (pendingRestores.has(item.id)) return;
		purging = true;
		error = null;
		try {
			await purgeItem(listId, item.id);
			recentItems = recentItems.filter((current) => current.id !== item.id);
			confirmingPurgeId = null;
		} catch (err) {
			error = err instanceof ApiError ? err.message : 'Failed to delete item.';
		} finally {
			purging = false;
		}
	}
</script>

<FilterableListScreen
	title={list ? 'Recently Deleted' : undefined}
	subtitle={list?.name}
	htmlTitle={list ? `${list.name} recently deleted` : 'Recently Deleted'}
	backHref={resolve('/lists/[id]', { id: String(listId) })}
	backLabel="Back to list"
	onBack={returnToList}
	description="Tap an item to restore it to the list, or permanently remove it."
	{error}
	message={null}
	{loading}
	items={recentItems}
	itemKey={(item) => item.id}
	searchText={(item) => item.name}
	searchPlaceholder="Search deleted items…"
	emptyMessage="Nothing recently deleted."
>
	{#snippet row(item: ItemDto)}
		{@const busy = pendingRestores.has(item.id) || (purging && confirmingPurgeId === item.id)}
		<div class="flex items-center gap-2">
			<button
				type="button"
				aria-label={`Restore ${item.name} to list`}
				class="flex min-w-0 flex-1 items-center gap-2 text-left disabled:opacity-50"
				disabled={busy}
				onclick={() => restoreRecentItem(item)}
			>
				<span class="wrap-anywhere">{item.name}</span>
			</button>
			<div class="ml-auto flex items-center gap-1">
				<button
					type="button"
					aria-label={`Edit ${item.name}`}
					class="flex h-11 w-11 shrink-0 items-center justify-center text-primary-600 disabled:opacity-50 dark:text-primary-400"
					disabled={busy}
					onclick={() => editRecentItem(item)}
				>
					<Icon name="pencil" class="h-5 w-5" />
				</button>
				<button
					type="button"
					aria-label={`Permanently delete ${item.name}`}
					class="flex h-11 w-11 shrink-0 items-center justify-center text-gray-400 hover:text-red-600 disabled:opacity-50 dark:hover:text-red-400"
					disabled={busy || purging}
					onclick={() => beginPurge(item)}
				>
					<Icon name="deleteForever" class="h-5 w-5" />
				</button>
			</div>
		</div>
		{#if confirmingPurgeId === item.id}
			<div class="flex items-center gap-2 rounded-lg border border-red-200 p-2 dark:border-red-900">
				<p class="text-sm text-red-600 dark:text-red-400">
					{purgeConfirmMessage(item)}
				</p>
				<button
					type="button"
					class="ml-auto shrink-0 text-sm font-medium text-red-600 dark:text-red-400"
					disabled={busy}
					onclick={() => confirmPurge(item)}
				>
					{purging ? 'Deleting…' : 'Confirm'}
				</button>
				<button
					type="button"
					class="shrink-0 text-sm text-gray-600 dark:text-gray-400"
					disabled={purging}
					onclick={() => (confirmingPurgeId = null)}
				>
					Cancel
				</button>
			</div>
		{/if}
	{/snippet}
</FilterableListScreen>
