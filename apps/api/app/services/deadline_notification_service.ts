import { DateTime } from 'luxon'
import logger from '@adonisjs/core/services/logger'
import { DEADLINE_CATCH_UP_MAX_AGE_DAYS, notificationBody } from '@everylist/shared'
import Item from '#models/item'
import List from '#models/list'
import ListMember from '#models/list_member'
import PushSubscription from '#models/push_subscription'
import DeadlineNotificationSend from '#models/deadline_notification_send'
import { sendPush } from '#services/push_service'

export { notificationBody }

/** How late a check is still allowed to fire a datetime deadline's
 * notification — absorbs a scheduler restart/downtime blip (matches
 * `backup_service`'s tolerance philosophy) without retroactively notifying
 * for deadlines that were missed long ago. */
const GRACE_MINUTES = 15

function pad(value: number): string {
  return value < 10 ? `0${value}` : String(value)
}

/** 'YYYY-MM-DD' for `now`'s local calendar day — mirrors apps/web's
 * `todayLocalIso`, using the server's own local clock (PLAN_26's chosen
 * timing reference). */
export function todayLocalIso(now: DateTime): string {
  return `${now.year}-${pad(now.month)}-${pad(now.day)}`
}

/** 'YYYY-MM-DDTHH:mm' for `now`'s local clock, minute precision. */
export function nowLocalMinuteIso(now: DateTime): string {
  return `${todayLocalIso(now)}T${pad(now.hour)}:${pad(now.minute)}`
}

function hasTime(deadline: string): boolean {
  return deadline.length > 10
}

/** A date-only deadline's default notification time — 9am, matching Google
 * Tasks' baseline behavior and `scheduled-deadlines.ts#triggerDate`'s
 * native/Electron local-notification trigger for the same case. */
const DEFAULT_NOTIFICATION_HOUR = 9

/**
 * True exactly for the window a deadline's notification should fire in.
 *
 * A datetime deadline is due from the minute it passes through
 * `GRACE_MINUTES` later — a narrow window is correct there since the exact
 * time is the point.
 *
 * A date-only deadline has no time of its own, so it defaults to
 * `DEFAULT_NOTIFICATION_HOUR` that day, but — unlike the datetime case —
 * stays due for the *rest* of its calendar day rather than a narrow grace
 * window: a self-hosted single-process instance can be down or restarting
 * right at 9am (deploy, host reboot, power blip), and a "date-only deadline"
 * user only cares about "today", not the exact minute, so the wider window
 * preserves the resilience the original all-day behavior had while still
 * not firing before 9am. See Kilo Code review on PR #210.
 */
export function isNotificationDue(deadline: string, now: DateTime): boolean {
  if (hasTime(deadline)) {
    const nowIso = nowLocalMinuteIso(now)
    const windowStartIso = nowLocalMinuteIso(now.minus({ minutes: GRACE_MINUTES }))
    return deadline > windowStartIso && deadline <= nowIso
  }
  if (deadline !== todayLocalIso(now)) return false
  const triggerIso = `${deadline}T${pad(DEFAULT_NOTIFICATION_HOUR)}:00`
  return nowLocalMinuteIso(now) >= triggerIso
}

/**
 * Serialises each item+subscription send across the two paths (the periodic
 * scheduler and the user-triggered catch-up). Both read the send log, push,
 * then record; without a lock they could both see no record and push the same
 * item to the same device before either recorded it. A per-key promise chain
 * keeps that check/send/record sequence atomic for the one pair that can
 * collide, without holding unrelated recipients behind a whole catch-up batch.
 * A failed task still releases its key, so a transient failure doesn't wedge
 * later sends.
 */
const sendLocks = new Map<string, Promise<void>>()

async function withSendLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = sendLocks.get(key)
  let release!: () => void
  const current = new Promise<void>((resolve) => {
    release = resolve
  })
  sendLocks.set(key, current)
  await previous
  try {
    return await task()
  } finally {
    release()
    if (sendLocks.get(key) === current) sendLocks.delete(key)
  }
}

/**
 * Records a successful push, then re-checks that the item still has the
 * deadline actually sent. The user can edit the deadline while the push is in
 * flight; that edit clears the send log, but this insert can land after the
 * clear and would then suppress the *new* deadline's reminder. A compensating
 * delete keeps the log honest. The unique index is per item+subscription, so a
 * forced re-send upserts rather than adding a second row.
 */
async function recordSend(
  itemId: number,
  sentDeadline: string,
  subscriptionId: number,
  now: DateTime,
  force: boolean
): Promise<void> {
  if (force) {
    await DeadlineNotificationSend.updateOrCreate(
      { itemId, pushSubscriptionId: subscriptionId },
      { sentAt: now }
    )
  } else {
    await DeadlineNotificationSend.create({
      itemId,
      pushSubscriptionId: subscriptionId,
      sentAt: now,
    })
  }

  // Only a deadline change invalidates the record; a check-off during the push
  // must not erase delivery evidence (unchecking later would re-notify).
  const stillMatches = await Item.query()
    .where('id', itemId)
    .where('deadline', sentDeadline)
    .first()
  if (!stillMatches) {
    await DeadlineNotificationSend.query()
      .where('itemId', itemId)
      .where('pushSubscriptionId', subscriptionId)
      .delete()
  }
}

/** Re-reads the item and its list immediately before a send, so a check-off,
 * delete, deadline edit or `useDeadline` toggle that happened while an earlier
 * push was in flight cannot send a stale reminder. */
async function itemStillPushable(itemId: number, sentDeadline: string): Promise<boolean> {
  const current = await Item.query()
    .where('id', itemId)
    .where('deadline', sentDeadline)
    .where('checked', false)
    .whereNull('deletedAt')
    .whereHas('list', (query) => query.where('useDeadline', true).whereNull('deletedAt'))
    .first()
  return current !== null
}

/** Catch-up sends additionally re-check that the subscription still belongs to
 * the caller and that they are still an accepted member of the item's list —
 * both can change while an earlier push in the same batch is in flight. */
async function catchUpStillAuthorised(
  itemId: number,
  subscriptionId: number,
  userId: number,
  sentDeadline: string
): Promise<Item | null> {
  const owned = await PushSubscription.query()
    .where('id', subscriptionId)
    .where('userId', userId)
    .first()
  if (!owned) return null

  const item = await Item.query()
    .where('id', itemId)
    .where('deadline', sentDeadline)
    .where('checked', false)
    .whereNull('deletedAt')
    .whereHas('list', (query) =>
      query
        .where('useDeadline', true)
        .whereNull('deletedAt')
        .whereHas('members', (members) =>
          members.where('userId', userId).whereNotNull('acceptedAt')
        )
    )
    .first()
  return item
}

/**
 * Checked periodically by `start/deadline_notification_scheduler.ts`. Finds
 * every unchecked item with a due deadline on a list with `useDeadline` on,
 * and sends a Web Push notification to every list member's subscribed
 * devices that hasn't already been notified for that item (see
 * `deadline_notification_sends`).
 */
export async function sendDueDeadlineNotifications(now: DateTime = DateTime.now()): Promise<void> {
  const nowIso = nowLocalMinuteIso(now)

  const candidates = await Item.query()
    .whereNull('deletedAt')
    .where('checked', false)
    .whereNotNull('deadline')
    .where('deadline', '<=', nowIso)
    .whereHas('list', (query) => query.where('useDeadline', true))
    .preload('list')

  for (const item of candidates) {
    if (!isNotificationDue(item.deadline!, now)) continue

    const members = await ListMember.query().where('listId', item.listId).whereNotNull('acceptedAt')
    const userIds = members.map((member) => member.userId)

    const subscriptions = await PushSubscription.query().whereIn('userId', userIds)
    if (subscriptions.length === 0) continue

    for (const subscription of subscriptions) {
      try {
        await withSendLock(`${item.id}:${subscription.id}`, async () => {
          const already = await DeadlineNotificationSend.query()
            .where('itemId', item.id)
            .where('pushSubscriptionId', subscription.id)
            .first()
          if (already) return
          const stillMember = await ListMember.query()
            .where('listId', item.listId)
            .where('userId', subscription.userId)
            .whereNotNull('acceptedAt')
            .first()
          if (!stillMember) return
          if (!(await itemStillPushable(item.id, item.deadline!))) return

          await sendPush(subscription, {
            title: item.name,
            body: notificationBody(item.notes),
            itemId: item.id,
            listId: item.listId,
            deadline: item.deadline!,
          })
          await recordSend(item.id, item.deadline!, subscription.id, now, false)
        })
      } catch (error) {
        logger.error(
          { err: error, itemId: item.id, subscriptionId: subscription.id },
          'failed to send deadline notification'
        )
      }
    }
  }
}

/**
 * True once a deadline has actually passed — broader than `isNotificationDue`
 * (which is only the narrow window during which the periodic scheduler sends).
 * A date-only deadline is overdue the day after its date, matching web's
 * `isOverdue`. Used by the catch-up path so items whose notification was never
 * delivered (reset/reinstall, server down, created elsewhere) can still surface.
 */
export function isOverdueDeadline(deadline: string, now: DateTime): boolean {
  if (hasTime(deadline)) return deadline <= nowLocalMinuteIso(now)
  return deadline < todayLocalIso(now)
}

/** Whether an overdue deadline is recent enough for an *automatic* catch-up —
 * `maxAgeDays` back from `now`, inclusive. See `DEADLINE_CATCH_UP_MAX_AGE_DAYS`. */
export function isWithinCatchUpWindow(
  deadline: string,
  now: DateTime,
  maxAgeDays: number
): boolean {
  const floor = now.minus({ hours: maxAgeDays * 24 })
  // Compare the real trigger instant (with seconds) against the full cutoff,
  // not a minute-truncated string.
  const trigger = hasTime(deadline)
    ? DateTime.fromISO(deadline, { zone: now.zone })
    : DateTime.fromISO(`${deadline}T${pad(DEFAULT_NOTIFICATION_HOUR)}:00`, { zone: now.zone })
  return trigger >= floor
}

export interface CatchUpOptions {
  /** Limit the send to one of the caller's own subscriptions (the device that
   * asked) instead of buzzing every device they own. */
  subscriptionId?: number
  /** The explicit "Send overdue reminders" action: ignore the send log and the
   * automatic age window, re-sending every overdue item. */
  force?: boolean
}

/**
 * User-triggered counterpart to `sendDueDeadlineNotifications` (PLAN_38):
 * notifies the given user's Web Push subscriptions for every unchecked item on
 * one of their deadline-enabled lists whose deadline is due now or already
 * past. Non-forced (automatic/enable-time) calls skip items already recorded in
 * `deadline_notification_sends` and anything older than the shared catch-up
 * window, so a long backlog can't storm. Forced calls re-send and update the
 * send row rather than adding a second one (the unique index is per
 * item+subscription). Returns how many pushes were sent.
 */
export async function sendOverdueNotificationsForUser(
  userId: number,
  now: DateTime = DateTime.now(),
  options: CatchUpOptions = {}
): Promise<number> {
  const { subscriptionId, force = false } = options

  const members = await ListMember.query().where('userId', userId).whereNotNull('acceptedAt')
  if (members.length === 0) return 0

  const lists = await List.query()
    .whereIn(
      'id',
      members.map((member) => member.listId)
    )
    .where('useDeadline', true)
    .whereNull('deletedAt')
  if (lists.length === 0) return 0

  const subscriptionQuery = PushSubscription.query().where('userId', userId)
  if (subscriptionId !== undefined) subscriptionQuery.where('id', subscriptionId)
  const subscriptions = await subscriptionQuery
  if (subscriptions.length === 0) return 0

  const candidates = await Item.query()
    .whereIn(
      'listId',
      lists.map((list) => list.id)
    )
    .whereNull('deletedAt')
    .where('checked', false)
    .whereNotNull('deadline')

  const items = candidates.filter((item) => {
    const deadline = item.deadline!
    if (!isNotificationDue(deadline, now) && !isOverdueDeadline(deadline, now)) return false
    if (!force && !isWithinCatchUpWindow(deadline, now, DEADLINE_CATCH_UP_MAX_AGE_DAYS))
      return false
    return true
  })

  let sent = 0
  for (const item of items) {
    for (const subscription of subscriptions) {
      try {
        const didSend = await withSendLock(`${item.id}:${subscription.id}`, async () => {
          if (!force) {
            const already = await DeadlineNotificationSend.query()
              .where('itemId', item.id)
              .where('pushSubscriptionId', subscription.id)
              .first()
            if (already) return false
          }
          const authorised = await catchUpStillAuthorised(
            item.id,
            subscription.id,
            userId,
            item.deadline!
          )
          if (!authorised) return false

          await sendPush(subscription, {
            title: authorised.name,
            body: notificationBody(authorised.notes),
            itemId: authorised.id,
            listId: authorised.listId,
            deadline: authorised.deadline!,
          })
          await recordSend(item.id, item.deadline!, subscription.id, now, force)
          return true
        })
        if (didSend) sent += 1
      } catch (error) {
        logger.error(
          { err: error, itemId: item.id, subscriptionId: subscription.id },
          'failed to send overdue deadline notification'
        )
      }
    }
  }

  return sent
}
