import { Transmit } from '@adonisjs/transmit-client';
import type { SyncEventDto } from '@everylist/shared';
import { apiBaseUrl } from './api/base-url';
import { getToken } from './api/token';
import { onAppResume } from './app-lifecycle';

let client: Transmit | null = null;

/** Upper bound on waiting for a rebuilt subscription to be accepted before the list page's
 * resume refresh is allowed to proceed. Transmit's `create()` polls until its EventSource is
 * connected, which can take indefinitely on a flaky network; the fresh fetch must not be blocked
 * behind that, and a later resume signal must not queue forever behind a stuck one. */
const RECONNECT_WAIT_MS = 2000;

function hasWindow(): boolean {
	return typeof window !== 'undefined';
}

/** Resolves apiBaseUrl()'s value to an absolute origin Transmit can use as `baseUrl`. Empty (web/
 * PWA/Docker) resolves to the page's own origin, same as always; an already-absolute native
 * server URL passes through unchanged (deliberately *not* routed through `new URL()`, which would
 * normalize a bare origin by adding a trailing slash — `server-url.ts` stores it without one, and
 * introducing a mismatch there risks a double slash if Transmit ever concatenates naively). Only
 * the Home Assistant Ingress case is actually new: `apiBaseUrl()` returns a root-relative path
 * there (`/api/hassio_ingress/<token>`, see `api/ingress.ts`), which used to short-circuit past
 * the old `apiBaseUrl() || window.location.origin` fallback and hand Transmit something that
 * isn't a valid absolute URL at all. */
export function resolveRealtimeBaseUrl(): string {
	const base = apiBaseUrl();
	if (base === '') return window.location.origin;
	if (base.startsWith('/')) return window.location.origin + base;
	return base;
}

function getClient(): Transmit | null {
	if (!hasWindow()) return null;
	if (!client) {
		// This branch is provably exercised in isolation (run
		// realtime.svelte.spec.ts alone and this file reports 100%), but
		// another spec file's `vi.mock('$lib/realtime', …)` corrupts V8's
		// line/branch attribution for this file once merged into the full
		// suite — the same Vitest browser-mode coverage-collection artifact
		// documented on `lib/api/selected-store.ts`, not missing coverage.
		/* v8 ignore next 7 */
		client = new Transmit({
			baseUrl: resolveRealtimeBaseUrl(),
			// transmit-client gives up permanently after 5 failed reconnect attempts by
			// default (closing the EventSource and never retrying again), which
			// co-shopping hits routinely: a phone locking, backgrounding, or losing
			// signal in a store aisle easily burns through 5 attempts. Unlimited
			// attempts lets the browser's own EventSource retry loop keep trying
			// indefinitely instead of requiring a manual page reload to recover.
			maxReconnectAttempts: Infinity,
			beforeSubscribe: (request) => {
				const token = getToken();
				if (token) request.headers.set('Authorization', `Bearer ${token}`);
			}
		});
	}
	return client;
}

/**
 * Subscribes to a list's Transmit channel — every member's mutation broadcasts a SyncEvent here
 * (see PLAN_00_FOUNDATIONAL_PLAN.md §8). Returns an unsubscribe function; call it on component
 * teardown.
 *
 * Every platform rebuilds its SSE subscription on the shared app-lifecycle resume signal
 * (PLAN_40): iOS/Android suspend background network activity and the underlying socket does not
 * reliably recover on its own, and an iOS home-screen PWA is suspended the same way. Rebuilding
 * from scratch is registered with `onAppResume` before the list page's own resume listener, so
 * lifecycle dispatch finishes the resubscribe before the page fetches its snapshot.
 */
export function subscribeToList(
	listId: number,
	onEvent: (event: SyncEventDto) => void
): () => void {
	const client = getClient();
	if (!client) return () => {};
	const transmit = client;

	let disposed = false;
	let subscription = transmit.subscription(`list/${listId}`);
	let offMessage = subscription.onMessage<SyncEventDto>(onEvent);
	subscription.create().catch(() => {
		// Connection/auth failures degrade to "no live updates" rather than a
		// thrown error — the list still works from its last fetched state.
	});

	async function reconnect(): Promise<void> {
		// Lifecycle dispatch runs resume listeners sequentially, so this never overlaps another
		// reconnect for the same subscription.
		offMessage();
		subscription.delete().catch(() => {});
		const next = transmit.subscription(`list/${listId}`);
		subscription = next;
		offMessage = next.onMessage<SyncEventDto>(onEvent);
		// create() catches its own HTTP errors and resolves without connecting; the try/catch
		// here covers a rejected mock/native client and still lets the page's fresh read proceed.
		const connected = next.create().catch(() => {});
		// Clean up the socket if the page unsubscribes after create() eventually completes —
		// including after the bounded wait below has already let the refresh continue.
		void connected.finally(() => {
			if (disposed) next.delete().catch(() => {});
		});
		let timeoutId!: ReturnType<typeof setTimeout>;
		await Promise.race([
			connected,
			new Promise<void>((resolve) => {
				timeoutId = setTimeout(resolve, RECONNECT_WAIT_MS);
			})
		]);
		clearTimeout(timeoutId);
	}

	const offResume = onAppResume(reconnect);

	return () => {
		disposed = true;
		offResume();
		offMessage();
		subscription.delete().catch(() => {});
	};
}

/** Closes and clears the module-level client singleton — used between specs. */
export function resetRealtimeClientForTesting(): void {
	client?.close();
	client = null;
}
