import { describe, expect, it } from 'vitest';
import {
	getHandledDeadlines,
	markHandled,
	markHandledMany,
	resetHandledForTesting,
	serverIdentity,
	unmarkHandled,
	unmarkHandledMany
} from './handled';

// Plain node spec — no `window`, mirroring sync.spec.ts's SSR-guard coverage.
describe('handled deadline ledger without window', () => {
	it('reads as empty', () => {
		expect(getHandledDeadlines()).toEqual({});
		expect(serverIdentity()).toBe('');
	});

	it('mark/unmark/reset are safe no-ops', () => {
		markHandled(1, '2026-09-05');
		markHandledMany([{ itemId: 2, deadline: '2026-09-06' }]);
		unmarkHandled(1);
		unmarkHandledMany([{ itemId: 2 }]);
		resetHandledForTesting();
		expect(getHandledDeadlines()).toEqual({});
	});
});
