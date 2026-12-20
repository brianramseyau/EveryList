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
			},
			onSubscription: noteSubscriptionAcknowledged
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

/** Transmit acknowledges a subscription only after POST /__transmit/subscribe succeeds, by calling
 * the `onSubscription` hook with its channel. We count acknowledgements per channel so an attempt
 * can tell a genuinely new acknowledgement from a reused subscription's old `isCreated` flag
 * (which stays true when a `forceCreate()` retry fails). */
const subscribeAcks = new Map<string, number>();

function noteSubscriptionAcknowledged(channel: string) {
	subscribeAcks.set(channel, (subscribeAcks.get(channel) ?? 0) + 1);
}

function subscriptionAckCount(channel: string): number {
	return subscribeAcks.get(channel) ?? 0;
}

/** In-flight deletions per Transmit channel, shared across reconnects, disposal and remounts.
 * Transmit caches subscriptions by channel key and its delete removes that key when it settles;
 * creating a replacement subscription for the same channel while a removal is still pending lets
 * the late removal evict the replacement, silently stopping live delivery. */
const pendingRemovals = new Map<string, Promise<void>>();

/** The mount that currently owns each channel. A disposed mount's late cleanup must not delete a
 * subscription a successor mount now owns — whether it adopted the same cached Transmit object or
 * Transmit handed the successor a fresh object after the old one was removed and then re-created
 * by a slow in-flight subscribe response. Ownership is per channel because Transmit caches by
 * channel key, and a late delete of an old object would evict the successor's channel entry. */
const channelOwners = new Map<string, symbol>();

/** Background subscription retry timers, tracked so the test reset can stop any still pending. */
const retryTimers = new Set<ReturnType<typeof setTimeout>>();

/** Retry interval for failed background subscription attempts, after the bounded foreground wait
 * lets the page's fresh read continue. */
const SUBSCRIBE_RETRY_MS = 1000;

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
	const owner = Symbol();

	let disposed = false;
	let reconnectTask: Promise<boolean> | null = null;
	let subscription: ChannelSubscription | null = null;
	let offMessage: (() => void) | null = null;
	let initialOpen: Promise<boolean>;
	let initialLateScheduled = false;
	const lateNotifiedTasks = new WeakSet<Promise<boolean>>();
	let activeRun = 0;
	let openRunCounter = 0;
	let retryTimer: ReturnType<typeof setTimeout> | null = null;
	let wakeRetry: (() => void) | null = null;

	function isOwner(): boolean {
		return channelOwners.get(channel) === owner;
	}

	function attach(target: ChannelSubscription) {
		// Claim the channel only once this mount actually has a subscription to own; a remount
		// still waiting behind an old removal must not suppress the earlier mount's cleanup.
		channelOwners.set(channel, owner);
		subscription = target;
		offMessage = target.onMessage<SyncEventDto>(onEvent);
	}

	function waitForRetry(): Promise<void> {
		return new Promise((resolve) => {
			const finish = () => {
				if (retryTimer !== null) {
					clearTimeout(retryTimer);
					retryTimers.delete(retryTimer);
					retryTimer = null;
				}
				wakeRetry = null;
				resolve();
			};
			wakeRetry = finish;
			const timer = setTimeout(() => {
				retryTimers.delete(timer);
				retryTimer = null;
				finish();
			}, SUBSCRIBE_RETRY_MS);
			retryTimer = timer;
			retryTimers.add(timer);
		});
	}

	function cancelActiveOpen() {
		activeRun = ++openRunCounter;
		if (wakeRetry) wakeRetry();
	}

	async function attemptSubscribe(target: ChannelSubscription): Promise<boolean> {
		const before = subscriptionAckCount(channel);
		try {
			// A cached subscription left behind by an earlier mount whose delete did not take effect
			// is already "created", so create() would no-op; force a real subscribe request for it.
			// An unsuccessful attempt leaves any old Created status in place, so only a fresh
			// acknowledgement hook from this attempt counts as success.
			if (target.isCreated) await target.forceCreate();
			else await target.create();
		} catch {
			return false;
		}
		return subscriptionAckCount(channel) > before;
	}

	/** Opens `target`, retrying failed subscribe attempts in the background until acknowledged or
	 * disposed/superseded. The returned promise settles only on a successful acknowledgement. */
	function startOpen(target: ChannelSubscription): Promise<boolean> {
		cancelActiveOpen();
		const run = activeRun;
		const opened = (async () => {
			while (!disposed && activeRun === run) {
				if (await attemptSubscribe(target)) return true;
				if (disposed || activeRun !== run) return false;
				await waitForRetry();
			}
			return false;
		})();
		// Clean up the socket if the page unsubscribes while the open is in flight — including
		// after a successful create() settles — unless a successor mount has adopted this
		// channel's cached subscription and now owns its lifecycle.
		void opened.finally(() => {
			// Cleanup is owned by a disposed mount unless a live successor has attached and now owns
			// the channel. Disposal releases the disposed mount's own ownership entry, so an absent
			// owner still allows this late cleanup to run.
			if (disposed && !channelOwners.has(channel)) {
				void deleteSubscription(channel, target);
			}
		});
		return opened;
	}

	function scheduleInitialLateNotification() {
		if (initialLateScheduled) return;
		initialLateScheduled = true;
		void initialOpen.then((ready) => {
			if (ready && !disposed) onLateReconnect?.();
		});
	}

	function scheduleLateTaskNotification(task: Promise<boolean>) {
		if (lateNotifiedTasks.has(task)) return;
		lateNotifiedTasks.add(task);
		void task.then((ready) => {
			if (ready && !disposed) onLateReconnect?.();
		});
	}

	// If a previous mount's removal is still pending, wait for it before creating this channel's
	// subscription; otherwise the old delete would evict the new entry when it settles.
	const pendingRemoval = pendingRemovals.get(channel);
	if (pendingRemoval) {
		initialOpen = pendingRemoval.then(() => {
			if (disposed) return false;
			const target = transmit.subscription(channel);
			attach(target);
			return startOpen(target);
		});
		// The page's own initial read started before this mount could subscribe, so once the
		// delayed open is acknowledged, reconcile once (coalesced with any resume waiting on it).
		scheduleInitialLateNotification();
	} else {
		const target = transmit.subscription(channel);
		attach(target);
		initialOpen = startOpen(target);
	}
	void initialOpen;

	function runReconnect(): Promise<boolean> {
		// Coalesce the whole removal→replacement sequence across resumes: a second resume while
		// an earlier delete is still pending must not start another delete (the late completion
		// of the first would evict the replacement from Transmit's channel cache).
		if (reconnectTask) return reconnectTask;
		const old = subscription;
		if (!old) return initialOpen;
		const task = (async () => {
			offMessage?.();
			offMessage = null;
			cancelActiveOpen();
			await deleteSubscription(channel, old);
			if (disposed) return false;
			// Transmit caches a channel's subscription until its delete request succeeds, so the
			// replacement must not be looked up before removal settles. Check isDeleted: a delete
			// that resolved without removing it (lost response / non-OK) must reuse the cached
			// subscription via forceCreate() rather than looking up (and no-oping on) it.
			const next = old.isDeleted ? transmit.subscription(channel) : old;
			attach(next);
			return startOpen(next);
		})();
		reconnectTask = task;
		void task.then(() => {
			reconnectTask = null;
		});
		return task;
	}

	async function reconnect(): Promise<void> {
		// Each resume waits at most the deadline, but the shared task keeps running (and retrying
		// failed subscriptions) in the background so the next resume joins it instead of starting
		// a competing deletion. The page is notified only after a subscription is acknowledged.
		const deadline = Date.now() + RECONNECT_WAIT_MS;
		const task = runReconnect();
		const settled = await settlesBefore(task, deadline);
		if (settled) return;
		if (task === initialOpen) scheduleInitialLateNotification();
		else scheduleLateTaskNotification(task);
	}

	const offResume = onAppResume(reconnect);

	return () => {
		disposed = true;
		offResume();
		offMessage?.();
		offMessage = null;
		cancelActiveOpen();
		if (subscription && isOwner()) void deleteSubscription(channel, subscription);
		if (channelOwners.get(channel) === owner) channelOwners.delete(channel);
		subscription = null;
	};
}

/** Closes and clears the module-level client singleton — used between specs. */
export function resetRealtimeClientForTesting(): void {
	client?.close();
	client = null;
	pendingRemovals.clear();
	channelOwners.clear();
	subscribeAcks.clear();
	for (const timer of retryTimers) clearTimeout(timer);
	retryTimers.clear();
}
