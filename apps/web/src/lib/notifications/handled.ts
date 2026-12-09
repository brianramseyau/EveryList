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

function hasStorage(): boolean {
	return typeof window !== 'undefined';
}

/** The current server's ledger namespace. Native/Electron set an explicit
 * server URL; the PWA is same-origin, so its own origin identifies the server. */
function serverKey(): string {
	return getServerUrl() || window.location.origin;
}

function readAll(): ServerLedgers {
	const raw = window.localStorage.getItem(STORAGE_KEY);
	if (!raw) return {};
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (!parsed || typeof parsed !== 'object') return {};
		return parsed as ServerLedgers;
	} catch {
		// Corrupt/incompatible value — behave as an empty ledger rather than
		// throwing every scheduling pass.
		return {};
	}
}

function scopedLedger(all: ServerLedgers): HandledDeadlines {
	const scoped = all[serverKey()];
	if (!scoped || typeof scoped !== 'object') return {};
	return scoped;
}

function write(all: ServerLedgers): void {
	window.localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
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

/** Removes an entry when its reminder was cancelled before delivery. With a
 * `deadline`, only that exact entry is removed — a newer deadline that was
 * already marked stays put. */
export function unmarkHandled(itemId: number, deadline?: string): void {
	if (!hasStorage()) return;
	const all = readAll();
	const scoped = all[serverKey()];
	if (!scoped || typeof scoped !== 'object') return;
	if (deadline !== undefined && scoped[itemId] !== deadline) return;
	if (!(itemId in scoped)) return;
	delete scoped[itemId];
	write(all);
}

/** Drops ledger entries for items no longer present in the fetched set, so it
 * doesn't grow one row per item ever seen. Only the current server's namespace
 * is pruned; other servers' entries stay put until they're used again. */
export function pruneHandled(liveItemIds: Set<number>): void {
	if (!hasStorage()) return;
	const all = readAll();
	const scoped = all[serverKey()];
	if (!scoped || typeof scoped !== 'object') return;
	let changed = false;
	for (const key of Object.keys(scoped)) {
		const itemId = Number(key);
		if (!liveItemIds.has(itemId)) {
			delete scoped[itemId];
			changed = true;
		}
	}
	if (changed) write(all);
}

/** Test-only: drops the ledger between specs. */
export function resetHandledForTesting(): void {
	if (!hasStorage()) return;
	window.localStorage.removeItem(STORAGE_KEY);
}
