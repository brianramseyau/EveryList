import { describe, expect, it } from 'vitest';
import {
	catchUpDeadlineNotifications,
	disableDeadlineNotifications,
	getDeadlineNotificationsPreference,
	getOverdueCatchUpPreference,
	resyncDeadlineNotifications,
	setOverdueCatchUpPreference,
	shouldAutoCatchUpDeadlineNotifications
} from './sync';

// Plain node spec — no `window`, mirroring shake.spec.ts's SSR-guard coverage.
describe('deadline notifications preference without window', () => {
	it('getDeadlineNotificationsPreference is false', () => {
		expect(getDeadlineNotificationsPreference()).toBe(false);
	});

	it('getOverdueCatchUpPreference defaults on', () => {
		expect(getOverdueCatchUpPreference()).toBe(true);
	});

	it('setOverdueCatchUpPreference is a safe no-op with no window', () => {
		expect(() => setOverdueCatchUpPreference(false)).not.toThrow();
	});

	it('shouldAutoCatchUpDeadlineNotifications is false (no notifications preference)', () => {
		expect(shouldAutoCatchUpDeadlineNotifications(true)).toBe(false);
	});

	it('resyncDeadlineNotifications does not throw (unsupported platform, no window)', async () => {
		await expect(resyncDeadlineNotifications()).resolves.toBeUndefined();
	});

	it('catchUpDeadlineNotifications is a no-op (unsupported platform, no window)', async () => {
		await expect(catchUpDeadlineNotifications()).resolves.toBe(0);
	});

	it('disableDeadlineNotifications does not throw with no window (unsupported platform)', async () => {
		await expect(disableDeadlineNotifications()).resolves.toBeUndefined();
	});
});
