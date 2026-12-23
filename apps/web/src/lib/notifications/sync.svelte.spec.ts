import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: vi.fn() } }));
vi.mock('$lib/platform/desktop', () => ({ isDesktop: vi.fn() }));
vi.mock('$lib/api/lists', () => ({ fetchLists: vi.fn() }));
vi.mock('$lib/api/items', () => ({ fetchItems: vi.fn() }));
vi.mock('$lib/api/client', () => ({ apiPost: vi.fn() }));
vi.mock('./native', () => ({
	requestNativeNotificationPermission: vi.fn(),
	syncNativeDeadlineNotifications: vi.fn(),
	notifyOverdueNativeDeadlineNotifications: vi.fn(),
	cancelCatchUpNativeDeadlineNotifications: vi.fn(),
	cancelAllNativeDeadlineNotifications: vi.fn()
}));
vi.mock('./electron', () => ({
	requestElectronNotificationPermission: vi.fn(),
	syncElectronDeadlineNotifications: vi.fn(),
	notifyOverdueElectronDeadlineNotifications: vi.fn(),
	cancelAllElectronDeadlineNotifications: vi.fn()
}));
vi.mock('$lib/pwa/push', () => ({
	isPushSupported: vi.fn(),
	isSubscribed: vi.fn(),
	getSubscriptionId: vi.fn(),
	requestPermissionAndSubscribe: vi.fn(),
	unsubscribe: vi.fn()
}));

const { Capacitor } = await import('@capacitor/core');
const { isDesktop } = await import('$lib/platform/desktop');
const { fetchLists } = await import('$lib/api/lists');
const { fetchItems } = await import('$lib/api/items');
const { apiPost } = await import('$lib/api/client');
const native = await import('./native');
const electron = await import('./electron');
const push = await import('$lib/pwa/push');
const {
	notificationPlatform,
	resyncDeadlineNotifications,
	catchUpDeadlineNotifications,
	enableDeadlineNotifications,
	disableDeadlineNotifications,
	getDeadlineNotificationsPreference,
	getOverdueCatchUpPreference,
	setOverdueCatchUpPreference,
	shouldAutoCatchUpDeadlineNotifications,
	shouldCatchUpAfterLogin
} = await import('./sync');

function reset() {
	vi.clearAllMocks();
	vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
	vi.mocked(isDesktop).mockReturnValue(false);
	vi.mocked(push.isPushSupported).mockReturnValue(false);
	vi.mocked(push.isSubscribed).mockReturnValue(false);
	vi.mocked(push.getSubscriptionId).mockReturnValue(null);
	vi.mocked(apiPost).mockResolvedValue({ sent: 0 });
	window.localStorage.removeItem('everylist:deadline-notifications-enabled');
	window.localStorage.removeItem('everylist:deadline-overdue-catchup');
	window.localStorage.removeItem('everylist:serverUrl');
	window.localStorage.removeItem('everylist:token');
	Reflect.deleteProperty(window, 'everylistDesktop');
}

afterEach(reset);
reset();

describe('notificationPlatform', () => {
	it('prefers native over everything else', () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(isDesktop).mockReturnValue(true);
		expect(notificationPlatform()).toBe('native');
	});

	it('is electron when desktop and not native', () => {
		vi.mocked(isDesktop).mockReturnValue(true);
		expect(notificationPlatform()).toBe('electron');
	});

	it('is web when push is supported and neither native nor desktop', () => {
		vi.mocked(push.isPushSupported).mockReturnValue(true);
		expect(notificationPlatform()).toBe('web');
	});

	it('is unsupported otherwise', () => {
		expect(notificationPlatform()).toBe('unsupported');
	});
});

describe('resyncDeadlineNotifications', () => {
	it('is a no-op on web/unsupported', async () => {
		await resyncDeadlineNotifications();
		expect(fetchLists).not.toHaveBeenCalled();
	});

	it("fetches deadline-enabled lists' items and syncs native", async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(fetchLists).mockResolvedValue([
			{ id: 1, useDeadline: true },
			{ id: 2, useDeadline: false }
		] as never);
		vi.mocked(fetchItems).mockResolvedValue([{ id: 10 }] as never);

		const now = new Date(2026, 8, 5);
		await resyncDeadlineNotifications(now);

		expect(fetchItems).toHaveBeenCalledWith(1);
		expect(fetchItems).not.toHaveBeenCalledWith(2);
		expect(native.syncNativeDeadlineNotifications).toHaveBeenCalledWith(
			[{ id: 1, useDeadline: true }],
			new Map([[1, [{ id: 10 }]]]),
			now
		);
	});

	it('skips a list that 404s during the item fetch but still syncs the rest', async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(fetchLists).mockResolvedValue([
			{ id: 1, useDeadline: true },
			{ id: 2, useDeadline: true }
		] as never);
		vi.mocked(fetchItems).mockImplementation(async (id: number) => {
			if (id === 1) throw Object.assign(new Error('gone'), { status: 404 });
			return [{ id: 22 }] as never;
		});

		await resyncDeadlineNotifications();

		expect(native.syncNativeDeadlineNotifications).toHaveBeenCalledWith(
			[{ id: 2, useDeadline: true }],
			new Map([[2, [{ id: 22 }]]]),
			expect.any(Date)
		);
	});

	it('still rejects the resync on a non-404 item-fetch failure', async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(fetchLists).mockResolvedValue([{ id: 1, useDeadline: true }] as never);
		vi.mocked(fetchItems).mockRejectedValue(Object.assign(new Error('boom'), { status: 500 }));

		await expect(resyncDeadlineNotifications()).rejects.toMatchObject({ status: 500 });
	});

	it('aborts the resync if the server changes while loading', async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(fetchLists).mockImplementation(async () => {
			window.localStorage.setItem('everylist:serverUrl', 'https://b.example.com');
			return [{ id: 1, useDeadline: true }] as never;
		});
		vi.mocked(fetchItems).mockResolvedValue([]);
		window.localStorage.setItem('everylist:serverUrl', 'https://a.example.com');

		await resyncDeadlineNotifications();

		expect(native.syncNativeDeadlineNotifications).not.toHaveBeenCalled();
	});

	it('evaluates the clock after loading items so a slow fetch crossing 9am uses the later time', async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.useFakeTimers();
		try {
			const beforeNine = new Date(2026, 8, 5, 8, 59, 50);
			const afterNine = new Date(2026, 8, 5, 9, 0, 10);
			vi.setSystemTime(beforeNine);
			vi.mocked(fetchLists).mockImplementation(async () => {
				vi.setSystemTime(afterNine);
				return [{ id: 1, useDeadline: true }] as never;
			});
			vi.mocked(fetchItems).mockResolvedValue([]);

			await resyncDeadlineNotifications();

			expect(native.syncNativeDeadlineNotifications).toHaveBeenCalledWith(
				[{ id: 1, useDeadline: true }],
				new Map([[1, []]]),
				afterNine
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it('syncs electron instead of native when on desktop', async () => {
		vi.mocked(isDesktop).mockReturnValue(true);
		vi.mocked(fetchLists).mockResolvedValue([{ id: 1, useDeadline: true }] as never);
		vi.mocked(fetchItems).mockResolvedValue([] as never);

		await resyncDeadlineNotifications();

		expect(electron.syncElectronDeadlineNotifications).toHaveBeenCalled();
		expect(native.syncNativeDeadlineNotifications).not.toHaveBeenCalled();
	});
});

describe('enableDeadlineNotifications', () => {
	it('native: requests permission, syncs, and persists the preference', async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(native.requestNativeNotificationPermission).mockResolvedValue(true);
		vi.mocked(fetchLists).mockResolvedValue([]);

		expect(await enableDeadlineNotifications()).toBe(true);
		expect(getDeadlineNotificationsPreference()).toBe(true);
	});

	it('native: false and no preference change when permission is denied', async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(native.requestNativeNotificationPermission).mockResolvedValue(false);

		expect(await enableDeadlineNotifications()).toBe(false);
		expect(getDeadlineNotificationsPreference()).toBe(false);
	});

	it('native: false and no preference change when the resync fails partway (e.g. a network error)', async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(native.requestNativeNotificationPermission).mockResolvedValue(true);
		vi.mocked(fetchLists).mockRejectedValue(new Error('network down'));

		expect(await enableDeadlineNotifications()).toBe(false);
		expect(getDeadlineNotificationsPreference()).toBe(false);
	});

	it('electron: requests permission, syncs, persists the preference, and enables tray background-run', async () => {
		vi.mocked(isDesktop).mockReturnValue(true);
		vi.mocked(electron.requestElectronNotificationPermission).mockResolvedValue(true);
		vi.mocked(fetchLists).mockResolvedValue([]);
		const setBackgroundRun = vi.fn().mockResolvedValue(undefined);
		window.everylistDesktop = {
			version: '1.0.0',
			platform: 'darwin',
			checkForUpdate: vi.fn(),
			setBackgroundRun
		};

		expect(await enableDeadlineNotifications()).toBe(true);
		expect(getDeadlineNotificationsPreference()).toBe(true);
		expect(setBackgroundRun).toHaveBeenCalledWith(true);
	});

	it('electron: does not throw when the desktop bridge is absent', async () => {
		vi.mocked(isDesktop).mockReturnValue(true);
		vi.mocked(electron.requestElectronNotificationPermission).mockResolvedValue(true);
		vi.mocked(fetchLists).mockResolvedValue([]);

		expect(await enableDeadlineNotifications()).toBe(true);
	});

	it('electron: false when permission is denied', async () => {
		vi.mocked(isDesktop).mockReturnValue(true);
		vi.mocked(electron.requestElectronNotificationPermission).mockResolvedValue(false);

		expect(await enableDeadlineNotifications()).toBe(false);
	});

	it('web: subscribes to push and persists the preference on success', async () => {
		vi.mocked(push.isPushSupported).mockReturnValue(true);
		vi.mocked(push.requestPermissionAndSubscribe).mockResolvedValue(true);

		expect(await enableDeadlineNotifications()).toBe(true);
		expect(getDeadlineNotificationsPreference()).toBe(true);
	});

	it('web: does not persist the preference when subscribe fails', async () => {
		vi.mocked(push.isPushSupported).mockReturnValue(true);
		vi.mocked(push.requestPermissionAndSubscribe).mockResolvedValue(false);

		expect(await enableDeadlineNotifications()).toBe(false);
		expect(getDeadlineNotificationsPreference()).toBe(false);
	});

	it('web: false, not an unhandled rejection, when subscribing throws', async () => {
		vi.mocked(push.isPushSupported).mockReturnValue(true);
		vi.mocked(push.requestPermissionAndSubscribe).mockRejectedValue(new Error('network down'));

		expect(await enableDeadlineNotifications()).toBe(false);
		expect(getDeadlineNotificationsPreference()).toBe(false);
	});

	it('unsupported: false', async () => {
		expect(await enableDeadlineNotifications()).toBe(false);
	});
});

describe('disableDeadlineNotifications', () => {
	it('native: cancels pending notifications and clears the preference', async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		window.localStorage.setItem('everylist:deadline-notifications-enabled', 'on');

		await disableDeadlineNotifications();

		expect(native.cancelAllNativeDeadlineNotifications).toHaveBeenCalled();
		expect(getDeadlineNotificationsPreference()).toBe(false);
	});

	it('electron: clears timers, the preference, and disables tray background-run', async () => {
		vi.mocked(isDesktop).mockReturnValue(true);
		const setBackgroundRun = vi.fn().mockResolvedValue(undefined);
		window.everylistDesktop = {
			version: '1.0.0',
			platform: 'darwin',
			checkForUpdate: vi.fn(),
			setBackgroundRun
		};

		await disableDeadlineNotifications();

		expect(electron.cancelAllElectronDeadlineNotifications).toHaveBeenCalled();
		expect(setBackgroundRun).toHaveBeenCalledWith(false);
	});

	it('web: unsubscribes and clears the preference', async () => {
		vi.mocked(push.isPushSupported).mockReturnValue(true);

		await disableDeadlineNotifications();

		expect(push.unsubscribe).toHaveBeenCalled();
	});

	it('unsupported: just clears the preference, no platform call', async () => {
		window.localStorage.setItem('everylist:deadline-notifications-enabled', 'on');

		await disableDeadlineNotifications();

		expect(native.cancelAllNativeDeadlineNotifications).not.toHaveBeenCalled();
		expect(electron.cancelAllElectronDeadlineNotifications).not.toHaveBeenCalled();
		expect(push.unsubscribe).not.toHaveBeenCalled();
		expect(getDeadlineNotificationsPreference()).toBe(false);
	});
});

describe('getDeadlineNotificationsPreference', () => {
	it('defaults to false', () => {
		expect(getDeadlineNotificationsPreference()).toBe(false);
	});
});

describe('shouldCatchUpAfterLogin', () => {
	it('is true only on a logged-out to logged-in transition', () => {
		expect(shouldCatchUpAfterLogin(false, true)).toBe(true);
		expect(shouldCatchUpAfterLogin(true, true)).toBe(false);
		expect(shouldCatchUpAfterLogin(false, false)).toBe(false);
		expect(shouldCatchUpAfterLogin(true, false)).toBe(false);
	});
});

describe('catchUpDeadlineNotifications', () => {
	beforeEach(() => {
		window.localStorage.setItem('everylist:deadline-notifications-enabled', 'on');
	});

	it('native automatic uses the shared 7-day window and returns the count', async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(fetchLists).mockResolvedValue([{ id: 1, useDeadline: true }] as never);
		vi.mocked(fetchItems).mockResolvedValue([{ id: 10 }] as never);
		vi.mocked(native.notifyOverdueNativeDeadlineNotifications).mockResolvedValue(2);
		const now = new Date(2026, 8, 5);

		expect(await catchUpDeadlineNotifications({ now })).toBe(2);
		expect(native.notifyOverdueNativeDeadlineNotifications).toHaveBeenCalledWith(
			[{ id: 1, useDeadline: true }],
			new Map([[1, [{ id: 10 }]]]),
			now,
			{ maxAgeDays: 7 }
		);
	});

	it('native manual forces and ignores the window', async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(fetchLists).mockResolvedValue([]);
		vi.mocked(native.notifyOverdueNativeDeadlineNotifications).mockResolvedValue(0);
		const now = new Date(2026, 8, 5);

		await catchUpDeadlineNotifications({ manual: true, now });

		expect(native.notifyOverdueNativeDeadlineNotifications).toHaveBeenCalledWith(
			[],
			new Map(),
			now,
			{ force: true }
		);
	});

	it('native automatic evaluates the clock after loading items so a slow fetch crossing 9am catches up', async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(native.notifyOverdueNativeDeadlineNotifications).mockResolvedValue(1);
		vi.useFakeTimers();
		try {
			const beforeNine = new Date(2026, 8, 5, 8, 59, 50);
			const afterNine = new Date(2026, 8, 5, 9, 0, 10);
			vi.setSystemTime(beforeNine);
			vi.mocked(fetchLists).mockImplementation(async () => {
				vi.setSystemTime(afterNine);
				return [{ id: 1, useDeadline: true }] as never;
			});
			vi.mocked(fetchItems).mockResolvedValue([]);

			await catchUpDeadlineNotifications();

			expect(native.notifyOverdueNativeDeadlineNotifications).toHaveBeenCalledWith(
				[{ id: 1, useDeadline: true }],
				new Map([[1, []]]),
				afterNine,
				{ maxAgeDays: 7 }
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it('electron uses the desktop scheduler', async () => {
		vi.mocked(isDesktop).mockReturnValue(true);
		vi.mocked(fetchLists).mockResolvedValue([]);
		vi.mocked(electron.notifyOverdueElectronDeadlineNotifications).mockReturnValue(1);

		expect(await catchUpDeadlineNotifications()).toBe(1);
		expect(electron.notifyOverdueElectronDeadlineNotifications).toHaveBeenCalled();
	});

	it('electron manual forces and ignores the window', async () => {
		vi.mocked(isDesktop).mockReturnValue(true);
		vi.mocked(fetchLists).mockResolvedValue([]);
		vi.mocked(electron.notifyOverdueElectronDeadlineNotifications).mockReturnValue(0);
		const now = new Date(2026, 8, 5);

		await catchUpDeadlineNotifications({ manual: true, now });

		expect(electron.notifyOverdueElectronDeadlineNotifications).toHaveBeenCalledWith(
			[],
			new Map(),
			now,
			{ force: true }
		);
	});

	it('web posts to the catch-up endpoint for this device, returning the sent count', async () => {
		vi.mocked(push.isPushSupported).mockReturnValue(true);
		vi.mocked(push.isSubscribed).mockReturnValue(true);
		vi.mocked(push.getSubscriptionId).mockReturnValue(7);
		vi.mocked(apiPost).mockResolvedValue({ sent: 3 });

		expect(await catchUpDeadlineNotifications({ manual: true })).toBe(3);
		expect(apiPost).toHaveBeenCalledWith('/api/v1/push/catch-up', {
			subscriptionId: 7,
			force: true
		});
	});

	it('web automatic sends force false', async () => {
		vi.mocked(push.isPushSupported).mockReturnValue(true);
		vi.mocked(push.isSubscribed).mockReturnValue(true);
		vi.mocked(push.getSubscriptionId).mockReturnValue(null);

		await catchUpDeadlineNotifications();

		expect(apiPost).toHaveBeenCalledWith('/api/v1/push/catch-up', {
			subscriptionId: undefined,
			force: false
		});
	});

	it('aborts native delivery when notifications are disabled while loading', async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(fetchLists).mockImplementation(async () => {
			window.localStorage.removeItem('everylist:deadline-notifications-enabled');
			return [{ id: 1, useDeadline: true }] as never;
		});
		vi.mocked(fetchItems).mockResolvedValue([]);

		expect(await catchUpDeadlineNotifications()).toBe(0);
		expect(native.notifyOverdueNativeDeadlineNotifications).not.toHaveBeenCalled();
	});

	it('aborts electron delivery when notifications are disabled while loading', async () => {
		vi.mocked(isDesktop).mockReturnValue(true);
		vi.mocked(fetchLists).mockImplementation(async () => {
			window.localStorage.removeItem('everylist:deadline-notifications-enabled');
			return [] as never;
		});

		expect(await catchUpDeadlineNotifications()).toBe(0);
		expect(electron.notifyOverdueElectronDeadlineNotifications).not.toHaveBeenCalled();
	});

	it('aborts native delivery when the session changes while loading', async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		window.localStorage.setItem('everylist:token', 'token-a');
		vi.mocked(fetchLists).mockImplementation(async () => {
			window.localStorage.removeItem('everylist:token');
			return [{ id: 1, useDeadline: true }] as never;
		});
		vi.mocked(fetchItems).mockResolvedValue([]);

		expect(await catchUpDeadlineNotifications()).toBe(0);
		expect(native.notifyOverdueNativeDeadlineNotifications).not.toHaveBeenCalled();
	});

	it('aborts electron delivery when the session changes while loading', async () => {
		vi.mocked(isDesktop).mockReturnValue(true);
		window.localStorage.setItem('everylist:token', 'token-a');
		vi.mocked(fetchLists).mockImplementation(async () => {
			window.localStorage.removeItem('everylist:token');
			return [] as never;
		});

		expect(await catchUpDeadlineNotifications()).toBe(0);
		expect(electron.notifyOverdueElectronDeadlineNotifications).not.toHaveBeenCalled();
	});

	it('cancels native catch-up reminders when the session changes during scheduling', async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		window.localStorage.setItem('everylist:token', 'token-a');
		vi.mocked(fetchLists).mockResolvedValue([]);
		vi.mocked(native.notifyOverdueNativeDeadlineNotifications).mockImplementation(async () => {
			window.localStorage.removeItem('everylist:token');
			return 1;
		});

		expect(await catchUpDeadlineNotifications()).toBe(0);
		expect(native.cancelCatchUpNativeDeadlineNotifications).toHaveBeenCalled();
	});

	it('aborts automatic native delivery when the catch-up setting is turned off while loading', async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(fetchLists).mockImplementation(async () => {
			window.localStorage.setItem('everylist:deadline-overdue-catchup', 'off');
			return [{ id: 1, useDeadline: true }] as never;
		});
		vi.mocked(fetchItems).mockResolvedValue([]);

		expect(await catchUpDeadlineNotifications()).toBe(0);
		expect(native.notifyOverdueNativeDeadlineNotifications).not.toHaveBeenCalled();
	});

	it('aborts automatic electron delivery when the catch-up setting is turned off while loading', async () => {
		vi.mocked(isDesktop).mockReturnValue(true);
		vi.mocked(fetchLists).mockImplementation(async () => {
			window.localStorage.setItem('everylist:deadline-overdue-catchup', 'off');
			return [] as never;
		});

		expect(await catchUpDeadlineNotifications()).toBe(0);
		expect(electron.notifyOverdueElectronDeadlineNotifications).not.toHaveBeenCalled();
	});

	it('does not post for web when the catch-up setting is off', async () => {
		vi.mocked(push.isPushSupported).mockReturnValue(true);
		vi.mocked(push.isSubscribed).mockReturnValue(true);
		window.localStorage.setItem('everylist:deadline-overdue-catchup', 'off');

		expect(await catchUpDeadlineNotifications()).toBe(0);
		expect(apiPost).not.toHaveBeenCalled();
	});

	it('aborts native delivery when the server changes while loading', async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(fetchLists).mockImplementation(async () => {
			window.localStorage.setItem('everylist:serverUrl', 'https://b.example.com');
			return [{ id: 1, useDeadline: true }] as never;
		});
		vi.mocked(fetchItems).mockResolvedValue([]);
		window.localStorage.setItem('everylist:serverUrl', 'https://a.example.com');

		expect(await catchUpDeadlineNotifications()).toBe(0);
		expect(native.notifyOverdueNativeDeadlineNotifications).not.toHaveBeenCalled();
	});

	it('aborts electron delivery when the server changes while loading', async () => {
		vi.mocked(isDesktop).mockReturnValue(true);
		vi.mocked(fetchLists).mockImplementation(async () => {
			window.localStorage.setItem('everylist:serverUrl', 'https://b.example.com');
			return [] as never;
		});
		window.localStorage.setItem('everylist:serverUrl', 'https://a.example.com');

		expect(await catchUpDeadlineNotifications()).toBe(0);
		expect(electron.notifyOverdueElectronDeadlineNotifications).not.toHaveBeenCalled();
	});

	it('cancels native catch-up reminders if the server changes during scheduling', async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(fetchLists).mockResolvedValue([]);
		vi.mocked(native.notifyOverdueNativeDeadlineNotifications).mockImplementation(async () => {
			window.localStorage.setItem('everylist:serverUrl', 'https://b.example.com');
			return 1;
		});
		window.localStorage.setItem('everylist:serverUrl', 'https://a.example.com');

		expect(await catchUpDeadlineNotifications()).toBe(0);
		expect(native.cancelCatchUpNativeDeadlineNotifications).toHaveBeenCalled();
	});

	it('cancels native catch-up reminders if the catch-up setting is turned off during scheduling', async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(fetchLists).mockResolvedValue([]);
		vi.mocked(native.notifyOverdueNativeDeadlineNotifications).mockImplementation(async () => {
			window.localStorage.setItem('everylist:deadline-overdue-catchup', 'off');
			return 1;
		});

		expect(await catchUpDeadlineNotifications()).toBe(0);
		expect(native.cancelCatchUpNativeDeadlineNotifications).toHaveBeenCalled();
	});

	it('cancels native reminders if notifications are turned off during scheduling', async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(fetchLists).mockResolvedValue([]);
		vi.mocked(native.notifyOverdueNativeDeadlineNotifications).mockImplementation(async () => {
			window.localStorage.removeItem('everylist:deadline-notifications-enabled');
			return 1;
		});

		expect(await catchUpDeadlineNotifications()).toBe(0);
		expect(native.cancelAllNativeDeadlineNotifications).toHaveBeenCalled();
	});

	it('does not post for web when notifications are disabled', async () => {
		vi.mocked(push.isPushSupported).mockReturnValue(true);
		vi.mocked(push.isSubscribed).mockReturnValue(true);
		window.localStorage.removeItem('everylist:deadline-notifications-enabled');

		expect(await catchUpDeadlineNotifications()).toBe(0);
		expect(apiPost).not.toHaveBeenCalled();
	});

	it('re-registers a stale device subscription on a 404 and retries', async () => {
		vi.mocked(push.isPushSupported).mockReturnValue(true);
		vi.mocked(push.isSubscribed).mockReturnValue(true);
		vi.mocked(push.getSubscriptionId).mockReturnValue(7);
		vi.mocked(push.requestPermissionAndSubscribe).mockResolvedValue(true);
		vi.mocked(apiPost)
			.mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }))
			.mockResolvedValueOnce({ sent: 1 });

		expect(await catchUpDeadlineNotifications()).toBe(1);
		expect(push.requestPermissionAndSubscribe).toHaveBeenCalled();
		expect(apiPost).toHaveBeenCalledTimes(2);
	});

	it('rethrows a 404 when re-registering the device fails', async () => {
		vi.mocked(push.isPushSupported).mockReturnValue(true);
		vi.mocked(push.isSubscribed).mockReturnValue(true);
		vi.mocked(push.requestPermissionAndSubscribe).mockResolvedValue(false);
		vi.mocked(apiPost).mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }));

		await expect(catchUpDeadlineNotifications()).rejects.toMatchObject({ status: 404 });
	});

	it('rethrows a non-404 error without re-registering', async () => {
		vi.mocked(push.isPushSupported).mockReturnValue(true);
		vi.mocked(push.isSubscribed).mockReturnValue(true);
		vi.mocked(apiPost).mockRejectedValue(Object.assign(new Error('boom'), { status: 500 }));

		await expect(catchUpDeadlineNotifications()).rejects.toMatchObject({ status: 500 });
		expect(push.requestPermissionAndSubscribe).not.toHaveBeenCalled();
	});

	it('does not retry after re-registering if notifications were turned off', async () => {
		vi.mocked(push.isPushSupported).mockReturnValue(true);
		vi.mocked(push.isSubscribed).mockReturnValue(true);
		vi.mocked(push.requestPermissionAndSubscribe).mockImplementation(async () => {
			window.localStorage.removeItem('everylist:deadline-notifications-enabled');
			return true;
		});
		vi.mocked(apiPost).mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }));

		expect(await catchUpDeadlineNotifications()).toBe(0);
		expect(apiPost).toHaveBeenCalledTimes(1);
	});

	it('does not retry after re-registering if the catch-up setting was turned off', async () => {
		vi.mocked(push.isPushSupported).mockReturnValue(true);
		vi.mocked(push.isSubscribed).mockReturnValue(true);
		vi.mocked(push.requestPermissionAndSubscribe).mockImplementation(async () => {
			window.localStorage.setItem('everylist:deadline-overdue-catchup', 'off');
			return true;
		});
		vi.mocked(apiPost).mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }));

		expect(await catchUpDeadlineNotifications()).toBe(0);
		expect(apiPost).toHaveBeenCalledTimes(1);
	});

	it('does not re-register on a 404 when notifications are turned off mid-request', async () => {
		vi.mocked(push.isPushSupported).mockReturnValue(true);
		vi.mocked(push.isSubscribed).mockReturnValue(true);
		vi.mocked(apiPost).mockImplementation(async () => {
			window.localStorage.removeItem('everylist:deadline-notifications-enabled');
			throw Object.assign(new Error('not found'), { status: 404 });
		});

		await expect(catchUpDeadlineNotifications()).rejects.toMatchObject({ status: 404 });
		expect(push.requestPermissionAndSubscribe).not.toHaveBeenCalled();
	});

	it('web is a no-op when this device is not subscribed', async () => {
		vi.mocked(push.isPushSupported).mockReturnValue(true);
		vi.mocked(push.isSubscribed).mockReturnValue(false);

		expect(await catchUpDeadlineNotifications()).toBe(0);
		expect(apiPost).not.toHaveBeenCalled();
	});

	it('unsupported is a no-op', async () => {
		expect(await catchUpDeadlineNotifications()).toBe(0);
	});
});

describe('overdue catch-up preference', () => {
	it('defaults on', () => {
		expect(getOverdueCatchUpPreference()).toBe(true);
	});

	it('persists an explicit off and back on', () => {
		setOverdueCatchUpPreference(false);
		expect(getOverdueCatchUpPreference()).toBe(false);
		expect(window.localStorage.getItem('everylist:deadline-overdue-catchup')).toBe('off');

		setOverdueCatchUpPreference(true);
		expect(getOverdueCatchUpPreference()).toBe(true);
	});

	it('shouldAutoCatchUp requires a logged-in user, notifications on, and this sub-setting on', () => {
		expect(shouldAutoCatchUpDeadlineNotifications(false)).toBe(false);

		expect(shouldAutoCatchUpDeadlineNotifications(true)).toBe(false);

		window.localStorage.setItem('everylist:deadline-notifications-enabled', 'on');
		expect(shouldAutoCatchUpDeadlineNotifications(true)).toBe(true);

		setOverdueCatchUpPreference(false);
		expect(shouldAutoCatchUpDeadlineNotifications(true)).toBe(false);
	});
});

describe('enableDeadlineNotifications catch-up', () => {
	it('runs one automatic catch-up after enabling when the sub-setting is on', async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(native.requestNativeNotificationPermission).mockResolvedValue(true);
		vi.mocked(fetchLists).mockResolvedValue([]);

		expect(await enableDeadlineNotifications()).toBe(true);
		expect(native.notifyOverdueNativeDeadlineNotifications).toHaveBeenCalled();
	});

	it('does not run a catch-up when the sub-setting is off', async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(native.requestNativeNotificationPermission).mockResolvedValue(true);
		vi.mocked(fetchLists).mockResolvedValue([]);
		setOverdueCatchUpPreference(false);

		expect(await enableDeadlineNotifications()).toBe(true);
		expect(native.notifyOverdueNativeDeadlineNotifications).not.toHaveBeenCalled();
	});

	it('stays enabled when the catch-up itself fails', async () => {
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(native.requestNativeNotificationPermission).mockResolvedValue(true);
		vi.mocked(fetchLists).mockResolvedValue([]);
		vi.mocked(native.notifyOverdueNativeDeadlineNotifications).mockRejectedValue(
			new Error('network down')
		);

		expect(await enableDeadlineNotifications()).toBe(true);
		expect(getDeadlineNotificationsPreference()).toBe(true);
	});
});
