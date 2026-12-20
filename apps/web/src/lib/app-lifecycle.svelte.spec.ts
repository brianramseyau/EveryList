import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const isNativePlatform = vi.fn(() => false);
const addListener = vi.fn();

vi.mock('@capacitor/core', () => ({
	Capacitor: { isNativePlatform: () => isNativePlatform() }
}));
vi.mock('@capacitor/app', () => ({
	App: { addListener: (...args: unknown[]) => addListener(...args) }
}));

const {
	startAppLifecycle,
	onAppResume,
	onAppBackground,
	flushAppLifecycleForTesting,
	resetAppLifecycleForTesting
} = await import('./app-lifecycle');

function setHidden(hidden: boolean) {
	Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
	document.dispatchEvent(new Event('visibilitychange'));
}

async function resumeViaVisibility() {
	setHidden(true);
	setHidden(false);
	await flushAppLifecycleForTesting();
}

describe('app-lifecycle', () => {
	beforeEach(() => {
		resetAppLifecycleForTesting();
		isNativePlatform.mockReturnValue(false);
		addListener.mockReset();
		Object.defineProperty(document, 'hidden', { value: false, configurable: true });
	});

	afterEach(() => {
		vi.useRealTimers();
		resetAppLifecycleForTesting();
		Object.defineProperty(document, 'hidden', { value: false, configurable: true });
		vi.clearAllMocks();
	});

	it('emits one resume for a hidden → visible + focus burst', async () => {
		const listener = vi.fn();
		onAppResume(listener);

		setHidden(true);
		setHidden(false);
		window.dispatchEvent(new Event('focus'));
		await flushAppLifecycleForTesting();

		expect(listener).toHaveBeenCalledTimes(1);
	});

	it('does not emit a resume on initial subscription before a background transition', async () => {
		const listener = vi.fn();
		onAppResume(listener);
		window.dispatchEvent(new Event('focus'));
		await flushAppLifecycleForTesting();

		expect(listener).not.toHaveBeenCalled();
	});

	it('emits background on hidden even when a window blur happened first', () => {
		const listener = vi.fn();
		onAppBackground(listener);

		window.dispatchEvent(new Event('blur'));
		setHidden(true);

		expect(listener).toHaveBeenCalledTimes(1);
	});

	it('does not emit background for a plain window blur', () => {
		const listener = vi.fn();
		onAppBackground(listener);

		window.dispatchEvent(new Event('blur'));

		expect(listener).not.toHaveBeenCalled();
	});

	it('ignores pageshow, focus and blur while the document is hidden', async () => {
		const resumed = vi.fn();
		const backgrounded = vi.fn();
		onAppResume(resumed);
		onAppBackground(backgrounded);

		setHidden(true);
		window.dispatchEvent(new Event('pageshow'));
		window.dispatchEvent(new Event('blur'));
		window.dispatchEvent(new Event('focus'));
		await flushAppLifecycleForTesting();

		expect(resumed).not.toHaveBeenCalled();
		expect(backgrounded).toHaveBeenCalledTimes(1);
	});

	it('treats a bfcache pageshow as a resume', async () => {
		const listener = vi.fn();
		onAppResume(listener);

		window.dispatchEvent(new Event('pagehide'));
		window.dispatchEvent(new Event('pageshow'));
		await flushAppLifecycleForTesting();

		expect(listener).toHaveBeenCalledTimes(1);
	});

	it('runs resume listeners in registration order and awaits async work', async () => {
		const order: string[] = [];
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let signalListenerStarted!: () => void;
		const listenerStarted = new Promise<void>((resolve) => {
			signalListenerStarted = resolve;
		});
		onAppResume(async () => {
			order.push('first-start');
			signalListenerStarted();
			await gate;
			order.push('first-end');
		});
		onAppResume(() => {
			order.push('second');
		});

		setHidden(true);
		setHidden(false);
		await listenerStarted;
		expect(order).toEqual(['first-start']);
		release();
		await flushAppLifecycleForTesting();

		expect(order).toEqual(['first-start', 'first-end', 'second']);
	});

	it('bounds a listener that never settles so later resume work still runs', async () => {
		vi.useFakeTimers();
		const later = vi.fn();
		onAppResume(() => new Promise<void>(() => {}));
		onAppResume(later);

		setHidden(true);
		setHidden(false);
		await vi.advanceTimersByTimeAsync(0);
		expect(later).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(10_000);
		await flushAppLifecycleForTesting();

		expect(later).toHaveBeenCalledTimes(1);
	});

	it('continues to later listeners when an earlier one throws', async () => {
		const second = vi.fn();
		onAppResume(() => {
			throw new Error('boom');
		});
		onAppResume(second);

		await resumeViaVisibility();

		expect(second).toHaveBeenCalledTimes(1);
	});

	it('unsubscribe removes both resume and background listeners', async () => {
		const resumeListener = vi.fn();
		const backgroundListener = vi.fn();
		const offResume = onAppResume(resumeListener);
		const offBackground = onAppBackground(backgroundListener);

		offResume();
		offBackground();
		setHidden(true);
		setHidden(false);
		await flushAppLifecycleForTesting();

		expect(resumeListener).not.toHaveBeenCalled();
		expect(backgroundListener).not.toHaveBeenCalled();
	});

	it('uses the native adapter when Capacitor reports native and coalesces appStateChange/resume', async () => {
		isNativePlatform.mockReturnValue(true);
		const handlers: Record<string, (payload?: unknown) => void> = {};
		const remove = vi.fn().mockResolvedValue(undefined);
		addListener.mockImplementation((event: string, handler: (payload?: unknown) => void) => {
			handlers[event] = handler;
			return Promise.resolve({ remove });
		});
		const resumed = vi.fn();
		const backgrounded = vi.fn();
		onAppResume(resumed);
		onAppBackground(backgrounded);

		handlers.appStateChange({ isActive: false });
		handlers.appStateChange({ isActive: true });
		handlers.resume();
		await flushAppLifecycleForTesting();

		expect(resumed).toHaveBeenCalledTimes(1);
		expect(backgrounded).toHaveBeenCalledTimes(1);

		resetAppLifecycleForTesting();
		await Promise.resolve();
		await Promise.resolve();
		expect(remove).toHaveBeenCalledTimes(2);
	});

	it('swallows adapter teardown rejection', async () => {
		isNativePlatform.mockReturnValue(true);
		addListener.mockReturnValue(Promise.reject(new Error('no bridge')));
		onAppResume(vi.fn());

		expect(() => resetAppLifecycleForTesting()).not.toThrow();
		await Promise.resolve();
		await Promise.resolve();
	});

	it('is idempotent — calling start again does not attach a second web adapter', async () => {
		const listener = vi.fn();
		onAppResume(listener);
		startAppLifecycle();

		await resumeViaVisibility();

		expect(listener).toHaveBeenCalledTimes(1);
	});
});
