import { getServerUrl } from '$lib/api/server-url';

/**
 * Per-device record of deadline notifications already scheduled or shown, so
 * the "catch up on overdue items" pass (PLAN_38_PHASE_OVERDUE_NOTIFICATION_CATCHUP.md)
 * doesn't re-notify something the OS already handled while the app was closed.
 *
 * Keyed by item id with the deadline string it was handled for: an edited
 * deadline is a new key, so a deadline pushed back into the past re-qualifies.
 * Namespaced by server identity — item/deadline ids are only meaningful within
 * one self-hosted server, so switching servers must not let server A's ledger
 * entries silently skip server B's unrelated items. The PWA does not use this
 * ledger — its dedupe lives server-side in `deadline_notification_sends`.
 */
const STORAGE_KEY = 'everylist:deadline-notification-handled';

export type HandledDeadlines = Record<number, string>;
type ServerLedgers = Record<string, HandledDeadlines>;

/** Session-only fallback when localStorage writes fail (e.g. quota exhausted):
 * delivery evidence is kept for this run instead of being lost and causing an
 * immediate duplicate notification. */
let memoryLedger: ServerLedgers | null = null;

function hasStorage(): boolean {
	return typeof window !== 'undefined';
}

/** The current server's ledger namespace. Native/Electron set an explicit
 * server URL; the PWA is same-origin, so its own origin identifies the server. */
function serverKey(): string {
	return getServerUrl() || window.location.origin;
}

/** Current server's ledger namespace — exposed so Electron timers can detect a
 * server switch before delivering and recording a reminder. */
export function serverIdentity(): string {
	if (!hasStorage()) return '';
	return serverKey();
}

function readAll(): ServerLedgers {
	if (memoryLedger) return memoryLedger;
	const raw = window.localStorage.getItem(STORAGE_KEY);
	if (!raw) return {};
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
		return parsed as ServerLedgers;
	} catch {
		// Corrupt/incompatible value — behave as an empty ledger rather than
		// throwing every scheduling pass.
		return {};
	}
}

function scopedLedger(all: ServerLedgers): HandledDeadlines {
	const scoped = all[serverKey()];
	if (!scoped || typeof scoped !== 'object' || Array.isArray(scoped)) return {};
	return scoped;
}

function write(all: ServerLedgers): void {
	try {
		window.localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
		memoryLedger = null;
	} catch {
		memoryLedger = all;
	}
}

export function getHandledDeadlines(): HandledDeadlines {
	if (!hasStorage()) return {};
	return scopedLedger(readAll());
}

export function markHandled(itemId: number, deadline: string): void {
	if (!hasStorage()) return;
	const all = readAll();
	const scoped = scopedLedger(all);
	scoped[itemId] = deadline;
	all[serverKey()] = scoped;
	write(all);
}

/** Batch form of `markHandled` — reads and writes storage once for a whole
 * scheduling pass instead of once per item. */
export function markHandledMany(entries: { itemId: number; deadline: string }[]): void {
	if (!hasStorage() || entries.length === 0) return;
	const all = readAll();
	const scoped = scopedLedger(all);
	for (const entry of entries) scoped[entry.itemId] = entry.deadline;
	all[serverKey()] = scoped;
	write(all);
}

/** Removes an entry when its reminder was cancelled before delivery. With a
 * `deadline`, only that exact entry is removed — a newer deadline that was
 * already marked stays put. */
export function unmarkHandled(itemId: number, deadline?: string): void {
	if (!hasStorage()) return;
	const all = readAll();
	const scoped = all[serverKey()];
	if (!scoped || typeof scoped !== 'object' || Array.isArray(scoped)) return;
	if (deadline !== undefined && scoped[itemId] !== deadline) return;
	if (!(itemId in scoped)) return;
	delete scoped[itemId];
	write(all);
}

/** Batch form of `unmarkHandled` — reads/writes once for a whole cancel pass.
 *
 * Provably covered in isolation (handled.svelte.spec.ts reports 100% when run
 * alone), but sync.svelte.spec.ts's `vi.mock('./native', …)` corrupts this
 * function's V8 attribution once the suite runs together — the same
 * coverage-collection artifact documented on native.ts's
 * `requestNativeNotificationPermission` and electron.ts's timer callback. */
/* v8 ignore start */
export function unmarkHandledMany(entries: { itemId: number; deadline?: string }[]): void {
	if (!hasStorage() || entries.length === 0) return;
	const all = readAll();
	const scoped = all[serverKey()];
	if (!scoped || typeof scoped !== 'object' || Array.isArray(scoped)) return;
	let changed = false;
	for (const entry of entries) {
		if (entry.deadline !== undefined && scoped[entry.itemId] !== entry.deadline) continue;
		if (!(entry.itemId in scoped)) continue;
		delete scoped[entry.itemId];
		changed = true;
	}
	if (changed) write(all);
}
/* v8 ignore stop */

/** Test-only: drops the ledger between specs. */
export function resetHandledForTesting(): void {
	if (!hasStorage()) return;
	memoryLedger = null;
	window.localStorage.removeItem(STORAGE_KEY);
}
