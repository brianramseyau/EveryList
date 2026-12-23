import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemDto, ListDto } from '@everylist/shared';

vi.mock('@capacitor/local-notifications', () => ({
	LocalNotifications: {
		checkPermissions: vi.fn(),
		requestPermissions: vi.fn(),
		checkExactNotificationSetting: vi.fn(),
		changeExactNotificationSetting: vi.fn(),
		getPending: vi.fn(),
		getAll: vi.fn(),
		schedule: vi.fn(),
		cancel: vi.fn(),
		removeDeliveredNotificationsById: vi.fn(),
		registerActionTypes: vi.fn(),
		addListener: vi.fn()
	}
}));

vi.mock('$lib/api/items', () => ({
	fetchItems: vi.fn(),
	updateItem: vi.fn()
}));

const capacitorMock = vi.hoisted(() => ({
	getPlatform: vi.fn(() => 'android'),
	registerPlugin: vi.fn()
}));
vi.mock('@capacitor/core', () => ({ Capacitor: capacitorMock }));

const { LocalNotifications } = await import('@capacitor/local-notifications');
const { updateItem } = await import('$lib/api/items');
const {
	requestNativeNotificationPermission,
	syncNativeDeadlineNotifications,
	notifyOverdueNativeDeadlineNotifications,
	cancelAllNativeDeadlineNotifications,
	cancelCatchUpNativeDeadlineNotifications,
	cancelDeadlineNotification,
	registerNativeDeadlineActionTypes,
	listenForNativeDeadlineActions
} = await import('./native');
const { getHandledDeadlines, markHandled, resetHandledForTesting } = await import('./handled');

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
		deadline: '2026-09-06T09:00',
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

afterEach(() => {
	vi.clearAllMocks();
	resetHandledForTesting();
});

describe('requestNativeNotificationPermission', () => {
	beforeEach(() => {
		vi.mocked(LocalNotifications.checkExactNotificationSetting).mockResolvedValue({
			exact_alarm: 'granted'
		});
	});

	it('is true without prompting when already granted', async () => {
		vi.mocked(LocalNotifications.checkPermissions).mockResolvedValue({ display: 'granted' });

		expect(await requestNativeNotificationPermission()).toBe(true);
		expect(LocalNotifications.requestPermissions).not.toHaveBeenCalled();
	});

	it('prompts and reflects the result when not yet granted', async () => {
		vi.mocked(LocalNotifications.checkPermissions).mockResolvedValue({ display: 'prompt' });
		vi.mocked(LocalNotifications.requestPermissions).mockResolvedValue({ display: 'granted' });

		expect(await requestNativeNotificationPermission()).toBe(true);
	});

	it('is false when permission is denied', async () => {
		vi.mocked(LocalNotifications.checkPermissions).mockResolvedValue({ display: 'prompt' });
		vi.mocked(LocalNotifications.requestPermissions).mockResolvedValue({ display: 'denied' });

		expect(await requestNativeNotificationPermission()).toBe(false);
		expect(LocalNotifications.checkExactNotificationSetting).not.toHaveBeenCalled();
	});

	it('prompts for the exact-alarm setting when not yet granted, alongside display permission', async () => {
		vi.mocked(LocalNotifications.checkPermissions).mockResolvedValue({ display: 'granted' });
		vi.mocked(LocalNotifications.checkExactNotificationSetting).mockResolvedValue({
			exact_alarm: 'prompt'
		});
		vi.mocked(LocalNotifications.changeExactNotificationSetting).mockResolvedValue({
			exact_alarm: 'granted'
		});

		expect(await requestNativeNotificationPermission()).toBe(true);
		expect(LocalNotifications.changeExactNotificationSetting).toHaveBeenCalled();
	});

	it('still returns true but logs a warning when the user declines the exact-alarm prompt', async () => {
		vi.mocked(LocalNotifications.checkPermissions).mockResolvedValue({ display: 'granted' });
		vi.mocked(LocalNotifications.checkExactNotificationSetting).mockResolvedValue({
			exact_alarm: 'prompt'
		});
		vi.mocked(LocalNotifications.changeExactNotificationSetting).mockResolvedValue({
			exact_alarm: 'denied'
		});
		const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});

		expect(await requestNativeNotificationPermission()).toBe(true);
		expect(consoleWarn).toHaveBeenCalledWith(
			'Exact-alarm permission was not granted; deadline reminders may fire late.'
		);
		consoleWarn.mockRestore();
	});

	it('does not re-prompt for the exact-alarm setting when already granted', async () => {
		vi.mocked(LocalNotifications.checkPermissions).mockResolvedValue({ display: 'granted' });

		expect(await requestNativeNotificationPermission()).toBe(true);
		expect(LocalNotifications.changeExactNotificationSetting).not.toHaveBeenCalled();
	});
});

describe('syncNativeDeadlineNotifications', () => {
	const now = new Date(2026, 8, 5, 12, 0);

	beforeEach(() => {
		vi.mocked(LocalNotifications.schedule).mockResolvedValue({ notifications: [] });
	});

	it('schedules due items and cancels pending ones no longer due', async () => {
		vi.mocked(LocalNotifications.getAll).mockResolvedValue({
			notifications: [
				{ id: 1, title: '', body: '', extra: { source: 'deadline' } } as never,
				{ id: 99, title: '', body: '', extra: { source: 'deadline' } } as never
			]
		});

		const list = makeList();
		const item = makeItem({ id: 1 });
		await syncNativeDeadlineNotifications([list], new Map([[1, [item]]]), now);

		expect(LocalNotifications.cancel).toHaveBeenCalledWith({ notifications: [{ id: 99 }] });
		expect(LocalNotifications.schedule).toHaveBeenCalledWith({
			notifications: [
				{
					id: 1,
					title: 'Return library book',
					body: '',
					schedule: { at: new Date(2026, 8, 6, 9, 0) },
					actionTypeId: 'deadline',
					extra: { listId: 1, itemId: 1, source: 'deadline', deadline: '2026-09-06T09:00' }
				}
			]
		});
	});

	it('re-registers action types before scheduling, so a launch-time race with the once-per-launch registerActionTypes call in +layout.svelte can never drop the whole batch', async () => {
		const callOrder: string[] = [];
		vi.mocked(LocalNotifications.getAll).mockResolvedValue({ notifications: [] });
		vi.mocked(LocalNotifications.registerActionTypes).mockImplementation(async () => {
			callOrder.push('registerActionTypes');
		});
		vi.mocked(LocalNotifications.schedule).mockImplementation(async () => {
			callOrder.push('schedule');
			return { notifications: [] };
		});

		const list = makeList();
		const item = makeItem({ id: 1 });
		await syncNativeDeadlineNotifications([list], new Map([[1, [item]]]), now);

		expect(callOrder).toEqual(['registerActionTypes', 'schedule']);
	});

	it('never cancels a pending notification scheduled by some other feature', async () => {
		vi.mocked(LocalNotifications.getAll).mockResolvedValue({
			notifications: [{ id: 99, title: '', body: '', extra: { source: 'something-else' } } as never]
		});

		await syncNativeDeadlineNotifications([makeList()], new Map(), now);

		expect(LocalNotifications.cancel).not.toHaveBeenCalled();
	});

	it('does not cancel a still-valid pending catch-up reminder (its one-second window can overlap a resync)', async () => {
		vi.mocked(LocalNotifications.getAll).mockResolvedValue({
			notifications: [
				{
					id: 1,
					title: '',
					body: '',
					extra: { source: 'deadline', catchUp: true, itemId: 1, deadline: '2026-09-05T11:00' }
				} as never
			]
		});
		const item = makeItem({ id: 1, deadline: '2026-09-05T11:00' });

		await syncNativeDeadlineNotifications([makeList()], new Map([[1, [item]]]), now);

		expect(LocalNotifications.cancel).not.toHaveBeenCalled();
	});

	it('cancels a pending catch-up reminder whose item was checked off, and unmarks it', async () => {
		vi.mocked(LocalNotifications.getAll).mockResolvedValue({
			notifications: [
				{
					id: 1,
					title: '',
					body: '',
					extra: { source: 'deadline', catchUp: true, itemId: 1, deadline: '2026-09-05T11:00' }
				} as never
			]
		});
		markHandled(1, '2026-09-05T11:00');
		const item = makeItem({ id: 1, deadline: '2026-09-05T11:00', checked: true });

		await syncNativeDeadlineNotifications([makeList()], new Map([[1, [item]]]), now);

		expect(LocalNotifications.cancel).toHaveBeenCalledWith({ notifications: [{ id: 1 }] });
		expect(getHandledDeadlines()).toEqual({});
	});

	it('cancels a pending catch-up reminder whose item was deleted', async () => {
		vi.mocked(LocalNotifications.getAll).mockResolvedValue({
			notifications: [
				{
					id: 99,
					title: '',
					body: '',
					extra: { source: 'deadline', catchUp: true, itemId: 99, deadline: '2026-09-05T11:00' }
				} as never
			]
		});
		markHandled(99, '2026-09-05T11:00');

		await syncNativeDeadlineNotifications([makeList()], new Map(), now);

		expect(LocalNotifications.cancel).toHaveBeenCalledWith({ notifications: [{ id: 99 }] });
		expect(getHandledDeadlines()).toEqual({});
	});

	it('cancels a pending catch-up reminder whose deadline changed', async () => {
		vi.mocked(LocalNotifications.getAll).mockResolvedValue({
			notifications: [
				{
					id: 1,
					title: '',
					body: '',
					extra: { source: 'deadline', catchUp: true, itemId: 1, deadline: '2026-09-05T11:00' }
				} as never
			]
		});
		markHandled(1, '2026-09-05T11:00');
		const item = makeItem({ id: 1, deadline: '2026-09-04T09:00' });

		await syncNativeDeadlineNotifications([makeList()], new Map([[1, [item]]]), now);

		expect(LocalNotifications.cancel).toHaveBeenCalledWith({ notifications: [{ id: 1 }] });
		expect(getHandledDeadlines()).toEqual({});
	});

	it('keeps a due-but-not-yet-delivered date-only 9am reminder valid after its trigger time', async () => {
		vi.mocked(LocalNotifications.getAll).mockResolvedValue({
			notifications: [
				{
					id: 1,
					title: '',
					body: '',
					extra: { source: 'deadline', itemId: 1, deadline: '2026-09-05' }
				} as never
			]
		});
		markHandled(1, '2026-09-05');
		const item = makeItem({ id: 1, deadline: '2026-09-05' });

		await syncNativeDeadlineNotifications([makeList()], new Map([[1, [item]]]), now);

		expect(LocalNotifications.cancel).not.toHaveBeenCalled();
		expect(getHandledDeadlines()).toEqual({ 1: '2026-09-05' });
	});

	it('unmarks a stale scheduled notification it cancels, so it can be caught up later', async () => {
		vi.mocked(LocalNotifications.getAll).mockResolvedValue({
			notifications: [
				{
					id: 99,
					title: '',
					body: '',
					extra: { source: 'deadline', itemId: 99, deadline: '2026-09-01T09:00' }
				} as never
			]
		});
		markHandled(99, '2026-09-01T09:00');

		await syncNativeDeadlineNotifications([makeList()], new Map(), now);

		expect(LocalNotifications.cancel).toHaveBeenCalledWith({ notifications: [{ id: 99 }] });
		expect(getHandledDeadlines()).toEqual({});
	});

	it('does not call schedule when nothing is due', async () => {
		vi.mocked(LocalNotifications.getAll).mockResolvedValue({ notifications: [] });

		await syncNativeDeadlineNotifications([makeList()], new Map(), now);

		expect(LocalNotifications.schedule).not.toHaveBeenCalled();
	});

	it('does not call cancel when nothing pending is stale', async () => {
		vi.mocked(LocalNotifications.getAll).mockResolvedValue({ notifications: [] });
		const list = makeList();
		const item = makeItem({ id: 1 });

		await syncNativeDeadlineNotifications([list], new Map([[1, [item]]]), now);

		expect(LocalNotifications.cancel).not.toHaveBeenCalled();
	});

	it('logs a warning when the plugin silently falls back to an inexact alarm', async () => {
		vi.mocked(LocalNotifications.getAll).mockResolvedValue({ notifications: [] });
		vi.mocked(LocalNotifications.schedule).mockResolvedValue({
			notifications: [{ id: 1 }],
			warning: { code: 'OS-PLUG-LNOT-0013', message: 'Scheduled inexactly' }
		});
		const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});

		await syncNativeDeadlineNotifications([makeList()], new Map([[1, [makeItem({ id: 1 })]]]), now);

		expect(consoleWarn).toHaveBeenCalledWith(
			'Deadline notification scheduled inexactly:',
			'Scheduled inexactly'
		);
		consoleWarn.mockRestore();
	});

	it('records scheduled items in the handled ledger', async () => {
		vi.mocked(LocalNotifications.getAll).mockResolvedValue({ notifications: [] });
		const list = makeList();
		const item = makeItem({ id: 1 });

		await syncNativeDeadlineNotifications([list], new Map([[1, [item]]]), now);

		expect(getHandledDeadlines()).toEqual({ 1: '2026-09-06T09:00' });
	});
});

describe('notifyOverdueNativeDeadlineNotifications', () => {
	const now = new Date(2026, 8, 5, 12, 0);

	beforeEach(() => {
		resetHandledForTesting();
		vi.mocked(LocalNotifications.schedule).mockResolvedValue({ notifications: [] });
		vi.mocked(LocalNotifications.getAll).mockResolvedValue({ notifications: [] });
	});

	it('schedules an overdue unhandled item immediately and records it', async () => {
		const list = makeList();
		const item = makeItem({ id: 1, deadline: '2026-09-05T11:00' });

		const count = await notifyOverdueNativeDeadlineNotifications(
			[list],
			new Map([[1, [item]]]),
			now,
			{ maxAgeDays: 7 }
		);

		expect(count).toBe(1);
		expect(LocalNotifications.schedule).toHaveBeenCalledWith({
			notifications: [
				{
					id: 1,
					title: 'Return library book',
					body: '',
					schedule: { at: new Date(now.getTime() + 1000) },
					actionTypeId: 'deadline',
					extra: {
						listId: 1,
						itemId: 1,
						source: 'deadline',
						deadline: '2026-09-05T11:00',
						catchUp: true
					}
				}
			]
		});
		expect(getHandledDeadlines()).toEqual({ 1: '2026-09-05T11:00' });
	});

	it('skips an item already handled for the same deadline', async () => {
		markHandled(1, '2026-09-05T11:00');
		const item = makeItem({ id: 1, deadline: '2026-09-05T11:00' });

		const count = await notifyOverdueNativeDeadlineNotifications(
			[makeList()],
			new Map([[1, [item]]]),
			now,
			{ maxAgeDays: 7 }
		);

		expect(count).toBe(0);
		expect(LocalNotifications.schedule).not.toHaveBeenCalled();
	});

	it('re-notifies a handled item when forced', async () => {
		markHandled(1, '2026-09-05T11:00');
		const item = makeItem({ id: 1, deadline: '2026-09-05T11:00' });

		const count = await notifyOverdueNativeDeadlineNotifications(
			[makeList()],
			new Map([[1, [item]]]),
			now,
			{ force: true }
		);

		expect(count).toBe(1);
	});

	it('cancels a reminder for an item checked off while scheduling was waiting', async () => {
		const item = makeItem({ id: 1, deadline: '2026-09-05T11:00' });
		vi.mocked(LocalNotifications.registerActionTypes).mockImplementationOnce(async () => {
			await cancelDeadlineNotification(1);
		});

		const count = await notifyOverdueNativeDeadlineNotifications(
			[makeList()],
			new Map([[1, [item]]]),
			now,
			{ maxAgeDays: 7 }
		);

		expect(count).toBe(0);
		expect(LocalNotifications.cancel).toHaveBeenCalledWith({ notifications: [{ id: 1 }] });
		expect(getHandledDeadlines()).toEqual({});
	});

	it('skips items older than the max age window', async () => {
		const item = makeItem({ id: 1, deadline: '2026-08-20T11:00' });

		const count = await notifyOverdueNativeDeadlineNotifications(
			[makeList()],
			new Map([[1, [item]]]),
			now,
			{ maxAgeDays: 7 }
		);

		expect(count).toBe(0);
	});

	it('defaults to no age window when no options are given', async () => {
		const item = makeItem({ id: 1, deadline: '2026-08-20T11:00' });

		const count = await notifyOverdueNativeDeadlineNotifications(
			[makeList()],
			new Map([[1, [item]]]),
			now
		);

		expect(count).toBe(1);
	});
});

describe('cancelAllNativeDeadlineNotifications', () => {
	it('cancels every pending deadline notification', async () => {
		vi.mocked(LocalNotifications.getAll).mockResolvedValue({
			notifications: [
				{ id: 1, extra: { source: 'deadline' } } as never,
				{ id: 2, extra: { source: 'deadline' } } as never
			]
		});

		await cancelAllNativeDeadlineNotifications();

		expect(LocalNotifications.cancel).toHaveBeenCalledWith({
			notifications: [{ id: 1 }, { id: 2 }]
		});
	});

	it('unmarks the ledger entries for alarms it cancels before delivery', async () => {
		vi.mocked(LocalNotifications.getAll).mockResolvedValue({
			notifications: [
				{
					id: 1,
					extra: { source: 'deadline', itemId: 1, deadline: '2026-09-05T11:00' }
				} as never
			]
		});
		markHandled(1, '2026-09-05T11:00');

		await cancelAllNativeDeadlineNotifications();

		expect(getHandledDeadlines()).toEqual({});
	});

	it('does nothing when nothing is pending', async () => {
		vi.mocked(LocalNotifications.getAll).mockResolvedValue({ notifications: [] });

		await cancelAllNativeDeadlineNotifications();

		expect(LocalNotifications.cancel).not.toHaveBeenCalled();
	});

	it("leaves another feature's pending notifications untouched", async () => {
		vi.mocked(LocalNotifications.getAll).mockResolvedValue({
			notifications: [{ id: 1, extra: { source: 'something-else' } } as never]
		});

		await cancelAllNativeDeadlineNotifications();

		expect(LocalNotifications.cancel).not.toHaveBeenCalled();
	});
});

describe('cancelDeadlineNotification', () => {
	beforeEach(() => {
		vi.mocked(LocalNotifications.getAll).mockResolvedValue({ notifications: [] });
	});

	afterEach(() => {
		capacitorMock.getPlatform.mockReturnValue('android');
	});

	it('cancels the pending alarm and dismisses an already-shown notification on Android', async () => {
		const dismiss = vi.fn().mockResolvedValue(undefined);
		capacitorMock.registerPlugin.mockReturnValue({ dismiss });

		await cancelDeadlineNotification(5);

		expect(LocalNotifications.cancel).toHaveBeenCalledWith({ notifications: [{ id: 5 }] });
		expect(capacitorMock.registerPlugin).toHaveBeenCalledWith('DeadlineNotifications');
		expect(dismiss).toHaveBeenCalledWith({ itemId: 5 });
	});

	it('also removes the delivered notification on iOS, where there is no native dismiss plugin', async () => {
		capacitorMock.getPlatform.mockReturnValue('ios');

		await cancelDeadlineNotification(5);

		expect(LocalNotifications.cancel).toHaveBeenCalledWith({ notifications: [{ id: 5 }] });
		expect(LocalNotifications.removeDeliveredNotificationsById).toHaveBeenCalledWith({ ids: [5] });
		expect(capacitorMock.registerPlugin).not.toHaveBeenCalled();
	});

	it('does not remove delivered notifications on web, where neither native gap applies', async () => {
		capacitorMock.getPlatform.mockReturnValue('web');

		await cancelDeadlineNotification(5);

		expect(LocalNotifications.cancel).toHaveBeenCalledWith({ notifications: [{ id: 5 }] });
		expect(LocalNotifications.removeDeliveredNotificationsById).not.toHaveBeenCalled();
		expect(capacitorMock.registerPlugin).not.toHaveBeenCalled();
	});

	it('unmarks a cancelled alarm that had not been delivered', async () => {
		capacitorMock.getPlatform.mockReturnValue('web');
		vi.mocked(LocalNotifications.getAll).mockResolvedValueOnce({
			notifications: [{ id: 5 }] as never
		});
		markHandled(5, '2026-09-05T11:00');

		await cancelDeadlineNotification(5);

		expect(getHandledDeadlines()).toEqual({});
	});

	it('keeps the entry if the reminder fires between the snapshot and cancel', async () => {
		capacitorMock.getPlatform.mockReturnValue('web');
		vi.mocked(LocalNotifications.getAll)
			.mockResolvedValueOnce({ notifications: [{ id: 5 }] as never })
			.mockResolvedValueOnce({ notifications: [{ id: 5 }] as never });
		markHandled(5, '2026-09-05T11:00');

		await cancelDeadlineNotification(5);

		expect(getHandledDeadlines()).toEqual({ 5: '2026-09-05T11:00' });
	});

	it('keeps the ledger entry for an already-delivered reminder', async () => {
		capacitorMock.getPlatform.mockReturnValue('web');
		markHandled(5, '2026-09-05T11:00');

		await cancelDeadlineNotification(5);

		expect(getHandledDeadlines()).toEqual({ 5: '2026-09-05T11:00' });
	});
});

describe('cancelCatchUpNativeDeadlineNotifications', () => {
	it('cancels only catch-up reminders and unmarks them', async () => {
		vi.mocked(LocalNotifications.getAll).mockResolvedValue({
			notifications: [
				{
					id: 1,
					extra: { source: 'deadline', catchUp: true, itemId: 1, deadline: 'd' }
				} as never,
				{ id: 2, extra: { source: 'deadline', itemId: 2, deadline: 'd2' } } as never
			]
		});
		markHandled(1, 'd');
		markHandled(2, 'd2');

		await cancelCatchUpNativeDeadlineNotifications();

		expect(LocalNotifications.cancel).toHaveBeenCalledWith({ notifications: [{ id: 1 }] });
		expect(getHandledDeadlines()).toEqual({ 2: 'd2' });
	});

	it('does nothing when no catch-up reminders are pending', async () => {
		vi.mocked(LocalNotifications.getAll).mockResolvedValue({
			notifications: [{ id: 2, extra: { source: 'deadline' } } as never]
		});

		await cancelCatchUpNativeDeadlineNotifications();

		expect(LocalNotifications.cancel).not.toHaveBeenCalled();
	});
});

describe('registerNativeDeadlineActionTypes', () => {
	afterEach(() => {
		capacitorMock.getPlatform.mockReturnValue('android');
	});

	it('registers the Complete/Reschedule action type, Reschedule kept background on Android', async () => {
		capacitorMock.getPlatform.mockReturnValue('android');

		await registerNativeDeadlineActionTypes();

		expect(LocalNotifications.registerActionTypes).toHaveBeenCalledWith({
			types: [
				{
					id: 'deadline',
					actions: [
						{ id: 'complete', title: 'Complete', foreground: false },
						{ id: 'snooze', title: 'Reschedule', foreground: false }
					]
				}
			]
		});
	});

	it('registers Reschedule as a foreground action on iOS, so the overlay can be shown', async () => {
		capacitorMock.getPlatform.mockReturnValue('ios');

		await registerNativeDeadlineActionTypes();

		expect(LocalNotifications.registerActionTypes).toHaveBeenCalledWith({
			types: [
				{
					id: 'deadline',
					actions: [
						{ id: 'complete', title: 'Complete', foreground: false },
						{ id: 'snooze', title: 'Reschedule', foreground: true }
					]
				}
			]
		});
	});
});

describe('listenForNativeDeadlineActions', () => {
	function performedNotification(overrides: { source?: string } = {}) {
		return {
			id: 1,
			title: '',
			body: '',
			extra: { listId: 1, itemId: 1, source: 'deadline', ...overrides }
		};
	}

	async function fireAction(
		actionId: string,
		notification = performedNotification(),
		onTap: (listId: number, itemId: number) => void = () => {},
		onReschedule: (listId: number, itemId: number) => void = () => {}
	) {
		listenForNativeDeadlineActions(onTap, onReschedule);
		const handler = vi.mocked(LocalNotifications.addListener).mock.calls[0][1] as (
			action: unknown
		) => void;
		handler({ actionId, notification });
		// The handler's own work is async but fire-and-forget (void) — flush microtasks.
		await Promise.resolve();
		await Promise.resolve();
	}

	it('checks off the item and cancels its notification on "complete"', async () => {
		vi.mocked(updateItem).mockResolvedValue(undefined);

		await fireAction('complete');

		expect(updateItem).toHaveBeenCalledWith(1, 1, { checked: true });
		expect(LocalNotifications.cancel).toHaveBeenCalledWith({ notifications: [{ id: 1 }] });
	});

	it('routes "snooze" (Reschedule) to onReschedule rather than mutating the item directly', async () => {
		const onReschedule = vi.fn();

		await fireAction('snooze', performedNotification(), () => {}, onReschedule);

		expect(onReschedule).toHaveBeenCalledWith(1, 1);
		expect(updateItem).not.toHaveBeenCalled();
	});

	it('logs rather than throwing when "complete" fails (e.g. a network error)', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const failure = new Error('network error');
		vi.mocked(updateItem).mockRejectedValue(failure);

		await fireAction('complete');

		expect(consoleError).toHaveBeenCalledWith(
			'Failed to complete item from notification action',
			failure
		);
		consoleError.mockRestore();
	});

	it('ignores an action on a notification from some other feature', async () => {
		await fireAction('complete', performedNotification({ source: 'something-else' }));

		expect(updateItem).not.toHaveBeenCalled();
	});

	it('ignores the plain tap-to-open action for item mutations', async () => {
		await fireAction('tap');

		expect(updateItem).not.toHaveBeenCalled();
	});

	it("routes the plain tap-to-open action to the notification's list/item via onTap", async () => {
		const onTap = vi.fn();

		await fireAction('tap', performedNotification(), onTap);

		expect(onTap).toHaveBeenCalledWith(1, 1);
	});

	it('does not call onTap for a "complete"/"snooze" action', async () => {
		const onTap = vi.fn();
		vi.mocked(updateItem).mockResolvedValue(undefined);

		await fireAction('complete', performedNotification(), onTap);

		expect(onTap).not.toHaveBeenCalled();
	});

	it('ignores an action id matching none of "complete"/"snooze"/"tap"', async () => {
		const onTap = vi.fn();
		const onReschedule = vi.fn();

		await fireAction('something-unrecognized', performedNotification(), onTap, onReschedule);

		expect(onTap).not.toHaveBeenCalled();
		expect(onReschedule).not.toHaveBeenCalled();
		expect(updateItem).not.toHaveBeenCalled();
	});
});
