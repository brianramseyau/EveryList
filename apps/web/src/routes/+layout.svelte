<script lang="ts">
	import { onMount } from 'svelte';
	import { Capacitor } from '@capacitor/core';
	import { App } from '@capacitor/app';
	import { afterNavigate, goto, onNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import './layout.css';
	import favicon from '$lib/assets/favicon.svg';
	import { getToken, syncAuthToNative, syncTokenToServiceWorker } from '$lib/api/token';
	import { startAuthRotation } from '$lib/api/auth-rotation';
	import { reconcileImpersonation } from '$lib/api/impersonation.svelte';
	import { getServerUrl } from '$lib/api/server-url';
	import { fetchSetupStatus } from '$lib/api/setup';
	import { isRemoteClient } from '$lib/platform/desktop';
	import {
		isIngress,
		ingressBase,
		isImplicitHaSignInSuppressed,
		stripIngressPrefix
	} from '$lib/api/ingress';
	import { loginWithHomeAssistantIdentity } from '$lib/api/auth';
	import { initTheme } from '$lib/theme';
	import { initAccent } from '$lib/accent';
	import { initOrientation } from '$lib/orientation';
	import { initShakeToUndo, stopShakeListening } from '$lib/shake';
	import { runUndo } from '$lib/undo';
	import { disablePinchZoom } from '$lib/pinch-zoom';
	import { consumeNavDirection, consumeSkipTransition } from '$lib/nav-direction';
	import { startAppLifecycle } from '$lib/app-lifecycle';
	import { startFlushLoop } from '$lib/offline/flush';
	import { startConnectivityMonitor } from '$lib/offline/connectivity.svelte';
	import { startBackgroundSync } from '$lib/offline/background-sync';
	import { initInstallPrompt } from '$lib/pwa/install-prompt';
	import { clearBadge, refreshBadgeCount } from '$lib/pwa/badge';
	import {
		catchUpDeadlineNotifications,
		getDeadlineNotificationsPreference,
		shouldCatchUpAfterLogin,
		resyncDeadlineNotifications,
		shouldAutoCatchUpDeadlineNotifications
	} from '$lib/notifications/sync';
	import {
		listenForNativeDeadlineActions,
		registerNativeDeadlineActionTypes
	} from '$lib/notifications/native';
	import { setUpdateRegistration } from '$lib/pwa/update';
	import BottomNav from '$lib/components/BottomNav.svelte';
	import SyncStatusIcon from '$lib/components/SyncStatusIcon.svelte';
	import ImpersonationBanner from '$lib/components/ImpersonationBanner.svelte';

	let { children } = $props();

	let loggedIn = $state(false);

	function refreshAuth() {
		loggedIn = Boolean(getToken());
		reconcileImpersonation();
	}

	function syncBadge() {
		if (loggedIn) void refreshBadgeCount();
		else clearBadge();
	}

	/** Reschedules native/Electron local deadline notifications — a no-op on web
	 * (server-driven Web Push instead) or when the user hasn't turned the
	 * feature on. Called on launch, on native app resume, and periodically
	 * while the app stays open, since native/Electron's local schedule is
	 * otherwise frozen from whenever it was last computed: an item added,
	 * edited, or checked off (or a list's useDeadline toggled) after that
	 * point wouldn't be reflected until the next of these triggers. See
	 * PLAN_26_PHASE_DEADLINE_NOTIFICATIONS.md. */
	function syncDeadlineNotifications() {
		if (loggedIn && getDeadlineNotificationsPreference()) void resyncDeadlineNotifications();
	}

	/** Launch/resume variant: resync first, then catch up on overdue items.
	 * Awaiting the resync matters on native — its cancel pass must finish before
	 * catch-up schedules its now+1s reminders, or a concurrent resync could
	 * cancel the fresh reminder before it fires (PLAN_38). Both passes swallow
	 * their own failures so a launch never surfaces an unhandled rejection. */
	async function refreshDeadlineNotifications() {
		if (!loggedIn || !getDeadlineNotificationsPreference()) return;
		await resyncDeadlineNotifications().catch(() => {});
		if (!shouldAutoCatchUpDeadlineNotifications(loggedIn)) return;
		await catchUpDeadlineNotifications().catch(() => {});
	}

	// Matches the server scheduler's own minute-ish granularity closely enough that a change
	// made while the app is open is reflected well within its deadline's precision, without
	// resyncing (a full lists+items refetch) on every single item mutation across the app.
	const DEADLINE_NOTIFICATIONS_RESYNC_INTERVAL_MS = 5 * 60 * 1000;

	/**
	 * A fresh instance with no user yet needs the first-run setup wizard before anything else —
	 * see routes/setup/+page.svelte. Only checked while logged out (an existing session proves
	 * setup already happened) and never from /setup itself (which does its own, more authoritative
	 * check and would otherwise fight this redirect). Also runs on "/" even though routes/+page.ts's
	 * own `load` already performs this same check there — a deliberate, cheap-enough duplicate
	 * request that acts as a backstop if that `load` call ever times out or is skipped, rather than
	 * leaving a fresh instance with no path to /setup at all. Fails open on a network error, same
	 * reasoning as login/signup's fetchMeta fallback — /setup and every other route re-validate
	 * server-side regardless, so silently doing nothing here is safe.
	 */
	async function redirectToSetupIfNeeded() {
		try {
			const status = await fetchSetupStatus();
			if (status.needsSetup) await goto(resolve('/setup'));
		} catch {
			// Fail open — see comment above.
		}
	}

	/**
	 * Silent Home Assistant sign-in (PLAN_27_PHASE_HOME_ASSISTANT_ADDON.md): Supervisor's
	 * Ingress proxy already told the server who's looking at the page (see
	 * ha_auth_controller.ts's loginImplicit) — if that HA username is linked to an EveryList
	 * account, sign in with no login screen at all, the same no-prompt behavior other HA add-ons
	 * (e.g. AdGuard Home) already have under Ingress. Returns whether it succeeded — the common
	 * case (no detected identity, or detected but unlinked) isn't an error, just "nothing to do
	 * here", so the caller falls through to its normal logged-out handling unchanged. Skipped
	 * entirely once `logout()` has suppressed it for this session — otherwise a linked user's very
	 * next page load would sign them right back in, making "log out" a no-op under Ingress.
	 */
	async function attemptImplicitHaSignIn(): Promise<boolean> {
		if (isImplicitHaSignInSuppressed()) return false;
		try {
			await loginWithHomeAssistantIdentity();
			refreshAuth();
			syncBadge();
			void refreshDeadlineNotifications();
			// ingressBase() + resolve('/lists') is always this app's own resolved path with the
			// Ingress prefix prepended — safe, but not statically verifiable by the lint rule, same
			// technique login/+page.svelte's own HA sign-in uses.
			// eslint-disable-next-line svelte/no-navigation-without-resolve
			await goto(`${ingressBase()}${resolve('/lists')}`);
			return true;
		} catch {
			return false;
		}
	}

	// Navigating to the item editor that is already on screen (e.g. its notification's
	// Reschedule action) replaces the current history entry instead of pushing a duplicate
	// editor: two edit entries in a row are indistinguishable to the editor's origin tracking,
	// and returning from the second would leave the first behind it.
	function gotoItemEditor(listId: string, itemId: string, query = ''): void {
		const itemPath = resolve('/lists/[id]/items/[itemId]', { id: listId, itemId });
		if (page.url.pathname === itemPath) {
			// Keep page.state — the editor records its list origin there.
			// eslint-disable-next-line svelte/no-navigation-without-resolve
			void goto(`${itemPath}${query}`, { replaceState: true, state: page.state });
			return;
		}
		if (query) {
			// eslint-disable-next-line svelte/no-navigation-without-resolve
			void goto(`${itemPath}${query}`);
			return;
		}
		void goto(itemPath);
	}

	onMount(() => {
		// Native/desktop builds have no baked-in server address (PLAN_13_PHASE_NATIVE_APP_SHELL.md §1,
		// PLAN_22_PHASE_DESKTOP_APP_ELECTRON.md §1/§4) — gate here rather than on /login itself, since a
		// fresh install also has no token, and every other API call (including login) needs
		// somewhere real to point before it can work at all.
		const serverSetupPath = resolve('/server-setup');
		const noServerConfigured = isRemoteClient() && !getServerUrl();
		// page.url always reflects the real browser URL, Ingress prefix included - reroute() only
		// changes what the router matches internally, never what page.url exposes - so compare
		// against the prefix-stripped path, not page.url.pathname directly. See
		// $lib/api/ingress.ts's stripIngressPrefix.
		const currentPath = stripIngressPrefix(page.url.pathname);
		if (noServerConfigured && currentPath !== serverSetupPath) {
			void goto(serverSetupPath);
		} else if (!getToken() && currentPath !== resolve('/setup')) {
			if (isIngress()) {
				void attemptImplicitHaSignIn().then((signedIn) => {
					if (!signedIn) void redirectToSetupIfNeeded();
				});
			} else {
				void redirectToSetupIfNeeded();
			}
		}
		initTheme();
		initAccent();
		void initOrientation();
		initShakeToUndo(() => void runUndo());
		disablePinchZoom();
		refreshAuth();
		syncBadge();
		void refreshDeadlineNotifications();
		// Native deep links (PLAN_18_PHASE_ANDROID_HOME_SCREEN_WIDGET.md): the Android widget's "open item" tap hands us
		// `everylist://lists/<id>/items/<itemId>`, which the native shell funnels back into the
		// WebView as this event. Route it to the item editor. Gated to the native build — the
		// PWA/Docker build has no such scheme, and a stale global listener would only matter there.
		// Skipped while logged out: the item editor (and this whole app) needs a session, and the
		// login redirect flow is what a normal app launch already handles.
		let deepLinkHandle: ReturnType<typeof App.addListener> | null = null;
		let resumeHandle: ReturnType<typeof App.addListener> | null = null;
		let notificationActionHandle: ReturnType<typeof listenForNativeDeadlineActions> | null = null;
		if (Capacitor.isNativePlatform()) {
			// Belt-and-suspenders re-mirror for a device that logged in before the Android
			// "Complete"/"Snooze" background actions shipped — see syncAuthToNative's own note.
			// No-op on iOS/Electron (mirrorAuthToNative is Android-only).
			syncAuthToNative();
			// Must run every launch (not just once) since iOS discards the action-type registration
			// between sessions — see registerNativeDeadlineActionTypes's own note.
			void registerNativeDeadlineActionTypes();
			notificationActionHandle = listenForNativeDeadlineActions(
				(listId, itemId) => {
					// A stale notification tapped after logout/session expiry would otherwise navigate
					// straight into the item editor, which redirects to /login without preserving the
					// destination — same reasoning as the appUrlOpen deep-link guard below.
					if (!loggedIn) return;
					gotoItemEditor(String(listId), String(itemId));
				},
				(listId, itemId) => {
					// iOS-only in practice (see registerNativeDeadlineActionTypes) — Android's
					// "Reschedule" action never reaches this JS listener at all.
					if (!loggedIn) return;
					gotoItemEditor(String(listId), String(itemId), '?reschedule=1');
				}
			);
			resumeHandle = App.addListener('resume', () => void refreshDeadlineNotifications());
			deepLinkHandle = App.addListener('appUrlOpen', ({ url }) => {
				if (!loggedIn) return;
				// `everylist://lists/<id>/items/<itemId>` — the Android widget's "open item" tap.
				let match = /^everylist:\/\/lists\/(\d+)\/items\/(\d+)$/.exec(url);
				if (match) {
					const [, listId, itemId] = match;
					gotoItemEditor(listId, itemId);
					return;
				}
				// `everylist://lists/<id>` — the Android widget's quick-add (+) tap, which lands on
				// the list page and its add field.
				match = /^everylist:\/\/lists\/(\d+)$/.exec(url);
				if (match) {
					const [, listId] = match;
					void goto(resolve('/lists/[id]', { id: listId }));
					return;
				}
				// `everylist://settings/widget` — the Android widget's "set up" button when no
				// credentials are provisioned yet.
				if (url === 'everylist://settings/widget') {
					void goto(resolve('/settings/widget'));
				}
			});
		}
		startAppLifecycle();
		startFlushLoop();
		startConnectivityMonitor();
		startBackgroundSync();
		// Keeps an actively-used session's token rotated ahead of the server's fixed 30-day expiry
		// — without this a daily user is logged out on schedule no matter how much they use the
		// app (see auth-rotation.ts). No-op when logged out; a no-op under SSR.
		startAuthRotation();
		// Installing a PWA / registering the Service Worker pointed at Home Assistant's Ingress URL
		// (a random, per-install token path Supervisor can rotate) isn't a coherent concept —
		// skipped entirely under ingress, same reasoning as the native/desktop skip below, rather
		// than trying to scope it. See PLAN_27_PHASE_HOME_ASSISTANT_ADDON.md.
		if (!isIngress()) {
			initInstallPrompt();
		}
		// The Workbox service worker is meaningful for the browser/PWA build (offline caching,
		// update prompts) but Capacitor's WebView already loads the bundle from local files —
		// there's no real network layer for it to usefully intercept there, and registering one
		// against a `capacitor://`/local `https://` origin is unsupported/unreliable in practice
		// (PLAN_13_PHASE_NATIVE_APP_SHELL.md §3). The Electron build is served from local disk too
		// (PLAN_22_PHASE_DESKTOP_APP_ELECTRON.md §2/§4) — a Workbox precache over that loopback origin adds
		// nothing and reintroduces the same stale-asset bug class. Skip it entirely on either
		// rather than relying on it merely no-oping harmlessly.
		if (!isRemoteClient() && !isIngress()) {
			// Belt-and-suspenders for a device that logged in before the service worker's
			// "Complete"/"Snooze" notification actions shipped: setToken/clearToken keep the mirror
			// current from here on, but a token set before that point never went through them.
			syncTokenToServiceWorker();
			// vite-plugin-pwa's virtual module only exists in a built/dev-served app, never under
			// Vitest — dynamic-imported so test runs never need to resolve it.
			void import('virtual:pwa-register').then(({ registerSW }) =>
				registerSW({
					immediate: true,
					// Without this, autoUpdate's default reload fires the instant the new SW
					// activates — which can land mid-hydration on a cold PWA launch right after
					// a deploy (skipWaiting/clientsClaim let the new SW claim the page before its
					// first load finishes), interrupting that load and leaving the app stuck on
					// the OS splash screen. Deferring until the page's own load has settled keeps
					// the reload from racing the app's first paint.
					onNeedReload() {
						const reload = () => window.location.reload();
						if (document.readyState === 'complete') reload();
						else window.addEventListener('load', reload, { once: true });
					},
					// Hands the registration to $lib/pwa/update so Settings' "Check for update"
					// button can force a check on demand, without waiting on the browser's own
					// (on iOS, often very lazy) update heuristics.
					onRegisteredSW(_swScriptUrl, reg) {
						setUpdateRegistration(reg);
					}
				})
			);
		}
		const deadlineNotificationsInterval = setInterval(
			syncDeadlineNotifications,
			DEADLINE_NOTIFICATIONS_RESYNC_INTERVAL_MS
		);

		// Remove the native deep-link/resume listeners and the resync interval on unmount — the
		// layout singleton only mounts once for the app's lifetime, but clean handles avoid
		// leaks if it ever remounts (e.g. in tests).
		return () => {
			void deepLinkHandle?.then((handle) => handle.remove());
			void resumeHandle?.then((handle) => handle.remove());
			void notificationActionHandle?.then((handle) => handle.remove());
			clearInterval(deadlineNotificationsInterval);
			stopShakeListening();
		};
	});
	afterNavigate(() => {
		const wasLoggedIn = loggedIn;
		refreshAuth();
		syncBadge();
		// A login that completes after the launch pass already ran (which is a
		// no-op while logged out) still gets its catch-up pass here.
		if (shouldCatchUpAfterLogin(wasLoggedIn, loggedIn)) void refreshDeadlineNotifications();
	});

	// Native page-transition slide, gated on browser support (PLAN_09_PHASE_REFINEMENTS.md
	// #11) — a no-op on Safari/iOS, which never defines startViewTransition.
	// Direction comes from `navigation.delta`, only present on browser
	// back/forward (popstate) — everything else (link clicks, goto()) reads
	// as "forward".
	onNavigate((navigation) => {
		if (!document.startViewTransition) return;
		if (consumeSkipTransition()) return;
		const isPopstateBack = navigation.type === 'popstate' && (navigation.delta ?? 0) < 0;
		document.documentElement.dataset.navDirection = consumeNavDirection(isPopstateBack);

		return new Promise((resolve) => {
			document.startViewTransition(async () => {
				resolve();
				await navigation.complete;
			});
		});
	});

	const navSections = ['/lists', '/settings'];
	// page.url.pathname always includes the Ingress prefix (reroute() never changes what page.url
	// exposes - see $lib/api/ingress.ts's stripIngressPrefix) - comparing it directly against these
	// unprefixed sections meant the bottom nav never appeared on the very first load under Ingress,
	// only "recovering" once an in-app link click happened to drop the prefix from the address bar
	// as an unrelated side effect (a separate, still-open limitation - see DOCS.md).
	const showNav = $derived(
		loggedIn &&
			navSections.some((section) => stripIngressPrefix(page.url.pathname).startsWith(section))
	);
</script>

<svelte:head><link rel="icon" href={favicon} /></svelte:head>

<div class="min-h-screen bg-paper text-ink">
	<!-- Belt-and-suspenders opaque fill for the status-bar/notch strip itself (see
	     layout.css's overscroll-behavior-y comment for why that area can otherwise
	     show scrolled content through it on iOS) — sits above every other
	     fixed/sticky layer (BottomNav, SyncStatusIcon, list header, both z-20) so
	     it always wins regardless of what's scrolled underneath.

	     overscroll-behavior-y alone wasn't enough: WebKit paints `position: fixed`
	     elements on the main thread but scrolls content on the compositor thread,
	     so during an ordinary (non-bounce) momentum scroll/fling — not just at the
	     top edge — this strip can lag a frame or two behind the content racing
	     past underneath it, letting a list item flash through the notch exactly
	     like the sticky list header did before it stuck. `translateZ(0)` forces
	     both onto their own compositor layer up front instead of promoting (and
	     re-rastering) them reactively mid-scroll, which is what actually keeps
	     them visually pinned frame-to-frame. -->
	<div
		class="pointer-events-none fixed inset-x-0 top-0 z-50 bg-paper"
		style="padding-top: env(safe-area-inset-top); transform: translateZ(0); will-change: transform;"
		aria-hidden="true"
	></div>
	<div class={showNav ? 'pb-16' : ''}>
		{@render children()}
	</div>
	{#if showNav}
		<div class="print:hidden">
			<BottomNav />
		</div>
	{/if}
	{#if loggedIn}
		<div class="print:hidden">
			<SyncStatusIcon />
			<ImpersonationBanner />
		</div>
	{/if}
</div>
