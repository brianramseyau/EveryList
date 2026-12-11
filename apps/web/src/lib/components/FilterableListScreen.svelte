<script lang="ts" generics="T">
	import type { Snippet } from 'svelte';
	import type { ResolvedPathname } from '$app/types';
	import { Input } from 'flowbite-svelte';
	import PageHeader from './PageHeader.svelte';
	import Loader from './Loader.svelte';

	let {
		title,
		htmlTitle,
		subtitle,
		backHref,
		backLabel,
		onBack,
		actions,
		description,
		error,
		message,
		loading,
		items,
		itemKey,
		row,
		searchText,
		searchPlaceholder,
		emptyMessage
	}: {
		title?: string;
		htmlTitle?: string;
		subtitle?: string;
		backHref: ResolvedPathname;
		backLabel: string;
		onBack?: () => void;
		actions?: Snippet;
		description: string;
		error: string | null;
		message: string | null;
		loading: boolean;
		items: readonly T[];
		itemKey: (item: T) => string | number;
		row: Snippet<[T]>;
		searchText: (item: T) => string;
		searchPlaceholder: string;
		emptyMessage: string;
	} = $props();

	let searchQuery = $state('');

	// Filtering is purely client-side — these screens already load their
	// whole (bounded) set, so no extra round-trip per keystroke.
	const filteredItems = $derived.by(() => {
		const needle = searchQuery.trim().toLowerCase();
		if (!needle) return items;
		return items.filter((item) => searchText(item).toLowerCase().includes(needle));
	});

	// Built here (rather than inline in the markup) to avoid the Svelte
	// compiler's defensive `?? ''` fallback around multi-part interpolated
	// text, which no test could ever hit.
	const noMatchMessage = $derived(`No items match "${searchQuery.trim()}".`);
</script>

<main
	class="mx-auto flex app-max-w flex-col gap-4 px-8 pt-[max(env(safe-area-inset-top),2rem)] pb-8"
>
	<PageHeader {title} {htmlTitle} {subtitle} {backHref} {backLabel} {onBack} {actions} />

	<p class="text-sm text-gray-600 dark:text-gray-300">{description}</p>

	{#if error}
		<p class="text-sm text-red-600 dark:text-red-400">{error}</p>
	{/if}
	{#if message}
		<p class="text-sm text-green-600 dark:text-green-400">{message}</p>
	{/if}

	{#if loading}
		<Loader />
	{:else if items.length === 0}
		<p class="text-gray-600 dark:text-gray-400">{emptyMessage}</p>
	{:else}
		<Input
			type="search"
			aria-label={searchPlaceholder}
			placeholder={searchPlaceholder}
			bind:value={searchQuery}
		/>
		{#if filteredItems.length === 0}
			<p class="text-gray-600 dark:text-gray-400">{noMatchMessage}</p>
		{:else}
			<ul class="flex flex-col gap-2">
				{#each filteredItems as item (itemKey(item))}
					<li
						class="flex flex-col gap-2 rounded-lg border border-gray-200 p-3 dark:border-gray-700"
					>
						{@render row(item)}
					</li>
				{/each}
			</ul>
		{/if}
	{/if}
</main>
