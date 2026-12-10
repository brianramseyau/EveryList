import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import {
  isNotificationDue,
  isOverdueDeadline,
  isWithinCatchUpWindow,
  notificationBody,
  nowLocalMinuteIso,
  todayLocalIso,
} from '#services/deadline_notification_service'

test.group('todayLocalIso / nowLocalMinuteIso', () => {
  test('formats the local calendar day and minute', ({ assert }) => {
    const now = DateTime.fromISO('2026-09-05T14:07:00')
    assert.equal(todayLocalIso(now), '2026-09-05')
    assert.equal(nowLocalMinuteIso(now), '2026-09-05T14:07')
  })

  test('pads single-digit month/day/hour/minute', ({ assert }) => {
    const now = DateTime.fromISO('2026-01-02T03:04:00')
    assert.equal(todayLocalIso(now), '2026-01-02')
    assert.equal(nowLocalMinuteIso(now), '2026-01-02T03:04')
  })
})

test.group('isNotificationDue', () => {
  test('datetime deadline: due the minute it passes', ({ assert }) => {
    const now = DateTime.fromISO('2026-09-05T14:30:00')
    assert.isTrue(isNotificationDue('2026-09-05T14:30', now))
  })

  test('datetime deadline: not yet due before its minute', ({ assert }) => {
    const now = DateTime.fromISO('2026-09-05T14:29:00')
    assert.isFalse(isNotificationDue('2026-09-05T14:30', now))
  })

  test('datetime deadline: still due within the grace window', ({ assert }) => {
    const now = DateTime.fromISO('2026-09-05T14:40:00')
    assert.isTrue(isNotificationDue('2026-09-05T14:30', now))
  })

  test('datetime deadline: no longer due once the grace window has passed', ({ assert }) => {
    const now = DateTime.fromISO('2026-09-05T14:46:00')
    assert.isFalse(isNotificationDue('2026-09-05T14:30', now))
  })

  test('datetime deadline: long overdue (feature just enabled) does not retroactively fire', ({
    assert,
  }) => {
    const now = DateTime.fromISO('2026-09-05T14:30:00')
    assert.isFalse(isNotificationDue('2026-08-01T09:00', now))
  })

  test('date-only deadline: due at 9am on its calendar day, matching the native/Electron default', ({
    assert,
  }) => {
    const now = DateTime.fromISO('2026-09-05T09:00:00')
    assert.isTrue(isNotificationDue('2026-09-05', now))
  })

  test('date-only deadline: not yet due before 9am', ({ assert }) => {
    const now = DateTime.fromISO('2026-09-05T08:59:00')
    assert.isFalse(isNotificationDue('2026-09-05', now))
  })

  test('date-only deadline: still due later the same day, not limited to a narrow grace window', ({
    assert,
  }) => {
    // Unlike a datetime deadline, a date-only deadline stays due for the
    // rest of its calendar day once past 9am — a self-hosted instance that
    // was down at 9am must still catch up later, same resilience as the
    // original all-day behavior (see Kilo Code review on PR #210).
    assert.isTrue(isNotificationDue('2026-09-05', DateTime.fromISO('2026-09-05T09:16:00')))
    assert.isTrue(isNotificationDue('2026-09-05', DateTime.fromISO('2026-09-05T23:59:00')))
  })

  test('date-only deadline: not due on a different day', ({ assert }) => {
    const now = DateTime.fromISO('2026-09-05T09:00:00')
    assert.isFalse(isNotificationDue('2026-09-06', now))
    assert.isFalse(isNotificationDue('2026-09-04', now))
  })
})

test.group('isOverdueDeadline', () => {
  test('datetime deadline: overdue at and after its minute, not before', ({ assert }) => {
    const now = DateTime.fromISO('2026-09-05T14:30:00')
    assert.isTrue(isOverdueDeadline('2026-09-05T14:30', now))
    assert.isTrue(isOverdueDeadline('2026-09-05T11:00', now))
    assert.isFalse(isOverdueDeadline('2026-09-05T14:31', now))
  })

  test('date-only deadline: overdue the next day, not on its own day', ({ assert }) => {
    const now = DateTime.fromISO('2026-09-05T23:00:00')
    assert.isFalse(isOverdueDeadline('2026-09-05', now))
    assert.isTrue(isOverdueDeadline('2026-09-04', now))
  })
})

test.group('isWithinCatchUpWindow', () => {
  test('datetime deadline: inclusive of the floor, excluded before it', ({ assert }) => {
    const now = DateTime.fromISO('2026-09-10T12:00:00', { zone: 'utc' })
    assert.isTrue(isWithinCatchUpWindow('2026-09-03T12:00', now, 7))
    assert.isTrue(isWithinCatchUpWindow('2026-09-09T12:00', now, 7))
    assert.isFalse(isWithinCatchUpWindow('2026-09-03T11:59', now, 7))
  })

  test('datetime deadline: compares seconds, not a minute-truncated cutoff', ({ assert }) => {
    const now = DateTime.fromISO('2026-09-10T09:00:30', { zone: 'utc' })
    assert.isFalse(isWithinCatchUpWindow('2026-09-03T09:00', now, 7))
  })

  test('date-only deadline: compares the 9am trigger against the cutoff', ({ assert }) => {
    const now = DateTime.fromISO('2026-09-10T12:00:00', { zone: 'utc' })
    // 3 Sep's 09:00 trigger is already older than the 3 Sep 12:00 cutoff.
    assert.isFalse(isWithinCatchUpWindow('2026-09-03', now, 7))
    assert.isTrue(isWithinCatchUpWindow('2026-09-04', now, 7))
    assert.isFalse(isWithinCatchUpWindow('2026-09-02', now, 7))
  })
})

test.group('notificationBody', () => {
  test('returns an empty string when there are no notes', ({ assert }) => {
    assert.equal(notificationBody(null), '')
  })

  test('returns notes unchanged when within the length limit', ({ assert }) => {
    assert.equal(notificationBody('Ask at the front desk'), 'Ask at the front desk')
  })

  test('truncates long notes with an ellipsis', ({ assert }) => {
    const notes = 'a'.repeat(200)
    const result = notificationBody(notes)

    assert.equal(result.length, 150)
    assert.isTrue(result.endsWith('…'))
    assert.isTrue(result.startsWith('a'.repeat(149)))
  })
})
