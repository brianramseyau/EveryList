import { describe, expect, it } from 'vitest';
import type { ItemDto, ListDto } from '@everylist/shared';
import {
	computeOverduePendingDeadlines,
	computeScheduledDeadlines,
	notificationBody
} from './scheduled-deadlines';

function makeList(overrides: Partial<ListDto> = {}): ListDto {
	return {
		id: 1,
		name: 'Chores',
		color: '#000000',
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
		deadline: null,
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

describe('computeScheduledDeadlines', () => {
	const now = new Date(2026, 8, 5, 12, 0);

	it('schedules a future datetime deadline at its exact time', () => {
		const list = makeList();
		const item = makeItem({ deadline: '2026-09-05T14:30' });
		const result = computeScheduledDeadlines([list], new Map([[1, [item]]]), now);

		expect(result).toEqual([
			{
				itemId: 1,
				listId: 1,
				title: 'Return library book',
				body: '',
				at: new Date(2026, 8, 5, 14, 30),
				deadline: '2026-09-05T14:30'
			}
		]);
	});

	it('schedules a future date-only deadline at 9am that day', () => {
		const list = makeList();
		const item = makeItem({ deadline: '2026-09-06' });
		const result = computeScheduledDeadlines([list], new Map([[1, [item]]]), now);

		expect(result).toEqual([
			{
				itemId: 1,
				listId: 1,
				title: 'Return library book',
				body: '',
				at: new Date(2026, 8, 6, 9, 0),
				deadline: '2026-09-06'
			}
		]);
	});

	it('skips a list with useDeadline off', () => {
		const list = makeList({ useDeadline: false });
		const item = makeItem({ deadline: '2026-09-06' });
		expect(computeScheduledDeadlines([list], new Map([[1, [item]]]), now)).toEqual([]);
	});

	it('skips an item with no deadline', () => {
		const list = makeList();
		const item = makeItem({ deadline: null });
		expect(computeScheduledDeadlines([list], new Map([[1, [item]]]), now)).toEqual([]);
	});

	it('skips a checked item', () => {
		const list = makeList();
		const item = makeItem({ deadline: '2026-09-06', checked: true });
		expect(computeScheduledDeadlines([list], new Map([[1, [item]]]), now)).toEqual([]);
	});

	it('skips an already-due/overdue deadline (no retroactive local notification)', () => {
		const list = makeList();
		const item = makeItem({ deadline: '2026-09-05T09:00' });
		expect(computeScheduledDeadlines([list], new Map([[1, [item]]]), now)).toEqual([]);
	});

	it('skips a list with no fetched items', () => {
		const list = makeList();
		expect(computeScheduledDeadlines([list], new Map(), now)).toEqual([]);
	});

	it('uses the item name as the title and its notes as the body', () => {
		const list = makeList();
		const item = makeItem({ deadline: '2026-09-06', notes: 'Ask at the front desk' });
		const result = computeScheduledDeadlines([list], new Map([[1, [item]]]), now);

		expect(result[0].title).toBe('Return library book');
		expect(result[0].body).toBe('Ask at the front desk');
	});
});

describe('computeOverduePendingDeadlines', () => {
	const now = new Date(2026, 8, 5, 12, 0);

	it('returns an overdue unchecked item whose deadline has passed', () => {
		const list = makeList();
		const item = makeItem({ deadline: '2026-09-05T11:00' });
		const result = computeOverduePendingDeadlines([list], new Map([[1, [item]]]), {}, now);

		expect(result).toEqual([
			{
				itemId: 1,
				listId: 1,
				title: 'Return library book',
				body: '',
				at: new Date(2026, 8, 5, 11, 0),
				deadline: '2026-09-05T11:00'
			}
		]);
	});

	it('includes a date-only deadline from an earlier day', () => {
		const list = makeList();
		const item = makeItem({ deadline: '2026-09-04' });
		expect(computeOverduePendingDeadlines([list], new Map([[1, [item]]]), {}, now)).toHaveLength(1);
	});

	it('skips a future, checked, no-deadline, or useDeadline-off item', () => {
		const list = makeList({ useDeadline: false });
		const item = makeItem({ deadline: '2026-09-05T11:00' });
		expect(computeOverduePendingDeadlines([list], new Map([[1, [item]]]), {}, now)).toEqual([]);

		const activeList = makeList();
		expect(
			computeOverduePendingDeadlines(
				[activeList],
				new Map([[1, [{ ...item, deadline: '2026-09-05T13:00' }]]]),
				{},
				now
			)
		).toEqual([]);
		expect(
			computeOverduePendingDeadlines(
				[activeList],
				new Map([[1, [{ ...item, checked: true }]]]),
				{},
				now
			)
		).toEqual([]);
		expect(
			computeOverduePendingDeadlines(
				[activeList],
				new Map([[1, [{ ...item, deadline: null }]]]),
				{},
				now
			)
		).toEqual([]);
	});

	it('skips an item already handled for the same deadline', () => {
		const list = makeList();
		const item = makeItem({ deadline: '2026-09-05T11:00' });
		expect(
			computeOverduePendingDeadlines([list], new Map([[1, [item]]]), { 1: '2026-09-05T11:00' }, now)
		).toEqual([]);
	});

	it('re-qualifies when the handled deadline has been edited', () => {
		const list = makeList();
		const item = makeItem({ deadline: '2026-09-05T11:00' });
		expect(
			computeOverduePendingDeadlines([list], new Map([[1, [item]]]), { 1: '2026-09-04T11:00' }, now)
		).toHaveLength(1);
	});

	it('skips items older than maxAgeDays, but keeps ones inside the window', () => {
		const list = makeList();
		const old = makeItem({ id: 1, deadline: '2026-08-28T11:00' });
		const recent = makeItem({ id: 2, deadline: '2026-08-30T11:00' });
		const result = computeOverduePendingDeadlines([list], new Map([[1, [old, recent]]]), {}, now, {
			maxAgeDays: 7
		});

		expect(result.map((notification) => notification.itemId)).toEqual([2]);
	});

	it('force ignores both the ledger and the age window', () => {
		const list = makeList();
		const item = makeItem({ id: 1, deadline: '2026-08-20T11:00' });
		const result = computeOverduePendingDeadlines(
			[list],
			new Map([[1, [item]]]),
			{ 1: '2026-08-20T11:00' },
			now,
			{ maxAgeDays: 7, force: true }
		);

		expect(result).toHaveLength(1);
	});

	it('returns nothing for a list with no fetched items', () => {
		expect(computeOverduePendingDeadlines([makeList()], new Map(), {}, now)).toEqual([]);
	});
});

describe('notificationBody', () => {
	it('returns an empty string when there are no notes', () => {
		expect(notificationBody(null)).toBe('');
	});

	it('returns notes unchanged when within the length limit', () => {
		expect(notificationBody('Ask at the front desk')).toBe('Ask at the front desk');
	});

	it('truncates long notes with an ellipsis', () => {
		const notes = 'a'.repeat(200);
		const result = notificationBody(notes);

		expect(result.length).toBe(150);
		expect(result.endsWith('…')).toBe(true);
		expect(result.startsWith('a'.repeat(149))).toBe(true);
	});
});
