import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';

export type AppResumeListener = () => void | Promise<void>;
type AppBackgroundListener = () => void;

const resumeListeners = new Set<AppResumeListener>();
const backgroundListeners = new Set<AppBackgroundListener>();

let started = false;
let active = true;
let backgrounded = false;
let teardown: (() => void) | null = null;
let resumeDispatch: Promise<void> = Promise.resolve();

/** Backstop deadline for any awaited resume listener: a stuck request must not hold every later
 * foreground transition behind it. The page's own bounded load and realtime's bounded reconnect
 * normally finish well before this. */
const RESUME_LISTENER_TIMEOUT_MS = 10_000;

function notifyBackground() {
	for (const listener of [...backgroundListeners]) listener();
}

function goBackground(notify: boolean) {
	active = false;
	if (notify && !backgrounded) {
		backgrounded = true;
		notifyBackground();
	}
}

function becomeActive() {
	if (active) return;
	active = true;
	backgrounded = false;
	// Serialise resume work and await each listener in registration order. The list page's
	// realtime listener registers before its refresh listener, so the socket is rebuilt before
	// the authoritative fetch starts. A throwing listener must not block the rest.
	resumeDispatch = resumeDispatch.then(async () => {
		for (const listener of [...resumeListeners]) {
			let timeoutId!: ReturnType<typeof setTimeout>;
			try {
				await Promise.race([
					Promise.resolve().then(listener),
					new Promise<void>((resolve) => {
						timeoutId = setTimeout(resolve, RESUME_LISTENER_TIMEOUT_MS);
					})
				]);
			} catch {
				// Isolated — each consumer owns its own failure handling.
			} finally {
				clearTimeout(timeoutId);
			}
		}
	});
}

function startWebAdapter(): () => void {
	active = !document.hidden;

	const onVisibilityChange = () => {
		if (document.hidden) goBackground(true);
		else becomeActive();
	};
	const onPageHide = () => goBackground(true);
	const onPageShow = () => {
		if (!document.hidden) becomeActive();
	};
	const onBlur = () => {
		if (!document.hidden) goBackground(false);
	};
	const onFocus = () => {
		if (!document.hidden) becomeActive();
	};

	document.addEventListener('visibilitychange', onVisibilityChange);
	window.addEventListener('pagehide', onPageHide);
	window.addEventListener('pageshow', onPageShow);
	window.addEventListener('blur', onBlur);
	window.addEventListener('focus', onFocus);

	return () => {
		document.removeEventListener('visibilitychange', onVisibilityChange);
		window.removeEventListener('pagehide', onPageHide);
		window.removeEventListener('pageshow', onPageShow);
		window.removeEventListener('blur', onBlur);
		window.removeEventListener('focus', onFocus);
	};
}

function startNativeAdapter(): () => void {
	active = true;
	const stateHandle = App.addListener('appStateChange', ({ isActive }) => {
		if (isActive) becomeActive();
		else goBackground(true);
	});
	const resumeHandle = App.addListener('resume', () => becomeActive());

	return () => {
		void Promise.all([stateHandle, resumeHandle])
			.then((handles) => handles.forEach((handle) => handle.remove()))
			.catch(() => {
				// Adapter removal is best-effort during teardown.
			});
	};
}

/**
 * Starts the single platform lifecycle adapter: Capacitor app-state events on native, and
 * visibility/page-lifecycle/focus events on the web/PWA. Idempotent and SSR-safe. Consumers
 * normally just call `onAppResume` / `onAppBackground`, which start it lazily; the root layout
 * also calls this explicitly at boot.
 */
export function startAppLifecycle(): void {
	if (started || typeof window === 'undefined' || typeof document === 'undefined') return;
	started = true;
	teardown = Capacitor.isNativePlatform() ? startNativeAdapter() : startWebAdapter();
}

/**
 * Registers a listener for the app returning to the foreground. Web and native both emit this
 * after an inactive → active transition, coalescing visibility/pageshow/focus (or Capacitor
 * appStateChange/resume) into one signal. Listeners run sequentially and may return a promise to
 * delay later listeners — realtime uses that to finish rebuilding the SSE subscription before the
 * list page fetches its fresh snapshot.
 */
export function onAppResume(listener: AppResumeListener): () => void {
	startAppLifecycle();
	resumeListeners.add(listener);
	return () => resumeListeners.delete(listener);
}

/** Registers a listener for the app leaving the foreground (used for passcode re-locking). */
export function onAppBackground(listener: AppBackgroundListener): () => void {
	startAppLifecycle();
	backgroundListeners.add(listener);
	return () => backgroundListeners.delete(listener);
}

/** Test-only: resolves once the currently queued resume listeners have finished. */
export function flushAppLifecycleForTesting(): Promise<void> {
	return resumeDispatch;
}

/** Test-only: removes the active adapter and clears all listeners/state between specs. */
export function resetAppLifecycleForTesting(): void {
	teardown?.();
	teardown = null;
	resumeListeners.clear();
	backgroundListeners.clear();
	started = false;
	active = true;
	backgrounded = false;
	resumeDispatch = Promise.resolve();
}
