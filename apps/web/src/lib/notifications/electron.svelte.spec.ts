import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemDto, ListDto } from '@everylist/shared';
import {
	cancelAllElectronDeadlineNotifications,
	notifyOverdueElectronDeadlineNotifications,
	requestElectronNotificationPermission,
	syncElectronDeadlineNotifications
} from './electron';
import { getHandledDeadlines, markHandled, resetHandledForTesting } from './handled';

function makeList(overrides: Partial<ListDto> = {}): ListDto {
	return {
		id: 1,
		name: 'Chores',
		color: '#000',
		icon: null,
		ownerId: 1,
		useDeadline: true,
		...overrides
	} as ListDto;
}

function makeItem(overrides: Partial<ItemDto> = {}): ItemDto {
	return {
		id: 1,
		listId: 1,
		name: 'Return library book',
		quantity: null,
		notes: null,
		categoryId: null,
		storeId: null,
		price: null,
		deadline: '2026-09-05T12:05',
		checked: false,
		checkedAt: null,
		sortOrder: 0,
		createdBy: 1,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: null,
		deletedAt: null,
		version: 1,
		...overrides
	};
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	cancelAllElectronDeadlineNotifications();
	resetHandledForTesting();
	window.localStorage.removeItem('everylist:serverUrl');
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
	vi.restoreAllMocks();
});

describe('requestElectronNotificationPermission', () => {
	it('is false when the Notification API is unavailable', async () => {
		vi.stubGlobal('Notification', undefined);
		expect(await requestElectronNotificationPermission()).toBe(false);
	});

	it('is true without prompting when already granted', async () => {
		vi.stubGlobal('Notification', { permission: 'granted' });
		expect(await requestElectronNotificationPermission()).toBe(true);
	});

	it('prompts and reflects the result when not yet granted', async () => {
		const requestPermission = vi.fn().mockResolvedValue('granted');
		vi.stubGlobal('Notification', { permission: 'default', requestPermission });
		expect(await requestElectronNotificationPermission()).toBe(true);
	});
});

describe('syncElectronDeadlineNotifications', () => {
	it('fires a Notification at the scheduled time', () => {
		const NotificationSpy = vi.fn();
		vi.stubGlobal('Notification', NotificationSpy);

		const now = new Date(2026, 8, 5, 12, 0);
		vi.setSystemTime(now);
		const list = makeList();
		const item = makeItem();
		syncElectronDeadlineNotifications([list], new Map([[1, [item]]]), now);

		vi.advanceTimersByTime(4 * 60 * 1000);
		expect(NotificationSpy).not.toHaveBeenCalled();

		vi.advanceTimersByTime(60 * 1000);
		expect(NotificationSpy).toHaveBeenCalledWith('Return library book', {
			body: ''
		});
	});

	it('records the ledger only once the timer fires, so a quit-before-fire can still catch up', () => {
		const NotificationSpy = vi.fn();
		vi.stubGlobal('Notification', NotificationSpy);

		const now = new Date(2026, 8, 5, 12, 0);
		vi.setSystemTime(now);
		const list = makeList();
		const item = makeItem();
		syncElectronDeadlineNotifications([list], new Map([[1, [item]]]), now);

		expect(NotificationSpy).not.toHaveBeenCalled();
		expect(getHandledDeadlines()).toEqual({});

		vi.advanceTimersByTime(5 * 60 * 1000);

		expect(NotificationSpy).toHaveBeenCalledOnce();
		expect(getHandledDeadlines()).toEqual({ 1: '2026-09-05T12:05' });
	});

	it('drops a timer if the server changed before it fires', () => {
		const NotificationSpy = vi.fn();
		vi.stubGlobal('Notification', NotificationSpy);

		const now = new Date(2026, 8, 5, 12, 0);
		vi.setSystemTime(now);
		window.localStorage.setItem('everylist:serverUrl', 'https://a.example.com');
		const list = makeList();
		const item = makeItem();
		syncElectronDeadlineNotifications([list], new Map([[1, [item]]]), now);

		window.localStorage.setItem('everylist:serverUrl', 'https://b.example.com');
		vi.advanceTimersByTime(5 * 60 * 1000);

		expect(NotificationSpy).not.toHaveBeenCalled();
		window.localStorage.setItem('everylist:serverUrl', 'https://a.example.com');
		expect(getHandledDeadlines()).toEqual({});
	});

	it('still delivers if storage becomes unreadable before the timer fires', () => {
		const NotificationSpy = vi.fn();
		vi.stubGlobal('Notification', NotificationSpy);

		const now = new Date(2026, 8, 5, 12, 0);
		vi.setSystemTime(now);
		const list = makeList();
		const item = makeItem();
		syncElectronDeadlineNotifications([list], new Map([[1, [item]]]), now);
		vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new Error('storage unavailable');
		});

		vi.advanceTimersByTime(5 * 60 * 1000);

		expect(NotificationSpy).toHaveBeenCalledOnce();
	});

	it('cancels a timer for an item no longer due (checked off)', () => {
		const NotificationSpy = vi.fn();
		vi.stubGlobal('Notification', NotificationSpy);

		const now = new Date(2026, 8, 5, 12, 0);
		vi.setSystemTime(now);
		const list = makeList();
		const item = makeItem();
		syncElectronDeadlineNotifications([list], new Map([[1, [item]]]), now);

		syncElectronDeadlineNotifications([list], new Map([[1, [{ ...item, checked: true }]]]), now);

		vi.advanceTimersByTime(10 * 60 * 1000);
		expect(NotificationSpy).not.toHaveBeenCalled();
	});

	it('reschedules a timer when the deadline changes', () => {
		const NotificationSpy = vi.fn();
		vi.stubGlobal('Notification', NotificationSpy);

		const now = new Date(2026, 8, 5, 12, 0);
		vi.setSystemTime(now);
		const list = makeList();
		const item = makeItem({ deadline: '2026-09-05T12:05' });
		syncElectronDeadlineNotifications([list], new Map([[1, [item]]]), now);

		const pushedBack = { ...item, deadline: '2026-09-05T12:10' };
		syncElectronDeadlineNotifications([list], new Map([[1, [pushedBack]]]), now);

		vi.advanceTimersByTime(5 * 60 * 1000);
		expect(NotificationSpy).not.toHaveBeenCalled();

		vi.advanceTimersByTime(5 * 60 * 1000);
		expect(NotificationSpy).toHaveBeenCalledTimes(1);
	});

	it('keeps a still-valid timer whose trigger passes while the resync is loading', () => {
		const NotificationSpy = vi.fn();
		vi.stubGlobal('Notification', NotificationSpy);

		const now = new Date(2026, 8, 5, 12, 0);
		vi.setSystemTime(now);
		const list = makeList();
		const item = makeItem({ deadline: '2026-09-05T12:05' });
		syncElectronDeadlineNotifications([list], new Map([[1, [item]]]), now);

		// A slow resync started before 12:05 but resumes with a post-trigger
		// timestamp; the queued timer must not be cleared out from under it.
		syncElectronDeadlineNotifications([list], new Map([[1, [item]]]), new Date(2026, 8, 5, 12, 6));

		vi.advanceTimersByTime(5 * 60 * 1000);
		expect(NotificationSpy).toHaveBeenCalledTimes(1);
	});

	it('cancels a timer when the item is removed or its deadline is cleared', () => {
		const NotificationSpy = vi.fn();
		vi.stubGlobal('Notification', NotificationSpy);

		const now = new Date(2026, 8, 5, 12, 0);
		vi.setSystemTime(now);
		const list = makeList();
		const item = makeItem({ deadline: '2026-09-05T12:05' });
		syncElectronDeadlineNotifications([list], new Map([[1, [item]]]), now);

		syncElectronDeadlineNotifications([list], new Map([[1, [{ ...item, deadline: null }]]]), now);
		vi.advanceTimersByTime(10 * 60 * 1000);
		expect(NotificationSpy).not.toHaveBeenCalled();

		const later = new Date(2026, 8, 5, 12, 10);
		vi.setSystemTime(later);
		const laterItem = makeItem({ deadline: '2026-09-05T12:15' });
		syncElectronDeadlineNotifications([list], new Map([[1, [laterItem]]]), later);
		syncElectronDeadlineNotifications([list], new Map(), later);
		vi.advanceTimersByTime(10 * 60 * 1000);
		expect(NotificationSpy).not.toHaveBeenCalled();

		const laterStill = new Date(2026, 8, 5, 12, 20);
		vi.setSystemTime(laterStill);
		const offList = makeList({ useDeadline: false });
		const laterItem2 = makeItem({ deadline: '2026-09-05T12:25' });
		syncElectronDeadlineNotifications([list], new Map([[1, [laterItem2]]]), laterStill);
		syncElectronDeadlineNotifications([offList], new Map([[1, [laterItem2]]]), laterStill);
		vi.advanceTimersByTime(10 * 60 * 1000);
		expect(NotificationSpy).not.toHaveBeenCalled();
	});

	it('re-arms in ~24.8-day chunks for a deadline further out than setTimeout can express', () => {
		const NotificationSpy = vi.fn();
		vi.stubGlobal('Notification', NotificationSpy);

		const now = new Date(2026, 0, 1, 0, 0);
		vi.setSystemTime(now);
		const list = makeList();
		// 40 days out — beyond the ~24.8-day (2^31-1 ms) setTimeout ceiling.
		const item = makeItem({ deadline: '2026-02-10' });
		syncElectronDeadlineNotifications([list], new Map([[1, [item]]]), now);

		// First chunk fires (re-arming, not notifying) just short of the real due date.
		vi.advanceTimersByTime(2 ** 31 - 1);
		expect(NotificationSpy).not.toHaveBeenCalled();

		// The re-armed remainder (~15.5 days) completes the trip to the actual due instant.
		vi.advanceTimersByTime(16 * 24 * 60 * 60 * 1000);
		expect(NotificationSpy).toHaveBeenCalledTimes(1);
	});
});

describe('cancelAllElectronDeadlineNotifications', () => {
	it('clears every pending timer', () => {
		const NotificationSpy = vi.fn();
		vi.stubGlobal('Notification', NotificationSpy);

		const now = new Date(2026, 8, 5, 12, 0);
		vi.setSystemTime(now);
		const list = makeList();
		const item = makeItem();
		syncElectronDeadlineNotifications([list], new Map([[1, [item]]]), now);

		cancelAllElectronDeadlineNotifications();

		vi.advanceTimersByTime(10 * 60 * 1000);
		expect(NotificationSpy).not.toHaveBeenCalled();
	});
});

describe('notifyOverdueElectronDeadlineNotifications', () => {
	const now = new Date(2026, 8, 5, 12, 0);

	it('shows a notification immediately for an overdue unhandled item and records it', () => {
		const NotificationSpy = vi.fn();
		vi.stubGlobal('Notification', NotificationSpy);
		const item = makeItem({ id: 1, deadline: '2026-09-05T11:00' });

		const count = notifyOverdueElectronDeadlineNotifications(
			[makeList()],
			new Map([[1, [item]]]),
			now,
			{ maxAgeDays: 7 }
		);

		expect(count).toBe(1);
		expect(NotificationSpy).toHaveBeenCalledWith('Return library book', { body: '' });
		expect(getHandledDeadlines()).toEqual({ 1: '2026-09-05T11:00' });
	});

	it('skips an item already handled for the same deadline', () => {
		const NotificationSpy = vi.fn();
		vi.stubGlobal('Notification', NotificationSpy);
		markHandled(1, '2026-09-05T11:00');
		const item = makeItem({ id: 1, deadline: '2026-09-05T11:00' });

		const count = notifyOverdueElectronDeadlineNotifications(
			[makeList()],
			new Map([[1, [item]]]),
			now,
			{ maxAgeDays: 7 }
		);

		expect(count).toBe(0);
		expect(NotificationSpy).not.toHaveBeenCalled();
	});

	it('re-notifies a handled item when forced', () => {
		const NotificationSpy = vi.fn();
		vi.stubGlobal('Notification', NotificationSpy);
		markHandled(1, '2026-09-05T11:00');
		const item = makeItem({ id: 1, deadline: '2026-09-05T11:00' });

		const count = notifyOverdueElectronDeadlineNotifications(
			[makeList()],
			new Map([[1, [item]]]),
			now,
			{ force: true }
		);

		expect(count).toBe(1);
		expect(NotificationSpy).toHaveBeenCalledOnce();
	});

	it('defaults to no age window when no options are given', () => {
		const NotificationSpy = vi.fn();
		vi.stubGlobal('Notification', NotificationSpy);
		const item = makeItem({ id: 1, deadline: '2026-08-20T11:00' });

		const count = notifyOverdueElectronDeadlineNotifications(
			[makeList()],
			new Map([[1, [item]]]),
			now
		);

		expect(count).toBe(1);
	});
});
