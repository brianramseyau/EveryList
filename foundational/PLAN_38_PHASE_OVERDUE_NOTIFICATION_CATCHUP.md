# Phase 38 — Retrigger Pending (Overdue) Deadline Notifications

## Context

PLAN_26 delivers deadline notifications three ways: server Web Push for the
PWA, and on-device local scheduling for native (Capacitor) and Electron. All
of them only ever fire for a deadline that has _not yet passed_: the local
schedulers skip `at <= now` (`scheduled-deadlines.ts#computeScheduledDeadlines`)
and the Web Push scheduler only covers a narrow window (`isNotificationDue` —
15 minutes late for a timed deadline, the rest of the calendar day for a
date-only one).

That leaves a real gap. An item that is still unchecked but whose deadline
passed with no notification delivered is never surfaced again. The main ways
to get there:

- **Factory reset / reinstall.** Local OS alarms and the app's own storage are
  wiped. (A mere _reboot_ is already handled: the patched
  `@capacitor/local-notifications` `LocalNotificationRestoreReceiver` re-arms
  saved alarms and fires ones that would have fired while the device was off;
  iOS persists local notifications itself.)
- **An item created/edited elsewhere** whose deadline passed before this
  device ever synced it, so this device never scheduled it.
- **Server downtime** past the Web Push grace window.
- **A push subscription created/re-enabled after the deadline passed.**

This phase adds a "catch-up" pass that (re)notifies for still-pending,
already-due items — automatically when the app is opened, once when
notifications are first enabled, and on demand from Settings.

## Decisions

- **Trigger:** automatically on app launch and native resume, once after a
  successful enable, and a manual "Send overdue reminders" button in Settings.
- **Scope:** unchecked items on deadline-enabled lists whose trigger time has
  passed ("overdue pending").
- **Presentation:** one notification per item (no summary).
- **Dedupe:**
  - Native/Electron keep a per-device **handled ledger** (localStorage) of
    `itemId → deadline` entries the device has already scheduled or notified.
    Anything already in the ledger is not re-notified. A fresh/reset device
    has an empty ledger, so all its overdue items count as new — which is
    exactly the reset case.
  - PWA reuses the server's existing `deadline_notification_sends` dedupe log.
    The client cannot know whether a normal Web Push already reached it, so
    the server decides.
  - The explicit **Send overdue reminders** action bypasses both ledgers and
    re-sends every currently-overdue item; dedupe applies to automatic runs.
- **Burst safeguard:** automatic and enable-time catch-up only cover items
  **at most 7 days overdue** (`DEADLINE_CATCH_UP_MAX_AGE_DAYS`, shared). The
  manual button is an explicit action and sends **all** overdue items. This
  keeps a long-forgotten backlog from producing a storm while still surfacing
  recent misses automatically.
- **User setting:** a persisted on/off sub-setting, nested under Deadline
  notifications (same "sub-item" shape as _Learn item categories_ under
  _Categories_). Default **on**; it gates both automatic catch-up and the
  manual button. Turning the parent notification setting off hides the
  sub-item but keeps its stored value.
- **Platforms:** native, PWA, desktop.

## Web (`apps/web`)

- `lib/notifications/handled.ts` (new) — localStorage ledger
  (`everylist:deadline-notification-handled`, with a session-only in-memory
  fallback if storage writes fail): `getHandledDeadlines`, `markHandled`/
  `markHandledMany`, `unmarkHandled`/`unmarkHandledMany`, `serverIdentity`,
  `resetHandledForTesting`.
- `lib/notifications/scheduled-deadlines.ts` —
  `computeOverduePendingDeadlines(lists, itemsByListId, handled, now, { force, maxAgeDays })`:
  overdue (`triggerDate <= now`), unchecked, `useDeadline`, not already
  handled, and — unless forced — no older than `maxAgeDays`.
- `lib/notifications/native.ts` — `notifyOverdueNativeDeadlineNotifications`:
  schedules each at ~now+1s through `LocalNotifications` (same `source:
'deadline'` tag/action types, id = item id) and marks it handled.
  `syncNativeDeadlineNotifications` also marks future items handled. Entries are
  retained rather than pruned (see the post-review note below).
- `lib/notifications/electron.ts` — equivalent
  `notifyOverdueElectronDeadlineNotifications` via `new Notification`, same
  ledger bookkeeping.
- `lib/notifications/sync.ts` — `loadDeadlineItems()` shared fetch;
  `catchUpDeadlineNotifications({ manual, now })`; the new
  `getOverdueCatchUpPreference`/`setOverdueCatchUpPreference`
  (`everylist:deadline-overdue-catchup`, default on) and
  `shouldAutoCatchUpDeadlineNotifications(loggedIn)`; a successful
  `enableDeadlineNotifications` runs one catch-up when the sub-setting is on.
- `lib/pwa/push.ts` — export `getSubscriptionId()`.
- `routes/+layout.svelte` — auto catch-up on mount and native resume (gated by
  the helper), but not on the existing 5-minute resync interval.
- `routes/settings/+page.svelte` — indented On/Off sub-row "Remind me of
  overdue items when I open the app" + "Send overdue reminders" button.

## API (`apps/api`)

- `app/services/deadline_notification_service.ts` — add
  `isOverdueDeadline`, `isWithinCatchUpWindow`, and
  `sendOverdueNotificationsForUser(userId, now, { subscriptionId?, force? })`:
  accepted-member lists with `useDeadline`, candidate items due now or overdue,
  the 7-day window unless forced, sends to the caller's subscriptions
  (optionally just one), skips existing sends unless forced (then upserts the
  send row so the normal scheduler still won't double-send). Per-push failures
  are logged, not fatal — same policy as the scheduler.
- `app/controllers/push_subscriptions_controller.ts#catchUp` +
  `POST /api/v1/push/catch-up` (authenticated) + a small validator
  (`{ subscriptionId?, force? }`). A supplied `subscriptionId` must belong to
  the caller (404 otherwise). Additive route — no contract version bump, no
  migration.
- Regenerate `apps/api/.adonisjs/` via `pnpm dev`.

## Tests

- Web: `computeOverduePendingDeadlines` (overdue, 7-day boundary, handled
  skip, force bypass), ledger, native/electron notify, `catchUpDeadlineNotifications`
  per platform, the preference + gating helper (including the no-`window`
  SSR guard), and Settings sub-row visibility/toggle/button/feedback.
- API: unit coverage for the overdue/window helpers; functional coverage for
  the endpoint (sends, future/checked/`useDeadline`-off/soft-deleted-list
  skips, 7-day window, sends-log dedupe, force re-send with one row,
  subscription scoping and ownership/404).
- `pnpm check` before opening a PR.

## Post-review refinements

- **Soft-deleted lists:** the catch-up query filters `.whereNull('deletedAt')`
  on lists — a deleted list retains its memberships/items, but must not notify.
- **Shared send serialisation:** the scheduler and the catch-up endpoint both
  read the send log, push, then record. A module-level queue serialises the two
  paths in-process, so two overlapping runs can't push the same item to the
  same subscription before either records it. The queue releases on failure.
- **Ledger is server-scoped:** entries are namespaced by server identity
  (configured server URL on native/Electron, the origin on the PWA), so
  switching servers can't make server A's ledger skip server B's unrelated
  items with the same id.
- **Electron marks handled on delivery, not on arm:** an armed timer isn't a
  delivered reminder. Explicitly quitting the app drops the timer, so the item
  stays unhandled and the next launch's catch-up can surface it.
- **Native catch-up reminders are tagged `catchUp: true`** and excluded from the
  resync cancel pass. A launch/resume refresh now also awaits the resync before
  catching up, but the tag closes the residual one-second window where a second
  refresh could cancel a just-scheduled reminder. The tag only protects a
  reminder whose item is still unchecked, present, and has the same deadline;
  anything stale is cancelled like any other pending reminder.
- **Cancelled means undelivered:** every native cancel path (`cancelAll`,
  the resync's stale-cancel pass, and `cancelDeadlineNotification` on
  check-off) unsets the matching handled-ledger entry, so an alarm that never
  fired can still be caught up. Delivered reminders keep their entry.
- **Deadline edits during a push:** after a successful send, the recorder
  re-checks that the item still has the deadline actually sent and deletes the
  just-written send row if not. Otherwise an edit and
  clear that lands while the push is in flight could be followed by a stale
  insert that suppresses the new deadline's reminder.
- **Disabling during a catch-up fetch:** native/Electron re-check the
  notifications preference at the delivery boundary (after loading lists/items,
  and before the web POST), so toggling notifications off mid-flight cannot
  still schedule or send.
- **Manual feedback wording** is neutral ("No reminders were sent.") because a
  zero count can also mean every push failed, not only that nothing was overdue.

- **Bounded push time:** `sendPush` now passes `web-push` a socket timeout
  (10s), so one stalled push endpoint cannot hold the shared send queue —
  and therefore every other deadline reminder — forever.
- **Native cancel scans use `getAll({ state: 'SCHEDULED' })`,** not
  `getPending()` (which returns ALL saved records, including delivered
  one-shots). That keeps unmarking limited to undelivered alarms.
- **Batched ledger writes:** `markHandledMany` reads/writes once per scheduling
  pass instead of once per item (the 5-minute resync over a large list was
  quadratic in storage work).
- **No pruning:** entries for a list whose `useDeadline` is turned off are
  retained, because "not fetched" doesn't mean "deleted", and pruning them
  would re-notify on re-enable within the catch-up window. The ledger grows one
  entry per deadline-list item ever seen, which is acceptable per device.
- **Electron timers capture their server identity** when armed and drop
  themselves if the user switched servers before firing, so a reminder is never
  delivered (or recorded) under the wrong server.
- **The automatic catch-up sub-setting is re-checked after loading**, and the
  native path re-checks the parent notifications preference after scheduling,
  cancelling the just-added batch if it was turned off mid-flight.
- **Deferred (Android background reschedule):** `RescheduleActivity` schedules a
  new alarm natively without updating the JS ledger. If that reminder fires
  before the app next opens, the ledger still holds the prior deadline, so a
  launch could catch-up once more. The manual button and normal delivery still
  work; fixing it needs a native-to-JS bookkeeping bridge and is tracked as a
  follow-up rather than expanding this PR further.

- **Per-send eligibility re-check:** inside the per-pair lock the server reloads
  the item and its list (deadline, checked, deleted, `useDeadline`) immediately
  before pushing, so a check-off/delete/edit that happens while an earlier push
  is in flight can't send a stale reminder. The post-send record re-check still
  keeps delivery evidence when the check-off happens after the push began.
- **Ledger decoding rejects arrays** as well as non-objects, so a corrupt `[]`
  value can't silently swallow namespaced writes.
- **Native cancellation versioning:** check-off records a per-item cancellation
  marker; a catch-up pass that was waiting to schedule that item compares the
  marker after scheduling and cancels just that fresh reminder.
- **`cancelDeadlineNotification` only unmarks a still-scheduled alarm** (checked
  via `getAll({ state: 'SCHEDULED' })`); an already-delivered reminder keeps its
  ledger entry so Undo doesn't re-send it.
- **Batch cancellations** (`unmarkHandledMany`) read/write the ledger once per
  cancel pass.
- **Resync is server-bound too:** it captures `serverIdentity()` before fetching
  and aborts if the server changed during the fetch, so handled writes can't
  land under the wrong namespace.

## Out of scope

- A configurable catch-up window (fixed at 7 days for now).
- Summary/digest notifications; per-item only.
- True native push (APNs/FCM).
