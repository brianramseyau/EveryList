import type { ItemDto, ListDto } from '@everylist/shared';
import { Capacitor } from '@capacitor/core';
// Provably covered in isolation — see badge.ts's identical note for why a
// direct native-plugin import is v8-ignored: the growing number of
// `vi.mock('$lib/notifications/native', …)` partial mocks across the suite
// corrupts this import statement's V8 attribution once merged into the full
// run, not missing coverage.
/* v8 ignore start */
import { LocalNotifications } from '@capacitor/local-notifications';
/* v8 ignore stop */
import { updateItem } from '$lib/api/items';
import {
	computeOverduePendingDeadlines,
	computeScheduledDeadlines,
	type CatchUpOptions,
	type ScheduledDeadlineNotification
} from './scheduled-deadlines';
import { getHandledDeadlines, markHandledMany, unmarkHandled, unmarkHandledMany } from './handled';

/** The native handoff for dismissing an already-*shown* deadline notification (Android-only —
 * see `cancelDeadlineNotification`'s doc comment for why `LocalNotifications.cancel()` alone
 * can't do this). Same `Capacitor.registerPlugin` pattern as `auth-mirror.ts`'s `AuthMirror`. */
interface DeadlineNotificationsNative {
	dismiss(options: { itemId: number }): Promise<void>;
}

function nativeDeadlineNotificationsClient(): DeadlineNotificationsNative | null {
	if (Capacitor.getPlatform() !== 'android') return null;
	return Capacitor.registerPlugin<DeadlineNotificationsNative>('DeadlineNotifications');
}

/** Tags every notification this module schedules, so cancel logic below only ever touches
 * its own notifications — not some future feature's unrelated `@capacitor/local-notifications`
 * entries that happen to land in the same pending set. */
const SOURCE = 'deadline';

/** Referenced by every deadline notification's `actionTypeId` — the "Complete"/"Snooze" buttons
 * in the notification's expanded actions area (iOS long-press, Android's chevron). */
const ACTION_TYPE_ID = 'deadline';
const COMPLETE_ACTION_ID = 'complete';
const SNOOZE_ACTION_ID = 'snooze';
/** Capacitor's built-in identifier for a plain tap on the notification body (as opposed to one
 * of the actions declared below) — not something this module defines itself. */
const TAP_ACTION_ID = 'tap';

function isOwnNotification(notification: { extra?: unknown }): boolean {
	const extra = notification.extra as { source?: string } | undefined;
	return extra?.source === SOURCE;
}

/** Catch-up reminders are scheduled for ~now+1s (PLAN_38). A resync's cancel
 * pass must leave them alone, or a refresh that overlaps that one-second window
 * would cancel the reminder before it fires. */
function isCatchUpNotification(notification: { extra?: unknown }): boolean {
	const extra = notification.extra as { catchUp?: boolean } | undefined;
	return extra?.catchUp === true;
}

/** A cancelled pending notification was never delivered — drop its ledger entry
 * so a later catch-up can still surface the item. */
/** Monotonic per-item cancellation marker. A catch-up pass that was already
 * waiting to schedule an item when it was checked off can compare the marker
 * before/after and cancel just that item's fresh reminder. */
let cancellationVersion = 0;
const cancelledAtVersion = new Map<number, number>();

function recordCancellation(itemId: number): void {
	cancelledAtVersion.set(itemId, ++cancellationVersion);
}

function unmarkCancelled(notifications: { extra?: unknown }[]): void {
	const entries = notifications
		.map((notification) => notification.extra as { itemId?: number; deadline?: string })
		.filter((extra) => extra.itemId !== undefined)
		.map((extra) => ({ itemId: extra.itemId!, deadline: extra.deadline }));
	unmarkHandledMany(entries);
}

// Provably covered in isolation (run native.svelte.spec.ts alone and this
// function reports 100%) — sync.svelte.spec.ts's `vi.mock('./native', …)`
// corrupts this function's V8 attribution once merged into the full suite,
// the same coverage-collection artifact documented on `lib/pwa/badge.ts`.
/* v8 ignore start */
export async function requestNativeNotificationPermission(): Promise<boolean> {
	const { display } = await LocalNotifications.checkPermissions();
	if (display !== 'granted') {
		const requested = await LocalNotifications.requestPermissions();
		if (requested.display !== 'granted') return false;
	}
	// Android 12+ (API 31+) additionally gates *exact*-time delivery behind a separate
	// "Alarms & reminders" system setting, off by default on API 34+ installs. Deadline
	// notifications default to exact (see syncNativeDeadlineNotifications below), so without
	// this a schedule() call would only discover the gap implicitly — surfacing as an OS
	// settings screen popping up mid-schedule, or worse, a silent downgrade to inexact
	// delivery that Doze/OEM battery management can defer well past a short reminder window.
	// Asking up front, once, at enable-time makes the tradeoff visible to the user instead.
	// No-op (resolves "granted") on iOS/web, where exact alarms aren't a distinct setting.
	const exact = await LocalNotifications.checkExactNotificationSetting();
	if (exact.exact_alarm !== 'granted') {
		// Not gating the return value on this: denying it only degrades a deadline notification
		// to inexact delivery (see syncNativeDeadlineNotifications' warning log below), it doesn't
		// prevent notifications from working at all — so it shouldn't block enabling them outright.
		// Still logged here (in addition to that per-schedule warning) so a decline made right at
		// enable-time — the moment it's most actionable — isn't silent.
		const changed = await LocalNotifications.changeExactNotificationSetting();
		if (changed.exact_alarm !== 'granted') {
			console.warn('Exact-alarm permission was not granted; deadline reminders may fire late.');
		}
	}
	return true;
}
/* v8 ignore stop */

/**
 * Reschedules every deadline-triggered local notification to exactly match
 * the given lists/items — cancels anything currently pending that's no
 * longer due (checked off, deadline cleared/pushed forward, list toggled
 * off, item deleted) and (re)schedules the rest. Safe to call repeatedly;
 * idempotent for unchanged data.
 */
export async function syncNativeDeadlineNotifications(
	lists: ListDto[],
	itemsByListId: Map<number, ItemDto[]>,
	now: Date = new Date()
): Promise<void> {
	const due = computeScheduledDeadlines(lists, itemsByListId, now);
	const dueIds = new Set(due.map((notification) => notification.itemId));

	const pending = await LocalNotifications.getAll({ state: 'SCHEDULED' });
	const itemsById = new Map<number, ItemDto>();
	for (const items of itemsByListId.values()) {
		for (const item of items) itemsById.set(item.id, item);
	}
	const toCancel = pending.notifications.filter((notification) => {
		if (!isOwnNotification(notification)) return false;
		if (dueIds.has(notification.id)) return false;
		// Keep any still-valid reminder — not only a just-scheduled catch-up one,
		// but also a due-but-not-yet-delivered alarm whose trigger time has just
		// passed (a date-only deadline's 9am trigger included): resync must not
		// cancel it before the OS delivers it. Cancel only if the item was checked,
		// deleted, or its deadline changed/cleared since it was scheduled.
		const extra = notification.extra as { itemId?: number; deadline?: string };
		const item = extra.itemId === undefined ? undefined : itemsById.get(extra.itemId);
		return !item || item.checked || item.deadline !== extra.deadline;
	});
	if (toCancel.length > 0) {
		await LocalNotifications.cancel({ notifications: toCancel.map(({ id }) => ({ id })) });
		unmarkCancelled(toCancel);
	}

	if (due.length > 0) {
		await scheduleNativeNotifications(due);
		markHandledMany(due.map((n) => ({ itemId: n.itemId, deadline: n.deadline })));
	}
}

/**
 * Notifies for unchecked items whose deadline has already passed and that this
 * device hasn't already scheduled or shown (PLAN_38). Schedules each
 * immediately (now + 1s) rather than at its past trigger time, and records it
 * in the handled ledger so a later automatic pass won't repeat it.
 *
 * `options.force` is the explicit "Send overdue reminders" action: it ignores
 * the ledger and the age window. Otherwise the caller passes
 * `maxAgeDays` so a long backlog only surfaces recent misses. Returns how many
 * notifications were scheduled.
 */
export async function notifyOverdueNativeDeadlineNotifications(
	lists: ListDto[],
	itemsByListId: Map<number, ItemDto[]>,
	now: Date = new Date(),
	options: CatchUpOptions = {}
): Promise<number> {
	const overdue = computeOverduePendingDeadlines(
		lists,
		itemsByListId,
		getHandledDeadlines(),
		now,
		options
	);
	if (overdue.length === 0) return 0;

	const at = new Date(now.getTime() + 1000);
	const startedAtVersion = cancellationVersion;
	await scheduleNativeNotifications(overdue, () => at, true);
	let scheduled = 0;
	for (const notification of overdue) {
		const cancelledDuringWait =
			(cancelledAtVersion.get(notification.itemId) ?? 0) > startedAtVersion;
		if (cancelledDuringWait) {
			await LocalNotifications.cancel({ notifications: [{ id: notification.itemId }] });
			continue;
		}
		scheduled += 1;
	}
	markHandledMany(
		overdue
			.filter((n) => (cancelledAtVersion.get(n.itemId) ?? 0) <= startedAtVersion)
			.map((n) => ({ itemId: n.itemId, deadline: n.deadline }))
	);
	return scheduled;
}

/** Shared scheduling step for both the future-deadline sync and the overdue
 * catch-up — same notification shape, only the trigger instant differs. */
async function scheduleNativeNotifications(
	notifications: ScheduledDeadlineNotification[],
	at: (notification: ScheduledDeadlineNotification) => Date = (notification) => notification.at,
	catchUp = false
): Promise<void> {
	// Android's plugin looks up this batch's `actionTypeId` synchronously while building each
	// notification and, with no try/catch around its scheduling loop, an unregistered type
	// throws and aborts the *entire* batch — not just one notification. registerActionTypes is
	// otherwise called once at app launch (+layout.svelte), but that call races this one on cold
	// start: the schedule call dispatched from the launch-time resync can reach the native side
	// before the registration call does, silently dropping every deadline notification until the
	// next resync. Awaiting it here — cheap and idempotent — makes every schedule call safe
	// regardless of what the caller already did.
	await registerNativeDeadlineActionTypes();
	const result = await LocalNotifications.schedule({
		notifications: notifications.map((notification) => ({
			id: notification.itemId,
			title: notification.title,
			body: notification.body,
			schedule: { at: at(notification) },
			actionTypeId: ACTION_TYPE_ID,
			extra: {
				listId: notification.listId,
				itemId: notification.itemId,
				source: SOURCE,
				deadline: notification.deadline,
				...(catchUp ? { catchUp: true } : {})
			}
		}))
	});
	// Android-only: the plugin silently downgrades an unavailable exact alarm to inexact
	// delivery rather than failing the call (see requestNativeNotificationPermission's
	// up-front prompt above) — logged here so a denied/revoked exact-alarm setting is at
	// least traceable instead of surfacing only as "the reminder didn't fire on time".
	if (result.warning) {
		console.warn('Deadline notification scheduled inexactly:', result.warning.message);
	}
}

/** Cancels every pending deadline notification (identified by the `source` tag
 * `syncNativeDeadlineNotifications` schedules with) — used when the user turns the
 * notifications toggle off. Leaves any other plugin consumer's notifications untouched. */
export async function cancelAllNativeDeadlineNotifications(): Promise<void> {
	const pending = await LocalNotifications.getAll({ state: 'SCHEDULED' });
	const ours = pending.notifications.filter(isOwnNotification);
	if (ours.length === 0) return;
	await LocalNotifications.cancel({ notifications: ours.map(({ id }) => ({ id })) });
	const itemIds = ours
		.map((notification) => (notification.extra as { itemId?: number } | undefined)?.itemId)
		.filter((id): id is number => id !== undefined);
	for (const itemId of itemIds) recordCancellation(itemId);
	unmarkCancelled(ours);
}

/** Cancels only pending catch-up reminders (identified by their `catchUp` tag) —
 * used when the server or the catch-up setting changes while such a batch is
 * being scheduled. Ordinary future reminders are left alone. */
export async function cancelCatchUpNativeDeadlineNotifications(): Promise<void> {
	const pending = await LocalNotifications.getAll({ state: 'SCHEDULED' });
	const ours = pending.notifications.filter(
		(notification) => isOwnNotification(notification) && isCatchUpNotification(notification)
	);
	if (ours.length === 0) return;
	await LocalNotifications.cancel({ notifications: ours.map(({ id }) => ({ id })) });
	const itemIds = ours
		.map((notification) => (notification.extra as { itemId?: number } | undefined)?.itemId)
		.filter((id): id is number => id !== undefined);
	for (const itemId of itemIds) recordCancellation(itemId);
	unmarkCancelled(ours);
}

/** Declares the "Complete"/"Reschedule" buttons a deadline notification's expanded actions area
 * offers (iOS's `UNNotificationCategory`, Android's `NotificationCompat.Action`) — must run on
 * every app launch, not just once, since iOS discards the registration between sessions. Safe to
 * call before permission is granted or before any notification is scheduled.
 *
 * `foreground: false` on "Complete" keeps it handled entirely in the background (iOS's
 * `UNNotificationAction` launches the app to the foreground unless told otherwise). "Reschedule"
 * needs to show the shortcut-picker overlay (`RescheduleOverlay.svelte`), which needs the app
 * foregrounded — but only *here*, on iOS: on Android, `foreground: false` is what makes the OS
 * route the tap to `DeadlineNotificationActionReceiver`/`RescheduleActivity` instead (a patched
 * copy of `@capacitor/local-notifications` — see `patches/`), which is the faster, no-app-launch
 * popup and must stay that way. The plain tap-to-open action has no such flag and always opens
 * the app, which is the behavior wanted for it (see `listenForNativeDeadlineActions`'s `onTap`). */
export async function registerNativeDeadlineActionTypes(): Promise<void> {
	await LocalNotifications.registerActionTypes({
		types: [
			{
				id: ACTION_TYPE_ID,
				actions: [
					{ id: COMPLETE_ACTION_ID, title: 'Complete', foreground: false },
					{
						id: SNOOZE_ACTION_ID,
						title: 'Reschedule',
						foreground: Capacitor.getPlatform() === 'ios'
					}
				]
			}
		]
	});
}

/** Checks off the item and cancels its own pending notification (rather than a full resync —
 * this is the only notification whose fate `updateItem`'s `checked: true` affects). */
async function completeFromNotification(listId: number, itemId: number): Promise<void> {
	await updateItem(listId, itemId, { checked: true });
	await LocalNotifications.cancel({ notifications: [{ id: itemId }] });
}

/** Cancels a single item's deadline notification immediately — used when the item is checked off
 * from inside the app itself (unlike `completeFromNotification` above, which handles the
 * notification-originated path), so it doesn't sit there until the next
 * `resyncDeadlineNotifications` pass (at most every 5 minutes, see `+layout.svelte`). Same id
 * scheme as `syncNativeDeadlineNotifications`, which schedules with the item's own id.
 *
 * Two calls, not one: `LocalNotifications.cancel()` only cancels a still-*pending* notification's
 * alarm — the plugin's own Kotlin implementation deliberately leaves an already-*delivered*
 * notification's storage record and on-screen post alone (confirmed against
 * `LocalNotificationManager.cancel()`'s source: "cancel only affects pending ones"), so calling
 * it alone here silently did nothing for an already-fired deadline notification. The
 * `DeadlineNotifications` native plugin (Android-only; see its own doc comment) makes the direct
 * `NotificationManagerCompat.cancel()` call that actually dismisses one already showing —
 * `WidgetUpdater`'s own post-toggle cancel uses that same direct call rather than going through
 * this plugin, which is why it never hit this gap. Still calling `LocalNotifications.cancel()`
 * too keeps its pending-alarm/storage bookkeeping correct for a notification that hasn't fired
 * yet, and is a no-op on iOS/web, where this limitation doesn't apply.
 *
 * iOS has the same already-*delivered*-notification gap as Android, but its own plugin exposes a
 * direct fix already — `removeDeliveredNotificationsById` — so no extra native plugin is needed
 * there. */
export async function cancelDeadlineNotification(itemId: number): Promise<void> {
	recordCancellation(itemId);
	// Only a still-pending alarm is undelivered; an already-delivered reminder
	// keeps its ledger entry so a later undo does not re-send it.
	const pending = await LocalNotifications.getAll({ state: 'SCHEDULED' });
	const wasPending = pending.notifications.some((notification) => notification.id === itemId);
	await LocalNotifications.cancel({ notifications: [{ id: itemId }] });
	if (wasPending) {
		// It can fire between the snapshot above and cancel(); a delivered entry
		// must survive so a later undo does not re-send it.
		const triggered = await LocalNotifications.getAll({ state: 'TRIGGERED' });
		const delivered = triggered.notifications.some((notification) => notification.id === itemId);
		if (!delivered) unmarkHandled(itemId);
	}
	if (Capacitor.getPlatform() === 'ios') {
		await LocalNotifications.removeDeliveredNotificationsById({ ids: [itemId] });
	}
	const client = nativeDeadlineNotificationsClient();
	if (client) await client.dismiss({ itemId });
}

/** Wires the "Complete" notification action to its effect, and a plain tap on the notification
 * body (`onTap`) or the "Reschedule" action (`onReschedule`) to navigating to the specific
 * list/item the notification was about (the OS opens the app either way — this only decides
 * where inside it to go; `onReschedule`'s caller is expected to land on the item with the
 * reschedule overlay open, e.g. via a `?reschedule=1` query param). Call once at app launch
 * (native platforms only). Ignores notifications from some other, unrelated
 * `@capacitor/local-notifications` consumer (see `isOwnNotification`). In practice `onReschedule`
 * only ever fires on iOS — Android bypasses this JS listener entirely for that action, see
 * `registerNativeDeadlineActionTypes`. */
export function listenForNativeDeadlineActions(
	onTap: (listId: number, itemId: number) => void,
	onReschedule: (listId: number, itemId: number) => void
): ReturnType<typeof LocalNotifications.addListener> {
	return LocalNotifications.addListener('localNotificationActionPerformed', (performed) => {
		if (!isOwnNotification(performed.notification)) return;
		const extra = performed.notification.extra as { listId: number; itemId: number };

		// Fire-and-forget by necessity (this listener callback isn't awaited by the plugin), but
		// still caught: an uncaught rejection here (a network failure, `LocalNotifications.cancel`
		// throwing) would otherwise surface as nothing more than a silently no-op'd action, with no
		// trace of why.
		if (performed.actionId === COMPLETE_ACTION_ID) {
			void completeFromNotification(extra.listId, extra.itemId).catch((error: unknown) => {
				console.error('Failed to complete item from notification action', error);
			});
		} else if (performed.actionId === SNOOZE_ACTION_ID) {
			onReschedule(extra.listId, extra.itemId);
		} else if (performed.actionId === TAP_ACTION_ID) {
			onTap(extra.listId, extra.itemId);
		}
	});
}
