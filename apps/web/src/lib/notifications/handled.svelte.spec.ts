import { afterEach, describe, expect, it, vi } from 'vitest';
import { getHandledDeadlines, markHandled, pruneHandled, resetHandledForTesting } from './handled';

const STORAGE_KEY = 'everylist:deadline-notification-handled';

afterEach(() => {
	resetHandledForTesting();
	vi.restoreAllMocks();
});

describe('handled deadline ledger', () => {
	it('starts empty', () => {
		expect(getHandledDeadlines()).toEqual({});
	});

	it('records and reads an entry', () => {
		markHandled(1, '2026-09-05T11:00');
		expect(getHandledDeadlines()).toEqual({ 1: '2026-09-05T11:00' });
	});

	it('replaces the deadline when an item is handled again', () => {
		markHandled(1, '2026-09-05T11:00');
		markHandled(1, '2026-09-06T11:00');
		expect(getHandledDeadlines()).toEqual({ 1: '2026-09-06T11:00' });
	});

	it('prunes entries no longer in the live item set', () => {
		markHandled(1, 'a');
		markHandled(2, 'b');

		pruneHandled(new Set([2]));

		expect(getHandledDeadlines()).toEqual({ 2: 'b' });
	});

	it('does not rewrite storage when nothing is pruned', () => {
		markHandled(1, 'a');
		const setItem = vi.spyOn(Storage.prototype, 'setItem');

		pruneHandled(new Set([1]));

		expect(setItem).not.toHaveBeenCalled();
	});

	it('treats corrupt JSON as an empty ledger', () => {
		window.localStorage.setItem(STORAGE_KEY, 'not json');
		expect(getHandledDeadlines()).toEqual({});
	});

	it('treats a non-object JSON value as an empty ledger', () => {
		window.localStorage.setItem(STORAGE_KEY, '"hello"');
		expect(getHandledDeadlines()).toEqual({});
	});

	it('treats a null JSON value as an empty ledger', () => {
		window.localStorage.setItem(STORAGE_KEY, 'null');
		expect(getHandledDeadlines()).toEqual({});
	});
});
