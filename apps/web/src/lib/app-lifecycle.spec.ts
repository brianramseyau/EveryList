import { describe, expect, it } from 'vitest';
import {
	onAppResume,
	onAppBackground,
	startAppLifecycle,
	resetAppLifecycleForTesting
} from './app-lifecycle';

// Runs in the node (SSR/prerender) project — no window/document, so the lifecycle module must be
// a safe no-op rather than throwing on import or subscription.
describe('app-lifecycle without a window', () => {
	it('start and subscriptions are no-ops during SSR', () => {
		expect(() => startAppLifecycle()).not.toThrow();
		const offResume = onAppResume(() => {});
		const offBackground = onAppBackground(() => {});
		expect(() => offResume()).not.toThrow();
		expect(() => offBackground()).not.toThrow();
		resetAppLifecycleForTesting();
	});
});
