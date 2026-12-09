import { notificationBody, type ItemDto, type ListDto } from '@everylist/shared';
import { hasTime, splitDeadline } from '$lib/deadline';

export { notificationBody };

export interface ScheduledDeadlineNotification {
	/** Stable per-item id, reused as the platform notification id so a
	 * re-sync can diff cleanly against what's currently scheduled. */
	itemId: number;
	listId: number;
	title: string;
	body: string;
	/** When the OS should fire the notification — always in the future;
	 * already-due/overdue items are never (re)scheduled locally, matching
	 * the server's no-retroactive-storm rule for Web Push. */
	at: Date;
	/** The item's raw deadline string (as stored, not `at`'s computed trigger instant) — carried
	 * through into the native notification's `extra` payload so the Android background action
	 * receiver (native.ts's `syncNativeDeadlineNotifications`) can compute a snooze without a
	 * WebView/network round trip, the same way push-sw.js's `notificationclick` handler uses its
	 * own `data.deadline`. */
	deadline: string;
}

/** Local calendar-date deadline → 9am that day, since a date-only deadline
 * has no time component to schedule against. Mirrors `deadline.ts`'s naive
 * local-time handling — no timezone math. */
export function triggerDate(deadline: string): Date {
	if (hasTime(deadline)) {
		const { date, time } = splitDeadline(deadline);
		const [year, month, day] = date.split('-').map(Number);
		const [hours, minutes] = time.split(':').map(Number);
		return new Date(year, month - 1, day, hours, minutes);
	}
	const [year, month, day] = deadline.split('-').map(Number);
	return new Date(year, month - 1, day, 9, 0);
}

/**
 * Pure function computing which local notifications should be scheduled
 * right now, from already-fetched lists/items — shared by the Capacitor
 * (native) and Electron notification schedulers (PLAN_26). Both platforms
 * hold their own local clock, so — unlike the server's Web Push path — this
 * can schedule for the exact future instant, no grace-window/server-clock
 * approximation needed.
 */
export function computeScheduledDeadlines(
	lists: ListDto[],
	itemsByListId: Map<number, ItemDto[]>,
	now: Date = new Date()
): ScheduledDeadlineNotification[] {
	const notifications: ScheduledDeadlineNotification[] = [];

	for (const list of lists) {
		if (list.useDeadline !== true) continue;
		const items = itemsByListId.get(list.id) ?? [];

		for (const item of items) {
			if (!item.deadline || item.checked) continue;
			const at = triggerDate(item.deadline);
			if (at <= now) continue;

			notifications.push({
				itemId: item.id,
				listId: list.id,
				title: item.name,
				body: notificationBody(item.notes),
				at,
				deadline: item.deadline
			});
		}
	}

	return notifications;
}

export interface CatchUpOptions {
	/** Send every overdue item regardless of the ledger and age window — the
	 * explicit "Send overdue reminders" action. */
	force?: boolean;
	/** When set (and not forced), skip items whose trigger time is more than
	 * this many days in the past. Automatic catch-up passes the shared
	 * `DEADLINE_CATCH_UP_MAX_AGE_DAYS` so a long backlog doesn't storm. */
	maxAgeDays?: number;
}

/**
 * Overdue counterparts to `computeScheduledDeadlines` (PLAN_38) — unchecked
 * items whose trigger time has already passed and that this device hasn't
 * already handled. `handled` is the per-device ledger from `handled.ts`;
 * `force` is the manual action, which ignores both the ledger and the age
 * window. Already-handled items are only reported when forced, so the caller
 * can safely re-notify them.
 */
export function computeOverduePendingDeadlines(
	lists: ListDto[],
	itemsByListId: Map<number, ItemDto[]>,
	handled: Record<number, string>,
	now: Date = new Date(),
	options: CatchUpOptions = {}
): ScheduledDeadlineNotification[] {
	const { force = false, maxAgeDays } = options;
	const floor =
		maxAgeDays === undefined ? null : new Date(now.getTime() - maxAgeDays * 24 * 60 * 60 * 1000);
	const notifications: ScheduledDeadlineNotification[] = [];

	for (const list of lists) {
		if (list.useDeadline !== true) continue;
		const items = itemsByListId.get(list.id) ?? [];

		for (const item of items) {
			if (!item.deadline || item.checked) continue;
			const at = triggerDate(item.deadline);
			if (at > now) continue;
			if (!force && handled[item.id] === item.deadline) continue;
			if (!force && floor !== null && at < floor) continue;

			notifications.push({
				itemId: item.id,
				listId: list.id,
				title: item.name,
				body: notificationBody(item.notes),
				at,
				deadline: item.deadline
			});
		}
	}

	return notifications;
}
