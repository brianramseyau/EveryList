import { Capacitor } from '@capacitor/core';
import { DEADLINE_CATCH_UP_MAX_AGE_DAYS } from '@everylist/shared';
import type { ItemDto } from '@everylist/shared';
import { apiPost } from '$lib/api/client';
import { getToken } from '$lib/api/token';
import { fetchLists } from '$lib/api/lists';
import { fetchItems } from '$lib/api/items';
import { isDesktop } from '$lib/platform/desktop';
import { serverIdentity } from './handled';
import {
	cancelAllNativeDeadlineNotifications,
	cancelCatchUpNativeDeadlineNotifications,
	notifyOverdueNativeDeadlineNotifications,
	requestNativeNotificationPermission,
	syncNativeDeadlineNotifications
} from './native';
import {
	cancelAllElectronDeadlineNotifications,
	notifyOverdueElectronDeadlineNotifications,
	requestElectronNotificationPermission,
	syncElectronDeadlineNotifications
} from './electron';
import {
	getSubscriptionId,
	isPushSupported,
	isSubscribed,
	requestPermissionAndSubscribe,
	unsubscribe
} from '$lib/pwa/push';

const PREFERENCE_KEY = 'everylist:deadline-notifications-enabled';
const CATCH_UP_PREFERENCE_KEY = 'everylist:deadline-overdue-catchup';

function hasStorage(): boolean {
	return typeof window !== 'undefined';
}

export type NotificationPlatform = 'native' | 'electron' | 'web' | 'unsupported';

export function notificationPlatform(): NotificationPlatform {
	if (Capacitor.isNativePlatform()) return 'native';
	if (isDesktop()) return 'electron';
	if (isPushSupported()) return 'web';
	return 'unsupported';
}

/** Fetches every deadline-enabled list's items — shared by the resync and
 * catch-up passes so both see exactly the same data. */
async function loadDeadlineItems(): Promise<{
	lists: Awaited<ReturnType<typeof fetchLists>>;
	itemsByListId: Map<number, ItemDto[]>;
}> {
	const lists = await fetchLists();
	const accessibleLists: typeof lists = [];

	const itemsByListId = new Map<number, ItemDto[]>();
	for (const list of lists) {
		if (list.useDeadline !== true) continue;
		try {
			itemsByListId.set(list.id, await fetchItems(list.id));
			accessibleLists.push(list);
		} catch (error) {
			// A list deleted/permission-revoked between the list fetch and its item
			// fetch (404) must not block every other list's reminders — and must not
			// be treated as an empty list (which would cancel its pending alarms).
			if ((error as { status?: number }).status !== 404) throw error;
		}
	}

	return { lists: accessibleLists, itemsByListId };
}

/** Fetches every deadline-enabled list's items and reschedules native/Electron
 * local notifications to match — a no-op on the web platform, which relies on
 * server-driven Web Push instead. Safe to call repeatedly (app resume, after
 * a sync, after toggling a list's useDeadline). */
export async function resyncDeadlineNotifications(now?: Date): Promise<void> {
	const platform = notificationPlatform();
	if (platform !== 'native' && platform !== 'electron') return;

	const server = serverIdentity();
	const { lists, itemsByListId } = await loadDeadlineItems();
	// A server switch during the fetch must not write A's items into B's ledger.
	if (serverIdentity() !== server) return;

	// Read the clock *after* the fetch: a slow load that starts just before a
	// date-only deadline's 9am trigger and ends just after it must not treat the
	// reminder as still-future and schedule a past-instant notification. Callers
	// can still inject an explicit `now` (tests).
	const effectiveNow = now ?? new Date();
	if (platform === 'native') {
		await syncNativeDeadlineNotifications(lists, itemsByListId, effectiveNow);
	} else {
		syncElectronDeadlineNotifications(lists, itemsByListId, effectiveNow);
	}
}

export interface CatchUpDeadlineOptions {
	/** The explicit "Send overdue reminders" action: every overdue item,
	 * regardless of the handled ledger or the 7-day window. */
	manual?: boolean;
	now?: Date;
}

/**
 * Notifies for unchecked items whose deadline has already passed and were not
 * (per-platform) already notified — see
 * PLAN_38_PHASE_OVERDUE_NOTIFICATION_CATCHUP.md. Native/Electron use the
 * on-device handled ledger; the PWA asks the server, whose send log is the
 * only place that can tell whether a normal Web Push already reached this
 * device. Automatic callers leave `manual` false so only items within the
 * shared catch-up window are included. Returns how many notifications were
 * sent/shown.
 */
export async function catchUpDeadlineNotifications(
	options: CatchUpDeadlineOptions = {}
): Promise<number> {
	const platform = notificationPlatform();
	const { manual = false, now } = options;
	// Bind this pass to the server it started against. Settings can change the
	// server with client-side navigation, so a fetch or schedule that resumes
	// after a switch must not record A's items under B's ledger namespace.
	const server = serverIdentity();
	const token = getToken();

	if (platform === 'native') {
		const { lists, itemsByListId } = await loadDeadlineItems();
		// Preferences/server/session can change while the fetch above is in flight —
		// check again at the delivery boundary so we don't schedule after logout.
		if (serverIdentity() !== server) return 0;
		if (getToken() !== token) return 0;
		if (!getDeadlineNotificationsPreference()) return 0;
		if (!manual && !getOverdueCatchUpPreference()) return 0;
		const count = await notifyOverdueNativeDeadlineNotifications(
			lists,
			itemsByListId,
			now ?? new Date(),
			manual ? { force: true } : { maxAgeDays: DEADLINE_CATCH_UP_MAX_AGE_DAYS }
		);
		// The same changes can land while `registerActionTypes`/`schedule` are in
		// flight. Cancel the just-added batch if so.
		if (serverIdentity() !== server || getToken() !== token) {
			await cancelCatchUpNativeDeadlineNotifications();
			return 0;
		}
		if (!getDeadlineNotificationsPreference()) {
			await cancelAllNativeDeadlineNotifications();
			return 0;
		}
		if (!manual && !getOverdueCatchUpPreference()) {
			await cancelCatchUpNativeDeadlineNotifications();
			return 0;
		}
		return count;
	}

	if (platform === 'electron') {
		const { lists, itemsByListId } = await loadDeadlineItems();
		if (serverIdentity() !== server) return 0;
		if (getToken() !== token) return 0;
		if (!getDeadlineNotificationsPreference()) return 0;
		if (!manual && !getOverdueCatchUpPreference()) return 0;
		return notifyOverdueElectronDeadlineNotifications(
			lists,
			itemsByListId,
			now ?? new Date(),
			manual ? { force: true } : { maxAgeDays: DEADLINE_CATCH_UP_MAX_AGE_DAYS }
		);
	}

	if (platform !== 'web' || !isSubscribed()) return 0;
	if (!getDeadlineNotificationsPreference()) return 0;
	if (!manual && !getOverdueCatchUpPreference()) return 0;

	const postCatchUp = () =>
		apiPost<{ sent: number }>('/api/v1/push/catch-up', {
			subscriptionId: getSubscriptionId() ?? undefined,
			force: manual
		});

	try {
		return (await postCatchUp()).sent;
	} catch (error) {
		// The stored subscription id can belong to a previous account on this
		// device (logout does not clear it, and login does not replace it). The
		// server's ownership check answers 404; re-register this device for the
		// signed-in user and retry once.
		const status = (error as { status?: number }).status;
		if (status === 404 && getDeadlineNotificationsPreference()) {
			if (await requestPermissionAndSubscribe()) {
				// Re-subscribing is async; prefs may have been turned off meanwhile.
				if (!getDeadlineNotificationsPreference()) return 0;
				if (!manual && !getOverdueCatchUpPreference()) return 0;
				return (await postCatchUp()).sent;
			}
		}
		throw error;
	}
}

/**
 * Requests platform permission and, for native/Electron, does an initial
 * schedule sync; for web, subscribes to Web Push. Returns whether it ended
 * up enabled — `false` both when permission is denied and when an
 * otherwise-granted attempt fails partway (network error fetching
 * lists/items, a plugin call rejecting, etc.), so a caller never has to
 * catch this itself. The preference is only persisted once the platform's
 * mechanism is actually confirmed working — persisting it first (before the
 * resync/subscribe settles) would leave the toggle showing "on" with
 * nothing actually scheduled if that step then failed.
 */
export async function enableDeadlineNotifications(): Promise<boolean> {
	const platform = notificationPlatform();

	try {
		if (platform === 'native') {
			const granted = await requestNativeNotificationPermission();
			if (!granted) return false;
			await resyncDeadlineNotifications();
			setDeadlineNotificationsPreference(true);
			await catchUpIfEnabled();
			return true;
		}

		if (platform === 'electron') {
			const granted = await requestElectronNotificationPermission();
			if (!granted) return false;
			// Resynced *before* turning on background-run: if this throws (a network failure
			// fetching lists/items), the catch below returns false with background-run never
			// having been enabled — no inconsistent state where the desktop app is quietly
			// running in the tray with nothing actually scheduled and the toggle showing off.
			await resyncDeadlineNotifications();
			await window.everylistDesktop?.setBackgroundRun(true);
			setDeadlineNotificationsPreference(true);
			await catchUpIfEnabled();
			return true;
		}

		if (platform !== 'web') return false;
		const subscribed = await requestPermissionAndSubscribe();
		if (subscribed) {
			setDeadlineNotificationsPreference(true);
			await catchUpIfEnabled();
		}
		return subscribed;
	} catch {
		// A network failure fetching lists/items (native/Electron) or subscribing (web) — the
		// preference is never persisted above this point, so the toggle correctly falls back
		// to "off" rather than claiming success with nothing actually scheduled.
		return false;
	}
}

/** Runs one automatic catch-up after a successful enable — so a device that
 * just re-enabled notifications (e.g. after a factory reset) surfaces its
 * recent overdue items right away rather than waiting for the next app open.
 * Swallows its own failure: the enable itself already succeeded, so a network
 * blip here must not turn the toggle back off. */
async function catchUpIfEnabled(): Promise<void> {
	if (!getOverdueCatchUpPreference()) return;
	await catchUpDeadlineNotifications().catch(() => {});
}

export async function disableDeadlineNotifications(): Promise<void> {
	const platform = notificationPlatform();

	if (platform === 'native') {
		await cancelAllNativeDeadlineNotifications();
	} else if (platform === 'electron') {
		cancelAllElectronDeadlineNotifications();
		await window.everylistDesktop?.setBackgroundRun(false);
	} else if (platform === 'web') {
		await unsubscribe();
	}

	setDeadlineNotificationsPreference(false);
}

/** The Settings toggle's persisted on/off state — same local-preference
 * pattern as `shake.ts`'s `getShakeToUndoPreference`, since native/Electron
 * have no cheap synchronous "is enabled" signal of their own (it'd mean an
 * async plugin/permission call on every render). */
export function getDeadlineNotificationsPreference(): boolean {
	if (!hasStorage()) return false;
	return window.localStorage.getItem(PREFERENCE_KEY) === 'on';
}

function setDeadlineNotificationsPreference(enabled: boolean): void {
	if (!hasStorage()) return;
	window.localStorage.setItem(PREFERENCE_KEY, enabled ? 'on' : 'off');
}

/** The "Remind me of overdue items when I open the app" sub-setting. Defaults
 * on (unlike the parent notification setting) once notifications are enabled —
 * it's the behaviour that closes the reset/reopen gap — and only an explicit
 * "off" turns it off. Lives per device, same localStorage pattern as above. */
export function getOverdueCatchUpPreference(): boolean {
	if (!hasStorage()) return true;
	return window.localStorage.getItem(CATCH_UP_PREFERENCE_KEY) !== 'off';
}

export function setOverdueCatchUpPreference(enabled: boolean): void {
	if (!hasStorage()) return;
	window.localStorage.setItem(CATCH_UP_PREFERENCE_KEY, enabled ? 'on' : 'off');
}

/** Whether the layout should run the automatic catch-up on launch/resume —
 * only for a logged-in user who has notifications on and hasn't turned the
 * catch-up sub-setting off. Kept as its own helper so the gating is testable
 * without mounting the root layout. */
/** Whether an auth transition should trigger a fresh catch-up pass — true only
 * when a logged-out session becomes logged in (launch already covers an
 * authenticated start). */
export function shouldCatchUpAfterLogin(wasLoggedIn: boolean, nowLoggedIn: boolean): boolean {
	return !wasLoggedIn && nowLoggedIn;
}

export function shouldAutoCatchUpDeadlineNotifications(loggedIn: boolean): boolean {
	return loggedIn && getDeadlineNotificationsPreference() && getOverdueCatchUpPreference();
}
