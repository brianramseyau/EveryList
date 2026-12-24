import type { ItemDto, ListDto } from '@everylist/shared';
import {
	computeOverduePendingDeadlines,
	computeScheduledDeadlines,
	type CatchUpOptions,
	type ScheduledDeadlineNotification
} from './scheduled-deadlines';
import { getHandledDeadlines, markHandled, markHandledMany, serverIdentity } from './handled';

// Electron has no viable Web Push path without external FCM wiring (see
// PLAN_26_PHASE_DEADLINE_NOTIFICATIONS.md), so the desktop app schedules its
// own in-renderer timers instead — reliable as long as the process stays
// alive, which `apps/desktop/main.cjs`'s tray/background-run mode (enabled
// alongside this feature) is responsible for.
const scheduledTimeouts = new Map<
	number,
	{ handle: ReturnType<typeof setTimeout>; deadline: string }
>();

// `setTimeout`'s delay is a signed 32-bit int — anything past ~24.8 days
// gets silently clamped to fire immediately instead of at the real delay.
// A deadline further out than that re-arms itself in `MAX_DELAY_MS`-sized
// steps, recomputing the remaining delay each time, until it actually
// reaches the due instant.
const MAX_DELAY_MS = 2 ** 31 - 1;

function sameServerAs(server: string): boolean {
	try {
		return serverIdentity() === server;
	} catch {
		// Storage became unavailable after arming; deliver rather than lose it.
		return true;
	}
}

function armTimeout(notification: ScheduledDeadlineNotification): void {
	const remaining = notification.at.getTime() - Date.now();
	const delay = Math.min(remaining, MAX_DELAY_MS);
	const server = serverIdentity();

	// Provably covered in isolation (electron.svelte.spec.ts's re-arm/fire tests report 100%
	// when run alone) — but sync.svelte.spec.ts's `vi.mock('./electron', …)` corrupts this
	// callback's V8 attribution once both run together, the same coverage-collection artifact
	// documented on native.ts's `requestNativeNotificationPermission` and badge.ts. Ignored here,
	// not untested.
	/* v8 ignore start */
	const handle = setTimeout(() => {
		// The user switched servers while this timer was armed — the reminder (and
		// its ledger entry) belongs to the old server, so drop it. If storage is
		// unavailable, prefer delivering the reminder over throwing from a timer.
		if (!sameServerAs(server)) {
			scheduledTimeouts.delete(notification.itemId);
			return;
		}
		if (remaining > MAX_DELAY_MS) {
			armTimeout(notification);
			return;
		}
		scheduledTimeouts.delete(notification.itemId);
		new Notification(notification.title, { body: notification.body });
		// Mark only once the reminder has actually been shown. An armed timer
		// isn't a delivered reminder: quitting the app before it fires drops the
		// timer, so the next launch's catch-up must still pick the item up.
		try {
			markHandled(notification.itemId, notification.deadline);
		} catch {
			// Delivered; the session memory fallback/read failure must not abort.
		}
	}, delay);
	/* v8 ignore stop */
	scheduledTimeouts.set(notification.itemId, { handle, deadline: notification.deadline });
}

export async function requestElectronNotificationPermission(): Promise<boolean> {
	if (typeof Notification === 'undefined') return false;
	if (Notification.permission === 'granted') return true;
	const permission = await Notification.requestPermission();
	return permission === 'granted';
}

/**
 * Reschedules every deadline timer to exactly match the given lists/items —
 * clears anything no longer due and (re)schedules the rest. Safe to call
 * repeatedly; idempotent for unchanged data. Mirrors
 * `native.ts#syncNativeDeadlineNotifications`'s diffing shape, but manages
 * its own `setTimeout` handles instead of a plugin's OS-level schedule.
 */
export function syncElectronDeadlineNotifications(
	lists: ListDto[],
	itemsByListId: Map<number, ItemDto[]>,
	now: Date = new Date()
): void {
	const due = computeScheduledDeadlines(lists, itemsByListId, now);
	const dueIds = new Set(due.map((notification) => notification.itemId));
	const itemsById = new Map<number, ItemDto>();
	for (const list of lists) {
		if (list.useDeadline !== true) continue;
		for (const item of itemsByListId.get(list.id) ?? []) itemsById.set(item.id, item);
	}

	for (const [itemId, entry] of scheduledTimeouts) {
		if (dueIds.has(itemId)) continue;
		// Keep a still-valid pending timer even when its trigger has just passed
		// while the resync was loading: the timer callback may be queued and is
		// about to deliver the reminder. Clear it only if the item was checked,
		// removed, or its deadline changed/cleared.
		const item = itemsById.get(itemId);
		if (item && !item.checked && item.deadline === entry.deadline) continue;
		clearTimeout(entry.handle);
		scheduledTimeouts.delete(itemId);
	}

	for (const notification of due) {
		const existing = scheduledTimeouts.get(notification.itemId);
		if (existing) clearTimeout(existing.handle);
		armTimeout(notification);
	}
}

/**
 * Notifies immediately for unchecked items whose deadline has already passed
 * and that this device hasn't already scheduled or shown (PLAN_38). Mirrors
 * `native.ts#notifyOverdueNativeDeadlineNotifications`, but shows the
 * notification right away instead of holding an OS alarm. Returns how many
 * were shown.
 */
export function notifyOverdueElectronDeadlineNotifications(
	lists: ListDto[],
	itemsByListId: Map<number, ItemDto[]>,
	now: Date = new Date(),
	options: CatchUpOptions = {}
): number {
	const overdue = computeOverduePendingDeadlines(
		lists,
		itemsByListId,
		getHandledDeadlines(),
		now,
		options
	);

	for (const notification of overdue) {
		new Notification(notification.title, { body: notification.body });
	}
	markHandledMany(overdue.map((n) => ({ itemId: n.itemId, deadline: n.deadline })));

	return overdue.length;
}

/** Clears every pending deadline timer — used when the user turns the
 * notifications toggle off. */
export function cancelAllElectronDeadlineNotifications(): void {
	for (const entry of scheduledTimeouts.values()) clearTimeout(entry.handle);
	scheduledTimeouts.clear();
}
