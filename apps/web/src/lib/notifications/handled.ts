/**
 * Per-device record of deadline notifications already scheduled or shown, so
 * the "catch up on overdue items" pass (PLAN_38_PHASE_OVERDUE_NOTIFICATION_CATCHUP.md)
 * doesn't re-notify something the OS already handled while the app was closed.
 *
 * Keyed by item id with the deadline string it was handled for: an edited
 * deadline is a new key, so a deadline pushed back into the past re-qualifies.
 * The PWA does not use this ledger — its dedupe lives server-side in
 * `deadline_notification_sends`.
 */
const STORAGE_KEY = 'everylist:deadline-notification-handled';

export type HandledDeadlines = Record<number, string>;

function hasStorage(): boolean {
	return typeof window !== 'undefined';
}

export function getHandledDeadlines(): HandledDeadlines {
	if (!hasStorage()) return {};
	const raw = window.localStorage.getItem(STORAGE_KEY);
	if (!raw) return {};
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (!parsed || typeof parsed !== 'object') return {};
		return parsed as HandledDeadlines;
	} catch {
		// Corrupt/incompatible value — behave as an empty ledger rather than
		// throwing every scheduling pass.
		return {};
	}
}

function write(map: HandledDeadlines): void {
	window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
}

export function markHandled(itemId: number, deadline: string): void {
	if (!hasStorage()) return;
	const map = getHandledDeadlines();
	map[itemId] = deadline;
	write(map);
}

/** Drops ledger entries for items no longer present in the fetched set, so it
 * doesn't grow one row per item ever seen. */
export function pruneHandled(liveItemIds: Set<number>): void {
	if (!hasStorage()) return;
	const map = getHandledDeadlines();
	let changed = false;
	for (const key of Object.keys(map)) {
		const itemId = Number(key);
		if (!liveItemIds.has(itemId)) {
			delete map[itemId];
			changed = true;
		}
	}
	if (changed) write(map);
}

/** Test-only: drops the ledger between specs. */
export function resetHandledForTesting(): void {
	if (!hasStorage()) return;
	window.localStorage.removeItem(STORAGE_KEY);
}
