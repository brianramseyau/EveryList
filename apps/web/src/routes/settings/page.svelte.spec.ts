import { page } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import {
	resetConnectivityForTesting,
	setServerUnavailableForTesting
} from '$lib/offline/connectivity.svelte';
import { stopShakeListening } from '$lib/shake';
import { registerUndo, resetUndoForTesting } from '$lib/undo';
import { getDb, resetDbForTesting } from '$lib/offline/db';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/api/auth', () => ({
	logout: vi.fn(),
	fetchProfile: vi.fn(),
	updateProfile: vi.fn()
}));
vi.mock('$lib/pwa/reset', () => ({ resetApp: vi.fn() }));
vi.mock('$lib/pwa/update', () => ({ checkForUpdate: vi.fn() }));
vi.mock('@capacitor/core', () => ({
	Capacitor: {
		isNativePlatform: vi.fn().mockReturnValue(false),
		getPlatform: vi.fn().mockReturnValue('web')
	}
}));
vi.mock('@capacitor/app', () => ({
	App: { getInfo: vi.fn().mockRejectedValue(new Error('web')) }
}));
vi.mock('@capacitor/screen-orientation', () => ({
	ScreenOrientation: { lock: vi.fn(), unlock: vi.fn() }
}));
vi.mock('@capacitor/motion', () => ({ Motion: { addListener: vi.fn() } }));
vi.mock('$lib/api/server-url', () => ({
	getServerUrl: vi.fn().mockReturnValue(''),
	clearServerUrl: vi.fn()
}));
vi.mock('$lib/platform/desktop', () => ({
	isDesktop: vi.fn().mockReturnValue(false),
	desktopInfo: vi.fn().mockReturnValue(null)
}));
vi.mock('$lib/platform/desktop-update', () => ({
	checkForDesktopUpdate: vi.fn()
}));
vi.mock('$lib/notifications/sync', () => ({
	notificationPlatform: vi.fn().mockReturnValue('unsupported'),
	getDeadlineNotificationsPreference: vi.fn().mockReturnValue(false),
	getOverdueCatchUpPreference: vi.fn().mockReturnValue(true),
	setOverdueCatchUpPreference: vi.fn(),
	enableDeadlineNotifications: vi.fn(),
	disableDeadlineNotifications: vi.fn(),
	catchUpDeadlineNotifications: vi.fn().mockResolvedValue(0)
}));

const { goto } = await import('$app/navigation');
const { logout, fetchProfile, updateProfile } = await import('$lib/api/auth');
const { resetApp } = await import('$lib/pwa/reset');
const { checkForUpdate } = await import('$lib/pwa/update');
const { ApiError } = await import('$lib/api/client');
const { Capacitor } = await import('@capacitor/core');
const { App } = await import('@capacitor/app');
const { getServerUrl, clearServerUrl } = await import('$lib/api/server-url');
const { getToken, setToken, clearToken } = await import('$lib/api/token');
const { isDesktop, desktopInfo } = await import('$lib/platform/desktop');
const { checkForDesktopUpdate } = await import('$lib/platform/desktop-update');
const {
	notificationPlatform,
	getDeadlineNotificationsPreference,
	getOverdueCatchUpPreference,
	setOverdueCatchUpPreference,
	enableDeadlineNotifications,
	disableDeadlineNotifications,
	catchUpDeadlineNotifications
} = await import('$lib/notifications/sync');
const SettingsPage = (await import('./+page.svelte')).default;

const profile = {
	id: 1,
	fullName: 'Ada Lovelace',
	email: 'ada@example.com',
	createdAt: '2026-08-01T00:00:00.000Z',
	updatedAt: null,
	initials: 'AL'
};

describe('Settings +page.svelte', () => {
	let matchMediaSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		setToken('test-token');
		// Screen Orientation and Shake to undo are gated on a coarse (touch) pointer, matching a
		// phone/tablet — default the test environment (a real, mouse-driven headless browser) to
		// report one so existing specs keep exercising these sections without each opting in
		// individually. Tests for the "plain desktop browser" case override this to false.
		matchMediaSpy = vi.spyOn(window, 'matchMedia').mockImplementation(
			(query) =>
				({
					matches: query.includes('pointer: coarse') || query.includes('any-pointer: coarse'),
					media: query,
					addEventListener: vi.fn(),
					removeEventListener: vi.fn()
				}) as unknown as MediaQueryList
		);
	});

	afterEach(async () => {
		matchMediaSpy.mockRestore();
		vi.unstubAllGlobals();
		vi.clearAllMocks();
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
		vi.mocked(Capacitor.getPlatform).mockReturnValue('web');
		vi.mocked(App.getInfo).mockRejectedValue(new Error('web'));
		vi.mocked(getServerUrl).mockReturnValue('');
		vi.mocked(isDesktop).mockReturnValue(false);
		vi.mocked(desktopInfo).mockReturnValue(null);
		vi.mocked(notificationPlatform).mockReturnValue('unsupported');
		vi.mocked(getDeadlineNotificationsPreference).mockReturnValue(false);
		vi.mocked(getOverdueCatchUpPreference).mockReturnValue(true);
		vi.mocked(catchUpDeadlineNotifications).mockResolvedValue(0);
		window.localStorage.removeItem('everylist:deadline-overdue-catchup');
		// Runs after the Capacitor platform mock is reset back to 'web' above — clearToken's
		// native-auth-mirror path calls Capacitor.registerPlugin() when the platform reads
		// 'android', which this suite's @capacitor/core mock doesn't implement.
		clearToken();
		// Orientation radio clicks persist the choice to localStorage (see the
		// auto-rotate/not-supported tests) — clear it so it can't leak into a
		// later spec file sharing this worker's browser context.
		window.localStorage.removeItem('everylist:orientation');
		window.localStorage.removeItem('everylist:shakeToUndo');
		window.localStorage.removeItem('everylist:rememberListScroll');
		delete (window.DeviceMotionEvent as unknown as { requestPermission?: unknown })
			.requestPermission;
		delete window.__EVERYLIST_INGRESS_BASE__;
		stopShakeListening();
		resetUndoForTesting();
		resetConnectivityForTesting();
		// This suite's logout tests write real rows into the syncQueue table (the page's
		// pendingMutations() check hits the real Dexie db, unlike $lib/api/auth which is mocked
		// above) — reset so a queued row from one test doesn't leak into the next.
		await resetDbForTesting();
	});

	it('sets the document title', async () => {
		render(SettingsPage);

		await expect.poll(() => document.title).toBe('Settings — EveryList');
	});

	it('redirects to /login when there is no token', async () => {
		clearToken();
		vi.mocked(goto).mockResolvedValue(undefined);

		render(SettingsPage);

		await expect.poll(() => vi.mocked(goto).mock.calls.length).toBe(1);
	});

	it('logs out and navigates to /login', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(logout).mockResolvedValue(undefined);
		vi.mocked(goto).mockResolvedValue(undefined);

		render(SettingsPage);

		await page.getByRole('button', { name: 'Log out' }).click();

		await expect.poll(() => vi.mocked(goto).mock.calls.length).toBe(1);
		expect(logout).toHaveBeenCalled();
	});

	it('shows an inline confirm before logging out when a change is still queued, and honors cancel', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(logout).mockResolvedValue(undefined);
		vi.mocked(goto).mockResolvedValue(undefined);
		await getDb()!.syncQueue.add({
			entityType: 'item',
			op: 'update',
			targetId: 1,
			expectedVersion: 1,
			payload: { name: 'Milk' },
			url: '/api/v1/x',
			status: 'pending',
			attempts: 0,
			createdAt: Date.now()
		});

		render(SettingsPage);

		await page.getByRole('button', { name: 'Log out' }).click();

		await expect.element(page.getByText(/1 change that/)).toBeInTheDocument();
		expect(logout).not.toHaveBeenCalled();

		await page.getByRole('button', { name: 'Cancel' }).click();

		await expect.element(page.getByRole('button', { name: 'Log out' })).toBeInTheDocument();
		expect(logout).not.toHaveBeenCalled();
		expect(goto).not.toHaveBeenCalled();
	});

	it('pluralizes the inline confirm when multiple changes are queued', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(logout).mockResolvedValue(undefined);
		vi.mocked(goto).mockResolvedValue(undefined);
		const db = getDb()!;
		await db.syncQueue.add({
			entityType: 'item',
			op: 'update',
			targetId: 1,
			expectedVersion: 1,
			payload: { name: 'Milk' },
			url: '/api/v1/x',
			status: 'pending',
			attempts: 0,
			createdAt: Date.now()
		});
		await db.syncQueue.add({
			entityType: 'item',
			op: 'update',
			targetId: 2,
			expectedVersion: 1,
			payload: { name: 'Bread' },
			url: '/api/v1/x',
			status: 'pending',
			attempts: 0,
			createdAt: Date.now()
		});

		render(SettingsPage);

		await page.getByRole('button', { name: 'Log out' }).click();

		await expect.element(page.getByText(/2 changes that.*lose them/)).toBeInTheDocument();
	});

	it('counts already-failed (DLQ) mutations toward the confirm, not just pending ones', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(logout).mockResolvedValue(undefined);
		vi.mocked(goto).mockResolvedValue(undefined);
		await getDb()!.syncQueue.add({
			entityType: 'item',
			op: 'update',
			targetId: 1,
			expectedVersion: 1,
			payload: { name: 'Milk' },
			url: '/api/v1/x',
			status: 'failed',
			attempts: 5,
			createdAt: Date.now(),
			lastError: 'network error'
		});

		render(SettingsPage);

		await page.getByRole('button', { name: 'Log out' }).click();

		await expect.element(page.getByText(/1 change that/)).toBeInTheDocument();
		expect(logout).not.toHaveBeenCalled();
	});

	it('logs out anyway when the user confirms losing a queued change', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(logout).mockResolvedValue(undefined);
		vi.mocked(goto).mockResolvedValue(undefined);
		await getDb()!.syncQueue.add({
			entityType: 'item',
			op: 'update',
			targetId: 1,
			expectedVersion: 1,
			payload: { name: 'Milk' },
			url: '/api/v1/x',
			status: 'pending',
			attempts: 0,
			createdAt: Date.now()
		});

		render(SettingsPage);

		await page.getByRole('button', { name: 'Log out' }).click();
		await page.getByRole('button', { name: 'Log out anyway' }).click();

		await expect.poll(() => vi.mocked(goto).mock.calls.length).toBe(1);
		expect(logout).toHaveBeenCalled();
	});

	it('shows build metadata once /api/v1/meta resolves', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue({
				ok: true,
				json: () =>
					Promise.resolve({
						version: 'v1.2.3',
						apiVersion: 'v1',
						commit: 'abc123',
						builtAt: '2026-08-12T00:00:00.000Z'
					})
			})
		);

		render(SettingsPage);

		await expect.element(page.getByText(/Server v1\.2\.3 \(abc123\)/)).toBeInTheDocument();
	});

	it('shows the native app version alongside the server version for comparison', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue({
				ok: true,
				json: () =>
					Promise.resolve({
						version: 'v1.2.3',
						apiVersion: 'v1',
						commit: 'abc123',
						builtAt: '2026-08-12T00:00:00.000Z'
					})
			})
		);
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(App.getInfo).mockResolvedValue({
			name: 'EveryList',
			id: 'au.brianramsey.everylist',
			build: '42',
			version: '1.4.0'
		});

		render(SettingsPage);

		await expect.element(page.getByText(/App 1\.4\.0 \(42\)/)).toBeInTheDocument();
		await expect.element(page.getByText(/Server v1\.2\.3 \(abc123\)/)).toBeInTheDocument();
	});

	it('shows a fallback message when the request fails', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));

		render(SettingsPage);

		await expect.element(page.getByText('EveryList — build info unavailable')).toBeInTheDocument();
	});

	it('links to the sync status page', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));

		render(SettingsPage);

		await expect.element(page.getByRole('link', { name: 'Sync status' })).toBeInTheDocument();
	});

	it('surfaces a server-unavailable hint on the sync status link', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		setServerUnavailableForTesting(true);

		render(SettingsPage);

		await expect.element(page.getByText('Server unavailable')).toBeInTheDocument();
	});

	it("links to the debug page for the instance's primary account (user id 1)", async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(fetchProfile).mockResolvedValue(profile);

		render(SettingsPage);

		await expect.element(page.getByRole('link', { name: 'Debug info' })).toBeInTheDocument();
	});

	it('hides the debug link for any other account', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(fetchProfile).mockResolvedValue({ ...profile, id: 2 });

		render(SettingsPage);
		await expect.element(page.getByText('Reset', { exact: true })).toBeInTheDocument();

		await expect.element(page.getByRole('link', { name: 'Debug info' })).not.toBeInTheDocument();
	});

	it("links to the manage-users page for the instance's primary account (user id 1)", async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(fetchProfile).mockResolvedValue(profile);

		render(SettingsPage);

		await expect.element(page.getByRole('link', { name: 'Manage users' })).toBeInTheDocument();
	});

	it('hides the manage-users link for any other account', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(fetchProfile).mockResolvedValue({ ...profile, id: 2 });

		render(SettingsPage);
		await expect.element(page.getByText('Reset', { exact: true })).toBeInTheDocument();

		await expect.element(page.getByRole('link', { name: 'Manage users' })).not.toBeInTheDocument();
	});

	it("links to the backups page for the instance's primary account (user id 1)", async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(fetchProfile).mockResolvedValue(profile);

		render(SettingsPage);

		await expect.element(page.getByRole('link', { name: 'Automated backups' })).toBeInTheDocument();
	});

	it('hides the backups link for any other account', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(fetchProfile).mockResolvedValue({ ...profile, id: 2 });

		render(SettingsPage);
		await expect.element(page.getByText('Reset', { exact: true })).toBeInTheDocument();

		await expect
			.element(page.getByRole('link', { name: 'Automated backups' }))
			.not.toBeInTheDocument();
	});

	it('switches the app theme preference and reflects the choice in the radio group', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));

		render(SettingsPage);

		const darkOption = page.getByRole('radio', { name: 'Dark' });
		await expect.element(darkOption).toHaveAttribute('aria-checked', 'false');

		await darkOption.click();

		await expect.element(darkOption).toHaveAttribute('aria-checked', 'true');
		expect(window.localStorage.getItem('everylist:theme')).toBe('dark');

		window.localStorage.removeItem('everylist:theme');
		document.documentElement.classList.remove('dark');
	});

	it('switches the list progress count preference and reflects the choice in the radio group', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));

		render(SettingsPage);

		const doneOption = page.getByRole('radio', { name: 'Completed' });
		const remainingOption = page.getByRole('radio', { name: 'Remaining' });
		await expect.element(remainingOption).toHaveAttribute('aria-checked', 'true');
		await expect.element(doneOption).toHaveAttribute('aria-checked', 'false');

		await doneOption.click();

		await expect.element(doneOption).toHaveAttribute('aria-checked', 'true');
		expect(window.localStorage.getItem('everylist:progressDisplay')).toBe('done');

		window.localStorage.removeItem('everylist:progressDisplay');
	});

	it('switches the accent color preference and reflects the choice in the radio group', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));

		render(SettingsPage);

		const forestOption = page.getByRole('radio', { name: 'Forest' });
		await expect.element(forestOption).toHaveAttribute('aria-checked', 'false');

		await forestOption.click();

		await expect.element(forestOption).toHaveAttribute('aria-checked', 'true');
		expect(window.localStorage.getItem('everylist:accent')).toBe('forest');
		expect(document.documentElement.getAttribute('data-accent')).toBe('forest');

		window.localStorage.removeItem('everylist:accent');
		document.documentElement.removeAttribute('data-accent');
	});

	it('switches the screen orientation preference and reflects the choice in the radio group', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		const matchMediaSpy = vi
			.spyOn(window, 'matchMedia')
			.mockReturnValue({ matches: true } as MediaQueryList);
		const lockSpy = vi.spyOn(screen.orientation, 'lock').mockResolvedValue(undefined);

		render(SettingsPage);

		const portraitOption = page.getByRole('radio', { name: 'Portrait' });
		await expect.element(portraitOption).toHaveAttribute('aria-checked', 'false');

		await portraitOption.click();

		await expect.element(portraitOption).toHaveAttribute('aria-checked', 'true');
		expect(window.localStorage.getItem('everylist:orientation')).toBe('portrait');
		await expect.poll(() => lockSpy.mock.calls.length).toBe(1);
		expect(lockSpy).toHaveBeenCalledWith('portrait');

		window.localStorage.removeItem('everylist:orientation');
		lockSpy.mockRestore();
		matchMediaSpy.mockRestore();
	});

	it('shows an install hint when orientation locking is unavailable in a plain browser tab', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));

		render(SettingsPage);

		await expect
			.element(
				page.getByText('Install EveryList to your home screen to lock orientation', {
					exact: false
				})
			)
			.toBeInTheDocument();

		// Picking an orientation in a plain tab stays silent — the install hint
		// above already explains the remedy; don't double up with the guidance note.
		await page.getByRole('radio', { name: 'Portrait' }).click();
		await expect.element(page.getByText(/Auto-rotate/)).not.toBeInTheDocument();
	});

	it('shows an auto-rotate guidance note when a standalone PWA lock is rejected', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		const matchMediaSpy = vi
			.spyOn(window, 'matchMedia')
			.mockReturnValue({ matches: true } as MediaQueryList);
		vi.spyOn(screen.orientation, 'lock').mockRejectedValue(new Error('NotSupportedError'));

		render(SettingsPage);

		await page.getByRole('radio', { name: 'Portrait' }).click();

		await expect.element(page.getByText(/Auto-rotate/)).toBeInTheDocument();
		matchMediaSpy.mockRestore();
	});

	it('shows a not-supported note when the lock API is absent even standalone (e.g. iOS PWA)', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		const matchMediaSpy = vi
			.spyOn(window, 'matchMedia')
			.mockReturnValue({ matches: true } as MediaQueryList);
		vi.stubGlobal('screen', { orientation: { type: 'landscape-primary', angle: 0 } });

		render(SettingsPage);

		await page.getByRole('radio', { name: 'Landscape' }).click();

		await expect
			.element(
				page.getByText("Screen orientation lock isn't supported in this browser", {
					exact: false
				})
			)
			.toBeInTheDocument();
		matchMediaSpy.mockRestore();
	});

	it('shows a note when the native orientation lock fails', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		const { ScreenOrientation } = await import('@capacitor/screen-orientation');
		vi.mocked(ScreenOrientation.lock).mockRejectedValue(new Error('not available'));

		render(SettingsPage);

		await page.getByRole('radio', { name: 'Portrait' }).click();

		await expect.element(page.getByText(/This device didn't allow locking/)).toBeInTheDocument();
	});

	it('hides the install hint once running standalone (orientation locking is available)', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		const matchMediaSpy = vi
			.spyOn(window, 'matchMedia')
			.mockReturnValue({ matches: true } as MediaQueryList);

		render(SettingsPage);

		await expect.element(page.getByText('Screen Orientation')).toBeInTheDocument();
		await expect
			.element(
				page.getByText('Install EveryList to your home screen to lock orientation', {
					exact: false
				})
			)
			.not.toBeInTheDocument();

		matchMediaSpy.mockRestore();
	});

	it('shows a not-supported note when the Screen Orientation lock API is absent (e.g. Safari)', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.stubGlobal('screen', { orientation: { type: 'landscape-primary', angle: 0 } });

		render(SettingsPage);

		await expect.element(page.getByText('Screen Orientation', { exact: true })).toBeInTheDocument();
		await expect
			.element(
				page.getByText("Screen orientation lock isn't supported in this browser", {
					exact: false
				})
			)
			.toBeInTheDocument();
	});

	describe('shake to undo (PLAN_21_PHASE_SHAKE_TO_UNDO.md)', () => {
		it('is on by default, reflected in the radio group', async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));

			render(SettingsPage);

			await expect
				.element(
					page.getByRole('radiogroup', { name: 'Shake to undo' }).getByRole('radio', { name: 'On' })
				)
				.toBeChecked();
			await expect
				.element(
					page
						.getByRole('radiogroup', { name: 'Shake to undo' })
						.getByRole('radio', { name: 'Off' })
				)
				.not.toBeChecked();
		});

		it('turning it off persists the preference and reflects the choice in the radio group', async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));

			render(SettingsPage);
			await page
				.getByRole('radiogroup', { name: 'Shake to undo' })
				.getByRole('radio', { name: 'Off' })
				.click();

			await expect
				.element(
					page
						.getByRole('radiogroup', { name: 'Shake to undo' })
						.getByRole('radio', { name: 'Off' })
				)
				.toBeChecked();
			expect(window.localStorage.getItem('everylist:shakeToUndo')).toBe('off');
		});

		it('turning it back on persists the preference, with no permission prompt needed outside iOS Safari', async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));

			render(SettingsPage);
			await page
				.getByRole('radiogroup', { name: 'Shake to undo' })
				.getByRole('radio', { name: 'Off' })
				.click();
			await page
				.getByRole('radiogroup', { name: 'Shake to undo' })
				.getByRole('radio', { name: 'On' })
				.click();

			await expect
				.element(
					page.getByRole('radiogroup', { name: 'Shake to undo' }).getByRole('radio', { name: 'On' })
				)
				.toBeChecked();
			expect(window.localStorage.getItem('everylist:shakeToUndo')).toBe('on');
		});

		it("shows a note and leaves the preference off when iOS Safari's motion permission is denied", async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));

			render(SettingsPage);
			await page
				.getByRole('radiogroup', { name: 'Shake to undo' })
				.getByRole('radio', { name: 'Off' })
				.click();

			(
				window.DeviceMotionEvent as unknown as { requestPermission: () => Promise<string> }
			).requestPermission = vi.fn().mockResolvedValue('denied');
			await page
				.getByRole('radiogroup', { name: 'Shake to undo' })
				.getByRole('radio', { name: 'On' })
				.click();

			await expect
				.element(page.getByText("This browser didn't allow motion access", { exact: false }))
				.toBeInTheDocument();
			await expect
				.element(
					page
						.getByRole('radiogroup', { name: 'Shake to undo' })
						.getByRole('radio', { name: 'Off' })
				)
				.toBeChecked();
			expect(window.localStorage.getItem('everylist:shakeToUndo')).toBe('off');
		});

		it('requests permission and turns on when iOS Safari grants motion access', async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
			const requestPermission = vi.fn().mockResolvedValue('granted');
			(
				window.DeviceMotionEvent as unknown as { requestPermission: () => Promise<string> }
			).requestPermission = requestPermission;

			render(SettingsPage);
			await page
				.getByRole('radiogroup', { name: 'Shake to undo' })
				.getByRole('radio', { name: 'On' })
				.click();

			expect(requestPermission).toHaveBeenCalledOnce();
			await expect
				.element(
					page.getByRole('radiogroup', { name: 'Shake to undo' }).getByRole('radio', { name: 'On' })
				)
				.toBeChecked();
			expect(window.localStorage.getItem('everylist:shakeToUndo')).toBe('on');
		});

		it('a real shake, after re-enabling from Settings, runs whatever undo is currently pending', async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
			const undo = vi.fn(async () => {});

			render(SettingsPage);
			await page
				.getByRole('radiogroup', { name: 'Shake to undo' })
				.getByRole('radio', { name: 'Off' })
				.click();
			await page
				.getByRole('radiogroup', { name: 'Shake to undo' })
				.getByRole('radio', { name: 'On' })
				.click();
			registerUndo(undo);

			window.dispatchEvent(
				new DeviceMotionEvent('devicemotion', {
					accelerationIncludingGravity: { x: 30, y: 30, z: 30 }
				})
			);

			await expect.poll(() => undo.mock.calls.length).toBe(1);
		});
	});

	describe('remember list scroll position', () => {
		it('is on by default, reflected in the radio group', async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));

			render(SettingsPage);

			const group = page.getByRole('radiogroup', { name: 'Remember list scroll position' });
			await expect.element(group.getByRole('radio', { name: 'On' })).toBeChecked();
			await expect.element(group.getByRole('radio', { name: 'Off' })).not.toBeChecked();
		});

		it('turning it off persists the preference and reflects the choice', async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));

			render(SettingsPage);
			const group = page.getByRole('radiogroup', { name: 'Remember list scroll position' });
			await group.getByRole('radio', { name: 'Off' }).click();

			await expect.element(group.getByRole('radio', { name: 'Off' })).toBeChecked();
			expect(window.localStorage.getItem('everylist:rememberListScroll')).toBe('off');
		});

		it('turning it back on persists the preference', async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));

			render(SettingsPage);
			const group = page.getByRole('radiogroup', { name: 'Remember list scroll position' });
			await group.getByRole('radio', { name: 'Off' }).click();
			await group.getByRole('radio', { name: 'On' }).click();

			await expect.element(group.getByRole('radio', { name: 'On' })).toBeChecked();
			expect(window.localStorage.getItem('everylist:rememberListScroll')).toBe('on');
		});
	});

	describe('deadline notifications (PLAN_26_PHASE_DEADLINE_NOTIFICATIONS.md)', () => {
		it('is hidden entirely on an unsupported platform', async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
			render(SettingsPage);

			await expect
				.element(page.getByRole('radiogroup', { name: 'Deadline notifications' }))
				.not.toBeInTheDocument();
		});

		it('reflects the persisted preference on a supported platform', async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
			vi.mocked(notificationPlatform).mockReturnValue('web');
			vi.mocked(getDeadlineNotificationsPreference).mockReturnValue(true);

			render(SettingsPage);

			await expect
				.element(
					page
						.getByRole('radiogroup', { name: 'Deadline notifications' })
						.getByRole('radio', { name: 'On' })
				)
				.toBeChecked();
		});

		it('turning it on calls enableDeadlineNotifications and reflects success', async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
			vi.mocked(notificationPlatform).mockReturnValue('web');
			vi.mocked(enableDeadlineNotifications).mockResolvedValue(true);

			render(SettingsPage);
			await page
				.getByRole('radiogroup', { name: 'Deadline notifications' })
				.getByRole('radio', { name: 'On' })
				.click();

			expect(enableDeadlineNotifications).toHaveBeenCalledOnce();
			await expect
				.element(
					page
						.getByRole('radiogroup', { name: 'Deadline notifications' })
						.getByRole('radio', { name: 'On' })
				)
				.toBeChecked();
		});

		it('shows a note and stays off when permission is denied', async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
			vi.mocked(notificationPlatform).mockReturnValue('web');
			vi.mocked(enableDeadlineNotifications).mockResolvedValue(false);

			render(SettingsPage);
			await page
				.getByRole('radiogroup', { name: 'Deadline notifications' })
				.getByRole('radio', { name: 'On' })
				.click();

			await expect
				.element(page.getByText("Couldn't turn on notifications", { exact: false }))
				.toBeInTheDocument();
			await expect
				.element(
					page
						.getByRole('radiogroup', { name: 'Deadline notifications' })
						.getByRole('radio', { name: 'Off' })
				)
				.toBeChecked();
		});

		it('turning it off calls disableDeadlineNotifications', async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
			vi.mocked(notificationPlatform).mockReturnValue('web');
			vi.mocked(getDeadlineNotificationsPreference).mockReturnValue(true);
			vi.mocked(disableDeadlineNotifications).mockResolvedValue(undefined);

			render(SettingsPage);
			await page
				.getByRole('radiogroup', { name: 'Deadline notifications' })
				.getByRole('radio', { name: 'Off' })
				.click();

			expect(disableDeadlineNotifications).toHaveBeenCalledOnce();
			await expect
				.element(
					page
						.getByRole('radiogroup', { name: 'Deadline notifications' })
						.getByRole('radio', { name: 'Off' })
				)
				.toBeChecked();
		});

		it('hides the overdue catch-up sub-setting while notifications are off', async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
			vi.mocked(notificationPlatform).mockReturnValue('web');
			vi.mocked(getDeadlineNotificationsPreference).mockReturnValue(false);

			render(SettingsPage);

			await expect
				.element(page.getByRole('radiogroup', { name: 'Deadline notifications' }))
				.toBeInTheDocument();
			await expect
				.element(
					page.getByRole('radiogroup', {
						name: 'Remind me of overdue items when I open the app'
					})
				)
				.not.toBeInTheDocument();
		});

		it('shows the overdue catch-up sub-setting with the persisted value when notifications are on', async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
			vi.mocked(notificationPlatform).mockReturnValue('web');
			vi.mocked(getDeadlineNotificationsPreference).mockReturnValue(true);
			vi.mocked(getOverdueCatchUpPreference).mockReturnValue(false);

			render(SettingsPage);

			await expect
				.element(
					page
						.getByRole('radiogroup', {
							name: 'Remind me of overdue items when I open the app'
						})
						.getByRole('radio', { name: 'Off' })
				)
				.toBeChecked();
			await expect
				.element(page.getByRole('button', { name: 'Send overdue reminders' }))
				.not.toBeInTheDocument();
		});

		it('turning the overdue catch-up sub-setting off persists it and hides the manual button', async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
			vi.mocked(notificationPlatform).mockReturnValue('web');
			vi.mocked(getDeadlineNotificationsPreference).mockReturnValue(true);
			vi.mocked(getOverdueCatchUpPreference).mockReturnValue(true);

			render(SettingsPage);
			await page
				.getByRole('radiogroup', { name: 'Remind me of overdue items when I open the app' })
				.getByRole('radio', { name: 'Off' })
				.click();

			expect(setOverdueCatchUpPreference).toHaveBeenCalledWith(false);
			await expect
				.element(page.getByRole('button', { name: 'Send overdue reminders' }))
				.not.toBeInTheDocument();
		});

		it('sends overdue reminders on demand and reports the count', async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
			vi.mocked(notificationPlatform).mockReturnValue('web');
			vi.mocked(getDeadlineNotificationsPreference).mockReturnValue(true);
			vi.mocked(getOverdueCatchUpPreference).mockReturnValue(true);
			vi.mocked(catchUpDeadlineNotifications).mockResolvedValue(2);

			render(SettingsPage);
			await page.getByRole('button', { name: 'Send overdue reminders' }).click();

			expect(catchUpDeadlineNotifications).toHaveBeenCalledWith({ manual: true });
			await expect.element(page.getByText('Sent 2 reminders.')).toBeInTheDocument();
		});

		it('reports when there is nothing overdue to remind about', async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
			vi.mocked(notificationPlatform).mockReturnValue('web');
			vi.mocked(getDeadlineNotificationsPreference).mockReturnValue(true);
			vi.mocked(getOverdueCatchUpPreference).mockReturnValue(true);
			vi.mocked(catchUpDeadlineNotifications).mockResolvedValue(0);

			render(SettingsPage);
			await page.getByRole('button', { name: 'Send overdue reminders' }).click();

			await expect
				.element(page.getByText('No overdue items to remind you about.'))
				.toBeInTheDocument();
		});

		it('shows an error when sending overdue reminders fails', async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
			vi.mocked(notificationPlatform).mockReturnValue('web');
			vi.mocked(getDeadlineNotificationsPreference).mockReturnValue(true);
			vi.mocked(getOverdueCatchUpPreference).mockReturnValue(true);
			vi.mocked(catchUpDeadlineNotifications).mockRejectedValue(new Error('network down'));

			render(SettingsPage);
			await page.getByRole('button', { name: 'Send overdue reminders' }).click();

			await expect
				.element(page.getByText("Couldn't send reminders", { exact: false }))
				.toBeInTheDocument();
		});

		it('turning the overdue catch-up sub-setting on persists it and reveals the manual button', async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
			vi.mocked(notificationPlatform).mockReturnValue('web');
			vi.mocked(getDeadlineNotificationsPreference).mockReturnValue(true);
			vi.mocked(getOverdueCatchUpPreference).mockReturnValue(false);

			render(SettingsPage);
			await page
				.getByRole('radiogroup', { name: 'Remind me of overdue items when I open the app' })
				.getByRole('radio', { name: 'On' })
				.click();

			expect(setOverdueCatchUpPreference).toHaveBeenCalledWith(true);
			await expect
				.element(page.getByRole('button', { name: 'Send overdue reminders' }))
				.toBeInTheDocument();
		});

		it('reports a single reminder with singular wording', async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
			vi.mocked(notificationPlatform).mockReturnValue('web');
			vi.mocked(getDeadlineNotificationsPreference).mockReturnValue(true);
			vi.mocked(getOverdueCatchUpPreference).mockReturnValue(true);
			vi.mocked(catchUpDeadlineNotifications).mockResolvedValue(1);

			render(SettingsPage);
			await page.getByRole('button', { name: 'Send overdue reminders' }).click();

			await expect.element(page.getByText('Sent 1 reminder.')).toBeInTheDocument();
		});

		it('shows a sending state while the request is in flight', async () => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
			vi.mocked(notificationPlatform).mockReturnValue('web');
			vi.mocked(getDeadlineNotificationsPreference).mockReturnValue(true);
			vi.mocked(getOverdueCatchUpPreference).mockReturnValue(true);
			let resolveCatchUp!: (count: number) => void;
			vi.mocked(catchUpDeadlineNotifications).mockReturnValue(
				new Promise<number>((resolve) => {
					resolveCatchUp = resolve;
				})
			);

			render(SettingsPage);
			await page.getByRole('button', { name: 'Send overdue reminders' }).click();

			await expect.element(page.getByRole('button', { name: 'Sending…' })).toBeInTheDocument();

			resolveCatchUp(1);
			await expect.element(page.getByText('Sent 1 reminder.')).toBeInTheDocument();
		});
	});

	it('clears cached app data via the Reset button after confirmation', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		let resolveReset!: () => void;
		vi.mocked(resetApp).mockReturnValue(
			new Promise((resolve) => {
				resolveReset = resolve;
			})
		);

		render(SettingsPage);

		const resetButton = page.getByRole('button', { name: 'Reset' });
		await resetButton.click();

		// The confirmation step sits between the click and the reset — nothing runs yet.
		expect(resetApp).not.toHaveBeenCalled();
		await page.getByRole('button', { name: 'Reset' }).click();

		expect(resetApp).toHaveBeenCalled();
		await expect.element(page.getByRole('button', { name: 'Reset' })).toBeDisabled();

		resolveReset();
	});

	it('does not reset when the Reset confirmation is cancelled', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));

		render(SettingsPage);

		await page.getByRole('button', { name: 'Reset' }).click();
		await page.getByRole('button', { name: 'Cancel' }).click();

		expect(resetApp).not.toHaveBeenCalled();
		await expect.element(page.getByRole('button', { name: 'Reset' })).toBeEnabled();
	});

	it('shows "up to date" after a check finds no new version', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(checkForUpdate).mockResolvedValue('up-to-date');

		render(SettingsPage);

		const checkButton = page.getByRole('button', { name: 'Update' });
		await checkButton.click();

		expect(checkForUpdate).toHaveBeenCalled();
		await expect.element(page.getByText("You're on the latest version.")).toBeInTheDocument();
	});

	it('shows an unavailable message when the update check cannot run', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(checkForUpdate).mockResolvedValue('unavailable');

		render(SettingsPage);

		const checkButton = page.getByRole('button', { name: 'Update' });
		await checkButton.click();

		expect(checkForUpdate).toHaveBeenCalled();
		await expect
			.element(page.getByText('Update check unavailable right now — try again in a moment.'))
			.toBeInTheDocument();
	});

	it('shows "Updating..." while an update is found and a pending-refresh banner after', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		let resolveCheck!: (result: 'updating') => void;
		vi.mocked(checkForUpdate).mockReturnValue(
			new Promise((resolve) => {
				resolveCheck = resolve;
			})
		);

		render(SettingsPage);

		const checkButton = page.getByRole('button', { name: 'Update' });
		await checkButton.click();

		await expect.element(page.getByRole('button', { name: 'Updating...' })).toBeDisabled();

		resolveCheck('updating');

		await expect
			.element(page.getByText('An update is ready — it will apply when the app refreshes.'))
			.toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: 'Update' })).toBeEnabled();
	});

	it('shows the signed-in account email and current name as text with an edit button', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(fetchProfile).mockResolvedValue(profile);

		render(SettingsPage);

		await expect.element(page.getByText('ada@example.com')).toBeInTheDocument();
		await expect.element(page.getByText('Ada Lovelace')).toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: 'Edit name' })).toBeInTheDocument();
	});

	it('shows a placeholder when the account has no name', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(fetchProfile).mockResolvedValue({ ...profile, fullName: null });

		render(SettingsPage);

		await expect.element(page.getByText('Add your name')).toBeInTheDocument();
		await page.getByRole('button', { name: 'Edit name' }).click();
		await expect.element(page.getByRole('textbox')).toHaveValue('');
	});

	it('swaps the name text for an input when the edit button is clicked', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(fetchProfile).mockResolvedValue(profile);

		render(SettingsPage);

		await page.getByRole('button', { name: 'Edit name' }).click();

		await expect.element(page.getByRole('textbox')).toHaveValue('Ada Lovelace');
	});

	it('saves the edited name when the field loses focus', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(fetchProfile).mockResolvedValue(profile);
		vi.mocked(updateProfile).mockResolvedValue({ ...profile, fullName: 'Ada King' });

		render(SettingsPage);

		await page.getByRole('button', { name: 'Edit name' }).click();
		const nameInput = page.getByRole('textbox');
		await expect.element(nameInput).toHaveValue('Ada Lovelace');
		await nameInput.fill('Ada King');
		nameInput.element().blur();

		await expect.poll(() => vi.mocked(updateProfile).mock.calls.length).toBe(1);
		expect(updateProfile).toHaveBeenCalledWith({ fullName: 'Ada King' });
	});

	it('shows the updated name as text once editing completes', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(fetchProfile).mockResolvedValue(profile);
		vi.mocked(updateProfile).mockResolvedValue({ ...profile, fullName: 'Ada King' });

		render(SettingsPage);

		await page.getByRole('button', { name: 'Edit name' }).click();
		const nameInput = page.getByRole('textbox');
		await nameInput.fill('Ada King');
		nameInput.element().blur();

		await expect.element(page.getByText('Ada King')).toBeInTheDocument();
		await expect.element(page.getByRole('textbox')).not.toBeInTheDocument();
	});

	it('does not save on blur when the name was not changed', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(fetchProfile).mockResolvedValue(profile);

		render(SettingsPage);

		await page.getByRole('button', { name: 'Edit name' }).click();
		const nameInput = page.getByRole('textbox');
		await expect.element(nameInput).toHaveValue('Ada Lovelace');
		nameInput.element().focus();
		nameInput.element().blur();

		expect(updateProfile).not.toHaveBeenCalled();
	});

	it('clears the name to null when the field is blanked out', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(fetchProfile).mockResolvedValue(profile);
		vi.mocked(updateProfile).mockResolvedValue({ ...profile, fullName: null });

		render(SettingsPage);

		await page.getByRole('button', { name: 'Edit name' }).click();
		const nameInput = page.getByRole('textbox');
		await expect.element(nameInput).toHaveValue('Ada Lovelace');
		await nameInput.fill('');
		nameInput.element().blur();

		await expect.poll(() => vi.mocked(updateProfile).mock.calls.length).toBe(1);
		expect(updateProfile).toHaveBeenCalledWith({ fullName: null });
	});

	it('shows an error and keeps editing when saving the name fails', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(fetchProfile).mockResolvedValue(profile);
		vi.mocked(updateProfile).mockRejectedValue(new Error('network error'));

		render(SettingsPage);

		await page.getByRole('button', { name: 'Edit name' }).click();
		const nameInput = page.getByRole('textbox');
		await expect.element(nameInput).toHaveValue('Ada Lovelace');
		await nameInput.fill('Ada King');
		nameInput.element().blur();

		await expect.element(page.getByText('Failed to save name.')).toBeInTheDocument();
		await expect.element(page.getByRole('textbox')).toBeInTheDocument();
	});

	it('shows a fallback message when the profile fails to load', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(fetchProfile).mockRejectedValue(new Error('network error'));

		render(SettingsPage);

		await expect.element(page.getByText('Failed to load account.')).toBeInTheDocument();
	});

	it('shows the server message when the profile fails to load with an ApiError', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(fetchProfile).mockRejectedValue(new ApiError(500, 'Account unavailable.'));

		render(SettingsPage);

		await expect.element(page.getByText('Account unavailable.')).toBeInTheDocument();
	});

	it('shows the server message when saving the name fails with an ApiError', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(fetchProfile).mockResolvedValue(profile);
		vi.mocked(updateProfile).mockRejectedValue(new ApiError(422, 'Name is invalid.'));

		render(SettingsPage);

		await page.getByRole('button', { name: 'Edit name' }).click();
		const nameInput = page.getByRole('textbox');
		await expect.element(nameInput).toHaveValue('Ada Lovelace');
		await nameInput.fill('Ada King');
		nameInput.element().blur();

		await expect.element(page.getByText('Name is invalid.')).toBeInTheDocument();
	});

	it('does not show a Server section on the web/PWA build', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));

		render(SettingsPage);

		await expect.element(page.getByText('Server')).not.toBeInTheDocument();
	});

	it('does not show the Troubleshooting section on native builds', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);

		render(SettingsPage);

		await expect.element(page.getByText('Troubleshooting')).not.toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: 'Reset' })).not.toBeInTheDocument();
	});

	it('replaces update-check and reset with an explanatory note under Ingress', async () => {
		// resetApp() unregisters every Service Worker for the origin, including the one Ingress
		// depends on for correct asset loading (apps/api's /_ha-ingress-sw.js) - offering it here
		// would let a user break the app trying to "fix" it. There's also no real Service Worker to
		// check for an update against under Ingress at all. See $lib/api/ingress.ts.
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		window.__EVERYLIST_INGRESS_BASE__ = '/api/hassio_ingress/abc123';

		render(SettingsPage);

		await expect.element(page.getByText('Troubleshooting')).toBeInTheDocument();
		await expect
			.element(page.getByText('Home Assistant manages updates for this add-on', { exact: false }))
			.toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: 'Update' })).not.toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: 'Reset' })).not.toBeInTheDocument();
	});

	it('hides the Home Assistant settings link outside Ingress', async () => {
		render(SettingsPage);

		await expect
			.element(page.getByRole('link', { name: 'Home Assistant' }))
			.not.toBeInTheDocument();
	});

	it('shows the Home Assistant settings link under Ingress', async () => {
		window.__EVERYLIST_INGRESS_BASE__ = '/api/hassio_ingress/abc123';

		render(SettingsPage);

		const link = page.getByRole('link', { name: 'Home Assistant' }).element() as HTMLAnchorElement;
		expect(link.getAttribute('href')).toBe('/settings/home-assistant');
	});

	it('shows the configured server URL and changing it clears the token, server URL, and navigates', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(getServerUrl).mockReturnValue('https://everylist.example.com');
		vi.mocked(goto).mockResolvedValue(undefined);
		setToken('a-token');

		render(SettingsPage);

		await expect.element(page.getByText('https://everylist.example.com')).toBeInTheDocument();
		await page.getByRole('button', { name: 'Change' }).click();

		expect(clearServerUrl).toHaveBeenCalled();
		expect(getToken()).toBeNull();
		await expect.poll(() => vi.mocked(goto).mock.calls.length).toBe(1);
		expect(goto).toHaveBeenCalledWith('/server-setup');
	});

	it('hides the Home-screen widget link on the web/PWA build', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));

		render(SettingsPage);

		await expect.element(page.getByText('Home-screen widget')).not.toBeInTheDocument();
	});

	it('hides the Home-screen widget link on non-Android native builds', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(Capacitor.getPlatform).mockReturnValue('ios');

		render(SettingsPage);

		await expect.element(page.getByText('Home-screen widget')).not.toBeInTheDocument();
	});

	it('shows the Home-screen widget link on Android native builds', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
		vi.mocked(Capacitor.getPlatform).mockReturnValue('android');

		render(SettingsPage);

		await expect.element(page.getByText('Home-screen widget')).toBeInTheDocument();
	});

	it('hides Screen Orientation and Shake to undo on the desktop build', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(isDesktop).mockReturnValue(true);

		render(SettingsPage);

		await expect.element(page.getByText('Screen Orientation')).not.toBeInTheDocument();
		await expect.element(page.getByText('Shake to undo')).not.toBeInTheDocument();
	});

	it('hides Screen Orientation and Shake to undo in a plain (mouse-driven) desktop browser', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		// Override the suite's default coarse-pointer stub — neither native nor touch, the
		// baseline "someone opened this in a desktop browser tab" case.
		vi.spyOn(window, 'matchMedia').mockImplementation(
			(query) =>
				({
					matches: false,
					media: query,
					addEventListener: vi.fn(),
					removeEventListener: vi.fn()
				}) as unknown as MediaQueryList
		);

		render(SettingsPage);

		await expect.element(page.getByText('Screen Orientation')).not.toBeInTheDocument();
		await expect.element(page.getByText('Shake to undo')).not.toBeInTheDocument();
	});

	it('shows the Features section for Deadline notifications alone in a desktop browser (no Shake to undo)', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(notificationPlatform).mockReturnValue('web');
		// Same desktop-browser override as above — Shake to undo/Screen Orientation stay hidden,
		// but Deadline notifications doesn't depend on touch/native, so Features still renders
		// with just that one row (and without the leading border-t it wears when Shake to undo
		// is the row above it).
		vi.spyOn(window, 'matchMedia').mockImplementation(
			(query) =>
				({
					matches: false,
					media: query,
					addEventListener: vi.fn(),
					removeEventListener: vi.fn()
				}) as unknown as MediaQueryList
		);

		render(SettingsPage);

		await expect.element(page.getByText('Features')).toBeInTheDocument();
		await expect.element(page.getByText('Shake to undo')).not.toBeInTheDocument();
		await expect
			.element(page.getByRole('radiogroup', { name: 'Deadline notifications' }))
			.toBeInTheDocument();
	});

	it('shows the Server section on the desktop build', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(isDesktop).mockReturnValue(true);
		vi.mocked(getServerUrl).mockReturnValue('http://127.0.0.1:41783');

		render(SettingsPage);

		await expect.element(page.getByText('http://127.0.0.1:41783')).toBeInTheDocument();
	});

	it('shows the desktop app version in About', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(isDesktop).mockReturnValue(true);
		vi.mocked(desktopInfo).mockReturnValue({ version: '1.2.3', platform: 'darwin' });

		render(SettingsPage);

		await expect.element(page.getByText('App 1.2.3')).toBeInTheDocument();
	});

	it('shows Troubleshooting on desktop but no App version row when the bridge never exposed info', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(isDesktop).mockReturnValue(true);
		vi.mocked(desktopInfo).mockReturnValue(null);

		render(SettingsPage);

		// isNative is false and isDesktop is true, so the Troubleshooting section shows, but with
		// no App version row (desktopInfo() returned null — the same "compiled but never wired"
		// guard as PLAN_22_PHASE_DESKTOP_APP_ELECTRON.md §1 calls for).
		await expect.element(page.getByText('Troubleshooting')).toBeInTheDocument();
		await expect.element(page.getByText(/^App \d/)).not.toBeInTheDocument();
	});

	it('desktop: checks GitHub releases instead of the service worker, and shows up-to-date', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(isDesktop).mockReturnValue(true);
		vi.mocked(checkForDesktopUpdate).mockResolvedValue({ status: 'up-to-date' });

		render(SettingsPage);

		await page.getByRole('button', { name: 'Check' }).click();

		expect(checkForDesktopUpdate).toHaveBeenCalled();
		expect(checkForUpdate).not.toHaveBeenCalled();
		await expect.element(page.getByText("You're on the latest version.")).toBeInTheDocument();
	});

	it('desktop: shows the friendly error message from a failed check', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(isDesktop).mockReturnValue(true);
		vi.mocked(checkForDesktopUpdate).mockResolvedValue({
			status: 'error',
			message: "Couldn't check for updates right now."
		});

		render(SettingsPage);

		await page.getByRole('button', { name: 'Check' }).click();

		await expect
			.element(page.getByText("Couldn't check for updates right now."))
			.toBeInTheDocument();
	});

	it('desktop: shows a download link when a newer release is available', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(isDesktop).mockReturnValue(true);
		vi.mocked(checkForDesktopUpdate).mockResolvedValue({
			status: 'update-available',
			latestVersion: 'v9.9.9',
			url: 'https://github.com/brianramseyau/EveryList/releases/tag/v9.9.9'
		});

		render(SettingsPage);

		await page.getByRole('button', { name: 'Check' }).click();

		await expect.element(page.getByText(/v9\.9\.9 is available/)).toBeInTheDocument();
		const link = page.getByRole('link', { name: 'download it' });
		await expect.element(link).toHaveAttribute('target', '_blank');
		await expect
			.element(link)
			.toHaveAttribute('href', 'https://github.com/brianramseyau/EveryList/releases/tag/v9.9.9');
	});

	it('desktop: treats an unavailable check result the same as never having checked', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(isDesktop).mockReturnValue(true);
		vi.mocked(checkForDesktopUpdate).mockResolvedValue({ status: 'unavailable' });

		render(SettingsPage);

		await page.getByRole('button', { name: 'Check' }).click();

		expect(checkForDesktopUpdate).toHaveBeenCalled();
		await expect.element(page.getByText("You're on the latest version.")).not.toBeInTheDocument();
		await expect.element(page.getByText(/is available/)).not.toBeInTheDocument();
	});

	it('desktop: recovers from a rejected IPC bridge call instead of leaving the button stuck on "Checking..."', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(isDesktop).mockReturnValue(true);
		vi.mocked(checkForDesktopUpdate).mockRejectedValue(new Error('main process unreachable'));

		render(SettingsPage);

		await page.getByRole('button', { name: 'Check' }).click();

		await expect.element(page.getByText('main process unreachable')).toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: 'Check' })).not.toBeDisabled();
	});

	it('desktop: falls back to a generic message when the rejection is not an Error', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(isDesktop).mockReturnValue(true);
		vi.mocked(checkForDesktopUpdate).mockRejectedValue('boom');

		render(SettingsPage);

		await page.getByRole('button', { name: 'Check' }).click();

		await expect.element(page.getByText('Failed to check for updates.')).toBeInTheDocument();
	});

	it('desktop: disables the Check button and shows "Checking..." while the request is in flight', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		vi.mocked(isDesktop).mockReturnValue(true);
		let resolveCheck!: (result: { status: 'up-to-date' }) => void;
		vi.mocked(checkForDesktopUpdate).mockReturnValue(
			new Promise((resolve) => {
				resolveCheck = resolve;
			})
		);

		render(SettingsPage);

		const checkButton = page.getByRole('button', { name: 'Check' });
		await checkButton.click();

		await expect.element(page.getByRole('button', { name: 'Checking...' })).toBeDisabled();

		resolveCheck({ status: 'up-to-date' });

		await expect.element(page.getByText("You're on the latest version.")).toBeInTheDocument();
	});
});
