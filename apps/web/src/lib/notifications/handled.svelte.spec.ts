import { afterEach, describe, expect, it, vi } from 'vitest';
import { getHandledDeadlines, markHandled, pruneHandled, resetHandledForTesting } from './handled';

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
		expect(() => pruneHandled(new Set())).not.toThrow();

		markHandled(1, '2026-12-08T09:00');
		expect(getHandledDeadlines()).toEqual({ 1: '2026-12-08T09:00' });
	});
});
