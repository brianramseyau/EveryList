import { describe, expect, it } from 'vitest';
import {
	getHandledDeadlines,
	markHandled,
	pruneHandled,
	resetHandledForTesting,
	unmarkHandled
} from './handled';

// Plain node spec — no `window`, mirroring sync.spec.ts's SSR-guard coverage.
describe('handled deadline ledger without window', () => {
	it('reads as empty', () => {
		expect(getHandledDeadlines()).toEqual({});
	});

	it('mark/prune/unmark/reset are safe no-ops', () => {
		markHandled(1, '2026-09-05');
		pruneHandled(new Set());
		unmarkHandled(1);
		resetHandledForTesting();
		expect(getHandledDeadlines()).toEqual({});
	});
});
