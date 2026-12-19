# Phase 40 — Foreground Sync Reconciliation (PWA + Native)

## Context

A user on the iOS home-screen PWA reported that items added to a shared list while the app was
closed, or while it sat open in the background, were missing when they reopened it.

The native apps and the PWA had grown two different lifecycle paths:

- `realtime.ts` rebuilt its SSE subscription on resume only when
  `Capacitor.isNativePlatform()` was true.
- `background-sync.ts` reacted to native `appStateChange` only, and only wrote Dexie caches — it
  never updated the mounted list page's in-memory state.
- The list page listened to `visibilitychange` only to re-lock a passcode-protected list. It did
  not refetch on resume.
- Broadcasts are ephemeral: Transmit has no replay buffer. If a socket was suspended while an
  item was broadcast, reconnecting later does not recover that event, and nothing triggered an
  authoritative fetch.

On iOS, returning to a home-screen PWA normally resumes the suspended page rather than cold
starting it. The page stayed mounted with stale `items`, so missed broadcasts stayed missing.
A genuine cold start also had a gap: `NetworkFirst` (PWA) and Dexie fallbacks (native) can paint
old data when the network is not ready at launch, and nothing retried once it was reachable.

This phase makes lifecycle behaviour a shared contract. Platform differences live only in one
small adapter; the response to resume is identical on PWA and native.

## Decisions

- **One lifecycle module** (`apps/web/src/lib/app-lifecycle.ts`) owns foreground/background
  transitions and listener dispatch. It is platform-neutral above the adapter:
  - web/PWA listens to `visibilitychange`, `pagehide`/`pageshow`, and window `focus`/`blur`;
  - native uses Capacitor `appStateChange` and `resume`;
  - only a genuine inactive → active transition emits a resume, so a burst of visibility/show/
    focus events produces one resume.
- **Resume listeners run in registration order and are awaited sequentially.** Realtime registers
  its resubscribe listener when the page subscribes; the page registers its refresh listener
  immediately afterwards. That makes “rebuild the SSE subscription, then fetch the snapshot”
  deterministic without coupling the page to realtime internals. The socket wait is bounded (2s):
  a subscription that is slow to connect must not block the fresh fetch or later resume signals.
- **Reconciliation requires a real server response.** A shared fresh-read option bypasses both
  the Workbox runtime cache (via a request header the service worker route excludes) and the
  Dexie `withCacheFallback` fallback. Initial paint may still use cached data; only a successful
  fresh read clears the “needs reconciliation” state.
- **A failed fresh read is silent and retried.** Keep the current screen, show no error banner,
  and retry when the connectivity monitor next reports the server reachable (its existing 30s
  ping, the browser `online` event and resume-triggered ping are the triggers).
- **One in-flight refresh at a time.** The list page serialises `loadAll` calls, coalescing
  requests that arrive while one is running into one follow-up pass. An older response can never
  overwrite a newer one.
- **The same resume signal drives the other offline machinery**: the flush loop attempts a drain
  and the background cache warmer runs on PWA and native alike. Connectivity also pings on resume
  and exposes a server-reachable listener.
- **Passcode locking consumes the shared background signal**, removing the list page's direct
  DOM listener. This also closes the native gap where backgrounding did not re-lock the list.
- **Scope of this pass:** the shared lifecycle, fresh-read contract, realtime/flush/connectivity/
  background-sync consumers and the list-detail page (the reported screen). Other server-backed
  screens adopt the same `onAppResume` + fresh-read pattern in follow-ups without adding any
  platform-specific logic.

## Shared modules (`apps/web/src/lib`)

### `app-lifecycle.ts` (new)

- `startAppLifecycle()` — idempotent; safe during SSR (no window). Chooses the web or Capacitor
  adapter based on `Capacitor.isNativePlatform()`. `onAppResume` / `onAppBackground` auto-start it
  so unit tests and any page work with or without the root layout.
- `onAppResume(listener: () => void | Promise<void>)` — returns an unsubscribe function. Dispatch
  is serialised and awaits each listener; listener failures are swallowed so one broken consumer
  cannot block the rest.
- `onAppBackground(listener: () => void)` — synchronous; used for passcode re-lock.
- Web adapter: hidden/pagehide sets inactive and emits background; visible/pageshow/focus emits
  resume only after the app was inactive. Initial load does not emit resume. `pageshow` handles
  bfcache restores; focus handles the iOS case where visibility events are missed.
- Native adapter: `appStateChange` (`isActive`) and Capacitor `resume`, coalesced by the same
  active-state gate.
- Test helpers: `resetAppLifecycleForTesting()` and `flushAppLifecycleForTesting()`.

### Fresh reads

- `api/client.ts`: `apiGet(path, { fresh?: boolean })` adds `X-Everylist-Fresh: 1` when fresh.
- `pwa.config.mjs`: the `/api/v1/` GET runtime-cache route's `cachedResponseWillBeUsed` plugin
  refuses cached responses for requests carrying that header, so a fresh read must reach the
  server. It still flows through NetworkFirst's cache put on success, keeping `api-get-cache` in
  step with the newer snapshot the fresh read wrote to Dexie (otherwise a later offline revisit
  could let an older SW-cached response overwrite the fresh Dexie rows).
- `api/cache-fallback.ts`: `ReadOptions { fresh?: boolean }`; `withCacheFallback` rethrows on a
  network failure when `fresh` is true instead of falling back to Dexie.
- List-detail fetchers accept `ReadOptions` and forward `fresh`:
  `fetchList`, `fetchCategories`, `fetchItems`, `fetchStores`, `fetchStoreCategoryOrder`.
  Other fetchers can adopt the same option as their screens move to resume refresh.

### Lifecycle consumers

- **`realtime.ts`** — removes the Capacitor-specific listener. Every platform resubscribes on
  `onAppResume`; lifecycle dispatch is sequential, so reconnects never overlap. Failures are
  swallowed, and unsubscribing removes the lifecycle listener and cleans up a socket whose create
  request was still in flight.
- **`offline/flush.ts`** — `startFlushLoop` registers an `onAppResume` listener that resets backoff
  and attempts a drain; `resetFlushLoopForTesting` removes it.
- **`offline/connectivity.svelte.ts`** — pings on resume; adds `onServerReachable(listener)` fired
  after any successful ping (even while a queued mutation is still draining). Resets listeners in
  the test helper.
- **`offline/background-sync.ts`** — removes the Capacitor-specific listener and syncs all lists
  on the shared resume signal on both platforms.
- **`routes/+layout.svelte`** — calls `startAppLifecycle()` alongside the other startup calls.

## List detail (`routes/lists/[id]/+page.svelte`)

- Replace the direct `visibilitychange` passcode listener with `onAppBackground`.
- Keep the realtime subscription handle; `subscribeToList`'s lifecycle listener (registered first)
  rebuilds the socket before the page's resume listener runs.
- Page resume listener:
  1. run `loadAll({ fresh: true, silent: true })` (which is awaited inside the lifecycle
     dispatch, after the realtime resubscribe listener);
  2. on failure, set `needsFreshRefresh`; clear it on any successful fresh refresh.
- Subscribe to `onServerReachable` while mounted: if `needsFreshRefresh`, retry the silent fresh
  refresh; unsubscribe on destroy.
- `loadAll` becomes single-flight/coalesced and returns whether the server refresh succeeded.
  Initial mount may use cache fallback (`fresh: false`); all post-mount refreshes use fresh reads.
- On initial launch while offline, the page still paints from cache and marks itself as needing a
  fresh refresh; the first successful ping or next resume reconciles it.

## Tests

- `app-lifecycle.spec.ts`: web hidden→visible emits once across a visibility+focus burst; hidden
  emits background; native adapter emits the same resume sequence; bfcache `pageshow`; listeners
  run in order, async listeners are awaited, a throwing listener does not block the next;
  unsubscribe/reset.
- Fresh reads: fresh bypasses Dexie fallback on both PWA and native, non-fresh still falls back;
  fresh GET carries the header; service-worker config excludes it.
- `realtime.svelte.spec.ts`: PWA and native both resubscribe on resume via the shared lifecycle;
  failures swallowed; unsubscribe removes the listener and cleans up an in-flight reconnect.
  Native-only `appStateChange` tests are replaced by lifecycle-driven ones.
- `connectivity.svelte.spec.ts`: resume triggers a ping; successful ping fires reachable listeners
  even when pending mutations keep the banner unavailable.
- `background-sync.spec.ts`: web and native both sync on resume through the shared lifecycle.
- Flush loop: resume resets backoff and attempts a flush.
- List page spec: visible resume triggers a silent fresh refresh and shows the newly added item;
  hidden does not refresh; failed fresh read keeps the screen and shows no error, then retries
  when the server-reachable listener fires; a successful refresh does not retry; passcode
  re-lock still works through the shared background signal; initial mount remains cache-first.

## Manual verification

- iOS home-screen PWA: open a list, background the app for several minutes while another client
  adds an item, reopen the list directly on the same screen → item is present without a manual
  refresh, and subsequent edits arrive live.
- Cold-launch with no network, then restore network → cached list remains visible, then reconciles
  when the server becomes reachable.
- Native iOS/Android: same background/add/reopen sequence behaves identically.
