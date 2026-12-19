import { Transmit } from '@adonisjs/transmit-client';
import type { SyncEventDto } from '@everylist/shared';
import { apiBaseUrl } from './api/base-url';
import { getToken } from './api/token';
import { onAppResume } from './app-lifecycle';

let client: Transmit | null = null;

/** Upper bound across the complete reconnect (removing the old subscription, then waiting for
 * its replacement to connect). Transmit's `create()` polls until its EventSource is connected,
 * which can take indefinitely on a flaky network; the fresh fetch must not be blocked behind
 * that, and a later resume signal must not queue forever behind a stuck one. */
const RECONNECT_WAIT_MS = 2000;

// Resolves true when `promise` settles before `deadline`, false when the deadline wins. The
// original promise is not cancelled — callers attach their own cleanup to its eventual result.
async function settlesBefore<T>(promise: Promise<T>, deadline: number): Promise<boolean> {
	let timeoutId!: ReturnType<typeof setTimeout>;
	return Promise.race([
		promise.then(() => true),
		new Promise<boolean>((resolve) => {
			timeoutId = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now()));
		})
	]).finally(() => clearTimeout(timeoutId));
}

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
type ChannelSubscription = ReturnType<Transmit['subscription']>;

/** In-flight deletions per Transmit channel, shared across reconnects, disposal and remounts.
 * Transmit caches subscriptions by channel key and its delete removes that key when it settles;
 * creating a replacement subscription for the same channel while a removal is still pending lets
 * the late removal evict the replacement, silently stopping live delivery. */
const pendingRemovals = new Map<string, Promise<void>>();

function deleteSubscription(channel: string, target: ChannelSubscription): Promise<void> {
	const existing = pendingRemovals.get(channel);
	if (existing) return existing;
	const removal = target
		.delete()
		.catch(() => {})
		.finally(() => {
			pendingRemovals.delete(channel);
		});
	pendingRemovals.set(channel, removal);
	return removal;
}

export function subscribeToList(
	listId: number,
	onEvent: (event: SyncEventDto) => void,
	onLateReconnect?: () => void
): () => void {
	const client = getClient();
	if (!client) return () => {};
	const transmit = client;
	const channel = `list/${listId}`;

	let disposed = false;
	let reconnectTask: Promise<void> | null = null;
	let waitingForLateReconnect: Promise<void> | null = null;
	let subscription: ChannelSubscription | null = null;
	let offMessage: (() => void) | null = null;
	let initialOpen: Promise<void> | null = null;

	function attach(target: ChannelSubscription) {
		subscription = target;
		offMessage = target.onMessage<SyncEventDto>(onEvent);
	}

	function trackConnected(target: ChannelSubscription, connected: Promise<void>): Promise<void> {
		// Clean up the socket if the page unsubscribes after create() eventually completes —
		// including after the bounded wait has already let the refresh continue.
		void connected.finally(() => {
			if (disposed) void deleteSubscription(channel, target);
		});
		return connected;
	}

	function openInitial(): Promise<void> {
		const target = transmit.subscription(channel);
		attach(target);
		// A cached subscription left behind by an earlier mount whose delete did not take effect
		// is already "created", so create() would no-op; force a real subscribe request for it.
		const connected = target.isCreated
			? target.forceCreate().catch(() => {})
			: target.create().catch(() => {});
		return trackConnected(target, connected);
	}

	function openReplacement(): Promise<void> {
		const next = transmit.subscription(channel);
		attach(next);
		// create() catches its own HTTP errors and resolves without connecting; the catch here
		// covers a rejected mock/native client and still lets the page's fresh read proceed.
		return trackConnected(
			next,
			next.create().catch(() => {})
		);
	}

	function resubscribeCached(current: ChannelSubscription): Promise<void> {
		attach(current);
		// delete() can resolve without marking the subscription deleted (lost response after the
		// server processed the unsubscribe, or a non-OK reply). Transmit keeps that object cached
		// for the channel and create() no-ops on it, so force a fresh subscribe request instead.
		return trackConnected(
			current,
			current.forceCreate().catch(() => {})
		);
	}

	// If a previous mount's removal is still pending, wait for it before creating this channel's
	// subscription; otherwise the old delete would evict the new entry when it settles.
	const pendingRemoval = pendingRemovals.get(channel);
	if (pendingRemoval) {
		initialOpen = pendingRemoval.then(() => {
			if (disposed) return;
			return openInitial();
		});
		void initialOpen;
	} else {
		// Also retained so a resume racing the initial open can wait for the connection.
		initialOpen = openInitial();
		void initialOpen;
	}

	function runReconnect(): Promise<void> {
		// Coalesce the whole removal→replacement sequence across resumes: a second resume while
		// an earlier delete is still pending must not start another delete (the late completion
		// of the first would evict the replacement from Transmit's channel cache).
		if (reconnectTask) return reconnectTask;
		const old = subscription;
		const task = (async () => {
			if (!old) {
				// Initial subscription is waiting behind a previous removal (and then its own
				// subscribe). Wait for the complete open so a late-reconnect signal can only fire
				// once the replacement is actually ready to receive broadcasts.
				await initialOpen;
				return;
			}
			offMessage?.();
			offMessage = null;
			await deleteSubscription(channel, old);
			if (disposed) return;
			// Transmit caches a channel's subscription until its delete request succeeds, so the
			// replacement must not be looked up before removal settles. Check isDeleted: a delete
			// that resolved without removing it (lost response / non-OK) must reuse the cached
			// subscription via forceCreate() rather than looking up (and no-oping on) it.
			const connected = old.isDeleted ? openReplacement() : resubscribeCached(old);
			await connected;
		})();
		reconnectTask = task;
		void task.then(() => {
			reconnectTask = null;
		});
		return task;
	}

	async function reconnect(): Promise<void> {
		// Each resume waits at most the deadline, but the shared task keeps running in the
		// background so the next resume joins it instead of starting a competing deletion.
		const deadline = Date.now() + RECONNECT_WAIT_MS;
		const task = runReconnect();
		const settled = await settlesBefore(task, deadline);
		if (!settled && waitingForLateReconnect !== task) {
			waitingForLateReconnect = task;
			void task.then(() => {
				waitingForLateReconnect = null;
				if (!disposed) onLateReconnect?.();
			});
		}
	}

	const offResume = onAppResume(reconnect);

	return () => {
		disposed = true;
		offResume();
		offMessage?.();
		offMessage = null;
		if (subscription) void deleteSubscription(channel, subscription);
		subscription = null;
	};
}

/** Closes and clears the module-level client singleton — used between specs. */
export function resetRealtimeClientForTesting(): void {
	client?.close();
	client = null;
	pendingRemovals.clear();
}
