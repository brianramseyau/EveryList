import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	getHandledDeadlines,
	markHandled,
	markHandledMany,
	resetHandledForTesting,
	unmarkHandled,
	unmarkHandledMany
} from './handled';

const STORAGE_KEY = 'everylist:deadline-notification-handled';
const SERVER_URL_KEY = 'everylist:serverUrl';

function setServer(url: string): void {
	window.localStorage.setItem(SERVER_URL_KEY, url);
}

afterEach(() => {
	resetHandledForTesting();
	window.localStorage.removeItem(SERVER_URL_KEY);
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

	it('records a batch in a single storage write', () => {
		const setItem = vi.spyOn(Storage.prototype, 'setItem');

		markHandledMany([
			{ itemId: 1, deadline: 'a' },
			{ itemId: 2, deadline: 'b' }
		]);

		expect(getHandledDeadlines()).toEqual({ 1: 'a', 2: 'b' });
		expect(setItem).toHaveBeenCalledTimes(1);
	});

	it('ignores an empty batch', () => {
		const setItem = vi.spyOn(Storage.prototype, 'setItem');

		markHandledMany([]);

		expect(setItem).not.toHaveBeenCalled();
	});

	it('replaces the deadline when an item is handled again', () => {
		markHandled(1, '2026-09-05T11:00');
		markHandled(1, '2026-09-06T11:00');
		expect(getHandledDeadlines()).toEqual({ 1: '2026-09-06T11:00' });
	});

	it('namespaces entries by server, so switching servers does not skip unrelated items', () => {
		setServer('https://a.example.com');
		markHandled(1, '2026-12-08T09:00');
		expect(getHandledDeadlines()).toEqual({ 1: '2026-12-08T09:00' });

		setServer('https://b.example.com');
		expect(getHandledDeadlines()).toEqual({});
		markHandled(1, '2026-12-08T09:00');
		expect(getHandledDeadlines()).toEqual({ 1: '2026-12-08T09:00' });

		setServer('https://a.example.com');
		expect(getHandledDeadlines()).toEqual({ 1: '2026-12-08T09:00' });
	});

	it('removes an entry when the reminder is cancelled before delivery', () => {
		markHandled(1, '2026-09-05T11:00');

		unmarkHandled(1, '2026-09-05T11:00');

		expect(getHandledDeadlines()).toEqual({});
	});

	it('keeps a newer deadline entry when an older reminder is cancelled', () => {
		markHandled(1, '2026-09-06T11:00');

		unmarkHandled(1, '2026-09-05T11:00');

		expect(getHandledDeadlines()).toEqual({ 1: '2026-09-06T11:00' });
	});

	it('removes an entry regardless of deadline when none is given', () => {
		markHandled(1, '2026-09-05T11:00');

		unmarkHandled(1);

		expect(getHandledDeadlines()).toEqual({});
	});

	it('is a no-op for an absent entry or namespace', () => {
		expect(() => unmarkHandled(1, '2026-09-05T11:00')).not.toThrow();
		markHandled(1, '2026-09-05T11:00');
		expect(() => unmarkHandled(2)).not.toThrow();
		expect(getHandledDeadlines()).toEqual({ 1: '2026-09-05T11:00' });
	});

	it('keeps delivery evidence in memory when storage writes fail', () => {
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('quota exceeded');
		});

		markHandled(1, 'd');

		expect(getHandledDeadlines()).toEqual({ 1: 'd' });
	});

	it('rejects an array-shaped ledger', () => {
		window.localStorage.setItem(STORAGE_KEY, '[]');
		expect(getHandledDeadlines()).toEqual({});

		markHandled(1, 'd');
		expect(getHandledDeadlines()).toEqual({ 1: 'd' });
	});

	it('rejects an array-shaped server entry', () => {
		window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ [window.location.origin]: [] }));
		expect(getHandledDeadlines()).toEqual({});

		markHandled(1, 'd');
		expect(getHandledDeadlines()).toEqual({ 1: 'd' });
	});

	it('removes a batch of cancelled entries, leaving newer deadlines', () => {
		markHandled(1, 'a');
		markHandled(2, 'b');
		markHandled(3, 'c');

		unmarkHandledMany([
			{ itemId: 1, deadline: 'a' },
			{ itemId: 2, deadline: 'wrong' },
			{ itemId: 3 }
		]);

		expect(getHandledDeadlines()).toEqual({ 2: 'b' });
	});

	it('ignores an empty cancel batch', () => {
		markHandled(1, 'a');
		unmarkHandledMany([]);
		expect(getHandledDeadlines()).toEqual({ 1: 'a' });
	});

	it('treats a corrupt stored value as an empty ledger', () => {
		window.localStorage.setItem(STORAGE_KEY, 'not json');
		expect(getHandledDeadlines()).toEqual({});
	});

	it('treats a non-object stored value as an empty ledger', () => {
		window.localStorage.setItem(STORAGE_KEY, '"hello"');
		expect(getHandledDeadlines()).toEqual({});
	});

	it('treats a null stored value as an empty ledger', () => {
		window.localStorage.setItem(STORAGE_KEY, 'null');
		expect(getHandledDeadlines()).toEqual({});
	});

	it('ignores a non-object entry for the current server and can replace it', () => {
		const key = window.location.origin;
		window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ [key]: 'nope' }));

		expect(getHandledDeadlines()).toEqual({});

		markHandled(1, '2026-12-08T09:00');
		expect(getHandledDeadlines()).toEqual({ 1: '2026-12-08T09:00' });
	});
});
