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
  deterministic without coupling the page to realtime internals. The complete socket rebuild
  (remove old, look up replacement, connect) is bounded at 2s, and every awaited resume listener
  has a 10s backstop deadline so one stuck request cannot block later resume signals.
- **Reconciliation requires a real server response.** A shared fresh-read option bypasses the
  Workbox runtime cache (via a header the cache plugin refuses to satisfy from cache, while still
  updating the cache on success) and the Dexie `withCacheFallback` fallback. Optional cache-write
  failures after a successful server read never discard that live data. Initial paint may still
  use cached data; a non-fresh initial success arms a retry and only a successful fresh read
  clears the “needs reconciliation” state.
- **A failed fresh read is silent and retried.** Keep the current screen, show no error banner,
  and retry when the connectivity monitor next reports the server reachable (its existing 30s
  ping, the browser `online` event and resume-triggered ping are the triggers). The shared load
  path records both failure and success, so a superseded success cannot clear a newer failure's
  retry.
- **Latest-trigger-wins refresh with cancellation.** The list page does not queue behind a stuck
  `loadAll`: each trigger aborts the previous request and starts a new generation. Each load has
  an 8s deadline, stale generations never apply state or touch the retry flag, and leaving the
  page aborts the active request so the awaited resume work settles immediately.
- **The same resume signal drives the other offline machinery**: the flush loop attempts a drain
  and the background cache warmer runs on PWA and native alike. Connectivity also pings on resume
  and exposes a server-reachable listener.
- **Passcode locking consumes the shared background signal**, removing the list page's direct
  DOM listener. This also closes the native gap where backgrounding did not re-lock the list. An
  unlock grant is bound to the list, current `passcodeHash` and a foreground session epoch:
  backgrounding bumps the epoch (remounting/cancelling the gate and its in-flight verification)
  and a refreshed policy change invalidates the grant. List cache writes ignore responses older
  than the cached row's version so a background warmer cannot replace a newer passcode policy;
  fetchLists keeps a newer row's contents while still adopting the response's order, and prunes
  only rows that existed at the same version before that request started so a newly cached or
  concurrently refreshed list isn't deleted by an older in-flight list response; a failed cache
  snapshot skips pruning for that request instead of blocking the server fetch. fetchList returns
  the newer cached row when an older server response is skipped, so the page never shows a stale
  passcode policy that Dexie already superseded.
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
  is serialised and awaits each listener with a 10s deadline; failures are swallowed so one
  broken or stuck consumer cannot block the rest.
- `onAppBackground(listener: () => void)` — synchronous; used for passcode re-lock.
- Web adapter: hidden/pagehide sets inactive and emits background; visible/pageshow/focus emits
  resume only after the app was inactive. Initial load does not emit resume. `pageshow` handles
  bfcache restores; focus handles the iOS case where visibility events are missed.
- Native adapter: `appStateChange` (`isActive`) and Capacitor `resume`, coalesced by the same
  active-state gate.
- Test helpers: `resetAppLifecycleForTesting()` and `flushAppLifecycleForTesting()`.

### Fresh reads

- `api/client.ts`: `apiGet(path, { fresh?: boolean, signal?: AbortSignal })` adds
  `X-Everylist-Fresh: 1` when fresh and forwards cancellation signals.
- `pwa.config.mjs`: the `/api/v1/` GET runtime-cache route's `cachedResponseWillBeUsed` plugin
  refuses cached responses for requests carrying that header, so a fresh read must reach the
  server. It still flows through NetworkFirst's cache put on success, keeping `api-get-cache` in
  step with the newer snapshot the fresh read wrote to Dexie (otherwise a later offline revisit
  could let an older SW-cached response overwrite the fresh Dexie rows).
- `api/cache-fallback.ts`: `ReadOptions { fresh?: boolean; signal?: AbortSignal }`;
  `withCacheFallback` rethrows on a network failure when `fresh` is true instead of falling back
  to Dexie; `persistCache` swallows optional Dexie write failures so live server rows still return.
- List-detail fetchers accept `ReadOptions` and forward `fresh`/`signal`:
  `fetchList`, `fetchCategories`, `fetchItems`, `fetchStores`, `fetchStoreCategoryOrder`.
  Other fetchers can adopt the same option as their screens move to resume refresh.

### Lifecycle consumers

- **`realtime.ts`** — removes the Capacitor-specific listener. Every platform resubscribes on
  `onAppResume`. Pending removals are tracked per channel across reconnects, disposal and remount:
  only one delete runs per channel, a remount waits for a pending removal before creating its
  subscription, and each resume still waits at most 2s. Channel ownership is claimed per mount
  only when it actually attaches a subscription (a remount still waiting behind an old removal
  keeps no ownership), so a disposed mount's late cleanup cannot delete a subscription a live
  successor now owns, whether it adopted Transmit's cached object or received a fresh one after a
  slow create re-created the old object. Disposal releases the disposed mount's own ownership entry
  so its late cleanup still runs when only a waiting remount or a disposed successor was involved. Replacement opens only after removal settles; if delete
  resolved without removing the cached subscription (lost response / non-OK), the cached object is
  re-subscribed with `forceCreate()`. Success is confirmed only by a fresh Transmit
  `onSubscription` acknowledgement for that channel — a reused subscription's old `isCreated` flag
  is not proof — and failed attempts retry in the background until acknowledged, disposed, or
  superseded. The page receives one follow-up refresh only after a late reconnect (or a remount
  delayed behind an old removal) is acknowledged, coalesced with any resume already waiting on
  the same open and never on a fast mount. Failures are swallowed, and unsubscribing removes the
  lifecycle listener and cleans up a late socket.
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
- Page resume listener runs `refreshFromServer({ silent: true })` after the realtime resubscribe
  listener; executeLoad itself records success (fresh clears the retry, non-fresh arms it) and
  failure (arms the retry).
- Subscribe to `onServerReachable` while mounted: if `needsFreshRefresh`, retry the silent fresh
  refresh; unsubscribe on destroy.
- `loadAll` is latest-trigger-wins with an AbortController and 8s deadline. A new load aborts the
  previous one and bumps the generation; stale responses/rejections are discarded before applying
  state or touching the retry flag. Leaving the page aborts the active load, and a queued resume
  callback copied by the lifecycle dispatcher before teardown is refused at the `loadAll` entry. Initial mount may use
  cache fallback (`fresh: false`); all post-mount refreshes use fresh reads. A rejected first-paint
  cache read is treated as a cache miss and still continues to the network.
- Refreshed list/category/item/store data is committed as soon as it arrives; store settings and
  aisle order are applied separately under a selection revision so a shopper's newer store choice
  cannot be overwritten. A separate local-item revision detects any optimistic item edit that
  overlapped the fetch (even while `fetchStores` or `fetchItems` was still pending), keeps the
  newer row, and triggers one follow-up fresh read. Cache hydration checks each row's `_dirty`
  flag and writes clean rows inside the same Dexie read-write transaction (for both items and
  sub-items) so a foreground refresh cannot overwrite a newer optimistic edit. A remembered store
  no longer attached to the list behaves as no store selected and skips its aisle-order request;
  a saved `filter` is kept even while no store is selected. Silent refresh failures still show the
  error when no list is visible. Scroll restoration stays pending until the rendered content can
  reach the saved position, retries when a later snapshot paints, and is discarded on teardown.
  The lighter sub-task refresh also checks the load generation, local-item revision and mount
  lifecycle before applying its result; a stale result is discarded and a fresh read reconciles
  server-side parent auto-completion.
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
  failures swallowed and retried in the background; reconnect/remount notifications fire only
  after a fresh acknowledgement, coalescing delayed remount with a waiting resume and never for
  fast mounts; disposed mounts cannot delete an adopted subscription; unsubscribe removes the
  listener and cleans up an in-flight reconnect. Native-only `appStateChange` tests are replaced
  by lifecycle-driven ones.
- `connectivity.svelte.spec.ts`: resume triggers a ping; successful ping fires reachable listeners
  even when pending mutations keep the banner unavailable.
- `background-sync.spec.ts`: web and native both sync on resume through the shared lifecycle.
- Flush loop: resume resets backoff and attempts a flush.
- List page spec: visible resume triggers a silent fresh refresh and shows the newly added item;
  hidden does not refresh; failed fresh read keeps the screen and shows no error, then retries
  when the server-reachable listener fires; a successful refresh does not retry; superseded
  loads are aborted, their stale success/rejection ignored, and an 8s deadline aborts a stuck
  refresh; unmount aborts in-flight work; cache-first initial loads reconcile on the next ping;
  passcode re-lock still works through the shared background signal.

## Manual verification

- iOS home-screen PWA: open a list, background the app for several minutes while another client
  adds an item, reopen the list directly on the same screen → item is present without a manual
  refresh, and subsequent edits arrive live.
- Cold-launch with no network, then restore network → cached list remains visible, then reconciles
  when the server becomes reachable.
- Native iOS/Android: same background/add/reopen sequence behaves identically.

## Addendum — Back navigation after saving an item

Reported on Android/PWA: edit an item, Save, then swipe back — the app returned to the item edit
screen instead of the list's parent screen. `save()` called `returnToList()`, which always did a
forward `goto('/lists/[id]')`, leaving the saved edit screen in browser history:
`[…, list, edit, list]`. Swipe-back (a plain `popstate`) landed on the stale `edit` entry. The
same shape applied to the Back header arrow and Move-to-list, and to the other screens that return
to the list the same way (left as a follow-up).

### Decisions

- **Pop the edit entry when it was opened from its parent list.** The origin is stored on the
  history entry itself (`page.state.fromListId`), written once when the edit entry is created from
  the list detail page. The entry behind a history entry never changes after creation, so this
  stays correct across back/forward traversals and reloads — unlike comparing the screen just
  left, which describes the wrong neighbour on a backward traversal. If the entry is tagged with
  this list, returning uses `history.back()` — the stack becomes `[…, list]`, so the next
  swipe-back leaves the list for wherever the list came from.
- **Never push a duplicate edit entry.** Notification and widget deep links that target the item
  editor already on screen (e.g. the Reschedule action's `?reschedule=1`) replace the current
  history entry while keeping `page.state`, so two edit entries never sit back-to-back. A
  same-route navigation reads the entry's existing state; a pushed duplicate would start with
  fresh state and is not treated as from the list.
- **Never push a second list entry.** Where the entry is not tagged with this list (notification
  deep link, recently-deleted, cold reload), returning still lands on the structural parent but
  uses `goto(listUrl, { replaceState: true })` so the edit entry is replaced rather than left
  behind.
- **Move-to-list** replaces the edit entry with the destination list (`replaceState: true`) — its
  destination is never the previous entry.
- **Dirty guard preserves the replace option.** On the Back arrow with unsaved edits, a tagged
  entry calls `history.back()`, which fires `beforeNavigate` with a `popstate` target; cancelling
  keeps the page, confirming re-issues the popstate via `history.go(delta)`. For the
  replace-state branch, `dirtyGuard.replaceNextNavigation()` records that intent so a confirmed
  Discard resumes with `goto(url, { replaceState: true })` instead of a pushing `goto(url)`. Save
  clears `isDirty` before returning so it never prompts.

### Tests

- Item edit page spec: Save/Back from the list records the origin and uses `history.back()`;
  Save/Back after a deep link, reload, or another screen uses
  `goto('/lists/1', { replaceState: true })`; a popstate traversal reads the recorded origin
  rather than the screen just left; a
  same-route param replacement preserves the origin while a pushed duplicate doesn't; Move uses
  `replaceState: true`; save still does not prompt, and cancelling the dirty prompt keeps the
  draft.
- Dirty guard spec: a replace-state navigation intercepted by the prompt resumes with
  `replaceState: true` on confirm.
- Manual (Android PWA): list → item edit → Save → swipe back leaves the list (does not show the
  edit screen); repeat with the Back header arrow and the desktop edit link; notification deep
  link → edit → Save → swipe back lands on the list, which replaces the edit entry.
