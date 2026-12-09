import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { DateTime } from 'luxon'
import webpush from 'web-push'
import type { ListDto, ItemDto } from '@everylist/shared'
import PushSubscription from '#models/push_subscription'
import Item from '#models/item'
import ListMember from '#models/list_member'
import DeadlineNotificationSend from '#models/deadline_notification_send'
import {
  sendDueDeadlineNotifications,
  sendOverdueNotificationsForUser,
} from '#services/deadline_notification_service'
import { addMember, bodyData, signupAndGetUser } from './helpers.js'

test.group('Deadline notifications', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  const originalSendNotification = webpush.sendNotification

  group.each.teardown(() => {
    webpush.sendNotification = originalSendNotification
  })

  test('sends once per subscription for a due item, then dedupes on the next check', async ({
    client,
    assert,
  }) => {
    const owner = await signupAndGetUser(client)

    const listResponse = await client
      .post('/api/v1/lists')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ name: 'Chores', useDeadline: true })
    const list = bodyData<ListDto>(listResponse)

    const itemResponse = await client
      .post(`/api/v1/lists/${list.id}/items`)
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ name: 'Return library book', deadline: '2026-01-01T09:00' })
    const item = bodyData<ItemDto>(itemResponse)

    await client
      .post('/api/v1/push/subscriptions')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({
        endpoint: 'https://push.example.com/owner-device',
        p256dh: 'p256dh-key',
        auth: 'auth-key',
      })

    const sent: unknown[] = []
    webpush.sendNotification = (async (subscription: unknown, payload: unknown) => {
      sent.push({ subscription, payload })
      return { statusCode: 201, headers: {}, body: '' }
    }) as typeof webpush.sendNotification

    const now = DateTime.fromISO('2026-01-01T09:05:00')
    await sendDueDeadlineNotifications(now)
    assert.lengthOf(sent, 1)

    const sends = await DeadlineNotificationSend.query().where('itemId', item.id)
    assert.lengthOf(sends, 1)

    // Second check within the same window must not double-send.
    await sendDueDeadlineNotifications(now)
    assert.lengthOf(sent, 1)
  })

  test('an item whose deadline has long since passed is not (re)notified', async ({
    client,
    assert,
  }) => {
    const owner = await signupAndGetUser(client)

    const listResponse = await client
      .post('/api/v1/lists')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ name: 'Chores', useDeadline: true })
    const list = bodyData<ListDto>(listResponse)

    const itemResponse = await client
      .post(`/api/v1/lists/${list.id}/items`)
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ name: 'Ancient deadline', deadline: '2020-01-01T09:00' })
    const item = bodyData<ItemDto>(itemResponse)

    await client
      .post('/api/v1/push/subscriptions')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({
        endpoint: 'https://push.example.com/owner-device-ancient',
        p256dh: 'p256dh-key',
        auth: 'auth-key',
      })

    const sent: unknown[] = []
    webpush.sendNotification = (async () => {
      sent.push(true)
      return { statusCode: 201, headers: {}, body: '' }
    }) as typeof webpush.sendNotification

    await sendDueDeadlineNotifications(DateTime.fromISO('2026-01-01T09:05:00'))
    assert.lengthOf(sent, 0)

    const sends = await DeadlineNotificationSend.query().where('itemId', item.id)
    assert.lengthOf(sends, 0)
  })

  test('a due item with no subscribed devices is skipped without error', async ({
    client,
    assert,
  }) => {
    const owner = await signupAndGetUser(client)

    const listResponse = await client
      .post('/api/v1/lists')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ name: 'Chores', useDeadline: true })
    const list = bodyData<ListDto>(listResponse)

    await client
      .post(`/api/v1/lists/${list.id}/items`)
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ name: 'No subscriber yet', deadline: '2026-01-01T09:00' })

    await assert.doesNotReject(() =>
      sendDueDeadlineNotifications(DateTime.fromISO('2026-01-01T09:05:00'))
    )
  })

  test('logs and continues past a subscription send failure instead of aborting the batch', async ({
    client,
    assert,
  }) => {
    const owner = await signupAndGetUser(client)

    const listResponse = await client
      .post('/api/v1/lists')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ name: 'Chores', useDeadline: true })
    const list = bodyData<ListDto>(listResponse)

    const itemResponse = await client
      .post(`/api/v1/lists/${list.id}/items`)
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ name: 'Flaky send', deadline: '2026-01-01T09:00' })
    const item = bodyData<ItemDto>(itemResponse)

    await client
      .post('/api/v1/push/subscriptions')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({
        endpoint: 'https://push.example.com/owner-device-flaky',
        p256dh: 'p256dh-key',
        auth: 'auth-key',
      })

    webpush.sendNotification = (async () => {
      throw new Error('network blip')
    }) as typeof webpush.sendNotification

    await sendDueDeadlineNotifications(DateTime.fromISO('2026-01-01T09:05:00'))

    const sends = await DeadlineNotificationSend.query().where('itemId', item.id)
    assert.lengthOf(sends, 0)
  })

  test('does not notify for a checked item or a list with useDeadline off', async ({
    client,
    assert,
  }) => {
    const owner = await signupAndGetUser(client)

    const listResponse = await client
      .post('/api/v1/lists')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ name: 'Chores', useDeadline: true })
    const list = bodyData<ListDto>(listResponse)

    const itemResponse = await client
      .post(`/api/v1/lists/${list.id}/items`)
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ name: 'Checked item', deadline: '2026-01-01T09:00' })
    const item = bodyData<ItemDto>(itemResponse)

    await client
      .patch(`/api/v1/lists/${list.id}/items/${item.id}`)
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ checked: true })

    await client
      .post('/api/v1/push/subscriptions')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({
        endpoint: 'https://push.example.com/owner-device-2',
        p256dh: 'p256dh-key',
        auth: 'auth-key',
      })

    const sent: unknown[] = []
    webpush.sendNotification = (async () => {
      sent.push(true)
      return { statusCode: 201, headers: {}, body: '' }
    }) as typeof webpush.sendNotification

    await sendDueDeadlineNotifications(DateTime.fromISO('2026-01-01T09:05:00'))
    assert.lengthOf(sent, 0)
  })

  test('editing an item deadline clears its prior notification sends', async ({
    client,
    assert,
  }) => {
    const owner = await signupAndGetUser(client)

    const listResponse = await client
      .post('/api/v1/lists')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ name: 'Chores', useDeadline: true })
    const list = bodyData<ListDto>(listResponse)

    const itemResponse = await client
      .post(`/api/v1/lists/${list.id}/items`)
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ name: 'Pay rent', deadline: '2026-01-01T09:00' })
    const item = bodyData<ItemDto>(itemResponse)

    const subscription = await PushSubscription.create({
      userId: owner.id,
      endpoint: 'https://push.example.com/owner-device-3',
      p256Dh: 'p256dh-key',
      auth: 'auth-key',
    })
    await DeadlineNotificationSend.create({
      itemId: item.id,
      pushSubscriptionId: subscription.id,
      sentAt: DateTime.now(),
    })

    await client
      .patch(`/api/v1/lists/${list.id}/items/${item.id}`)
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ deadline: '2026-01-02T09:00' })

    const remaining = await DeadlineNotificationSend.query().where('itemId', item.id)
    assert.lengthOf(remaining, 0)
  })

  test('leaves prior sends alone when an update does not touch the deadline', async ({
    client,
    assert,
  }) => {
    const owner = await signupAndGetUser(client)

    const listResponse = await client
      .post('/api/v1/lists')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ name: 'Chores', useDeadline: true })
    const list = bodyData<ListDto>(listResponse)

    const itemResponse = await client
      .post(`/api/v1/lists/${list.id}/items`)
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ name: 'Pay rent', deadline: '2026-01-01T09:00' })
    const item = bodyData<ItemDto>(itemResponse)

    const subscription = await PushSubscription.create({
      userId: owner.id,
      endpoint: 'https://push.example.com/owner-device-4',
      p256Dh: 'p256dh-key',
      auth: 'auth-key',
    })
    await DeadlineNotificationSend.create({
      itemId: item.id,
      pushSubscriptionId: subscription.id,
      sentAt: DateTime.now(),
    })

    await client
      .patch(`/api/v1/lists/${list.id}/items/${item.id}`)
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ notes: 'still due same time' })

    const remaining = await DeadlineNotificationSend.query().where('itemId', item.id)
    assert.lengthOf(remaining, 1)
  })
})

test.group('Deadline catch-up', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  const originalSendNotification = webpush.sendNotification

  group.each.teardown(() => {
    webpush.sendNotification = originalSendNotification
  })

  function deadlineIn(offset: { minutes?: number; days?: number }): string {
    return DateTime.now().plus(offset).toFormat("yyyy-MM-dd'T'HH:mm")
  }

  async function createDeadlineList(
    client: Parameters<typeof signupAndGetUser>[0],
    token: string,
    useDeadline = true,
    name = 'Chores'
  ): Promise<ListDto> {
    const response = await client
      .post('/api/v1/lists')
      .header('Authorization', `Bearer ${token}`)
      .json({ name, useDeadline })
    return bodyData<ListDto>(response)
  }

  async function createItem(
    client: Parameters<typeof signupAndGetUser>[0],
    token: string,
    listId: number,
    name: string,
    deadline: string
  ): Promise<ItemDto> {
    const response = await client
      .post(`/api/v1/lists/${listId}/items`)
      .header('Authorization', `Bearer ${token}`)
      .json({ name, deadline })
    return bodyData<ItemDto>(response)
  }

  async function subscribe(
    client: Parameters<typeof signupAndGetUser>[0],
    token: string,
    endpoint: string
  ): Promise<{ id: number }> {
    const response = await client
      .post('/api/v1/push/subscriptions')
      .header('Authorization', `Bearer ${token}`)
      .json({ endpoint, p256dh: 'p256dh-key', auth: 'auth-key' })
    return bodyData<{ id: number }>(response)
  }

  function recordSends(sent: { endpoint: string }[]): void {
    webpush.sendNotification = (async (subscription: unknown) => {
      sent.push(subscription as { endpoint: string })
      return { statusCode: 201, headers: {}, body: '' }
    }) as typeof webpush.sendNotification
  }

  test('sends overdue items within the window once, then dedupes', async ({ client, assert }) => {
    const owner = await signupAndGetUser(client)
    const list = await createDeadlineList(client, owner.token)
    const item = await createItem(
      client,
      owner.token,
      list.id,
      'Overdue',
      deadlineIn({ minutes: -30 })
    )
    await subscribe(client, owner.token, 'https://push.example.com/catch-up-dedupe')

    const sent: { endpoint: string }[] = []
    recordSends(sent)

    const first = await client
      .post('/api/v1/push/catch-up')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({})
    assert.equal(first.status(), 200)
    assert.equal(bodyData<{ sent: number }>(first).sent, 1)
    assert.lengthOf(sent, 1)
    assert.lengthOf(await DeadlineNotificationSend.query().where('itemId', item.id), 1)

    const second = await client
      .post('/api/v1/push/catch-up')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({})
    assert.equal(bodyData<{ sent: number }>(second).sent, 0)
    assert.lengthOf(sent, 1)
  })

  test('does not leave a send-log row when the deadline changes mid-push', async ({
    client,
    assert,
  }) => {
    const owner = await signupAndGetUser(client)
    const list = await createDeadlineList(client, owner.token)
    const item = await createItem(
      client,
      owner.token,
      list.id,
      'Race',
      deadlineIn({ minutes: -30 })
    )
    await subscribe(client, owner.token, 'https://push.example.com/catch-up-race')

    // Simulate the user editing the deadline while the push is in flight: the
    // insert that follows must not suppress the new deadline's reminder.
    const newDeadline = deadlineIn({ days: 1 })
    webpush.sendNotification = (async () => {
      const row = await Item.find(item.id)
      if (!row) throw new Error('item missing')
      row.deadline = newDeadline
      await row.save()
      return { statusCode: 201, headers: {}, body: '' }
    }) as typeof webpush.sendNotification

    const response = await client
      .post('/api/v1/push/catch-up')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({})
    assert.equal(bodyData<{ sent: number }>(response).sent, 1)
    assert.lengthOf(await DeadlineNotificationSend.query().where('itemId', item.id), 0)
  })

  test('skips items older than 7 days unless forced, and force keeps one send row', async ({
    client,
    assert,
  }) => {
    const owner = await signupAndGetUser(client)
    const list = await createDeadlineList(client, owner.token)
    const item = await createItem(client, owner.token, list.id, 'Ancient', deadlineIn({ days: -8 }))
    await subscribe(client, owner.token, 'https://push.example.com/catch-up-old')

    const sent: { endpoint: string }[] = []
    recordSends(sent)

    const automatic = await client
      .post('/api/v1/push/catch-up')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({})
    assert.equal(bodyData<{ sent: number }>(automatic).sent, 0)

    const forced = await client
      .post('/api/v1/push/catch-up')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ force: true })
    assert.equal(bodyData<{ sent: number }>(forced).sent, 1)

    const forcedAgain = await client
      .post('/api/v1/push/catch-up')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ force: true })
    assert.equal(bodyData<{ sent: number }>(forcedAgain).sent, 1)

    assert.lengthOf(await DeadlineNotificationSend.query().where('itemId', item.id), 1)
    assert.lengthOf(sent, 2)
  })

  test('skips future, checked, and useDeadline-off items', async ({ client, assert }) => {
    const owner = await signupAndGetUser(client)
    const list = await createDeadlineList(client, owner.token)
    await createItem(client, owner.token, list.id, 'Future', deadlineIn({ minutes: 60 }))
    const checked = await createItem(
      client,
      owner.token,
      list.id,
      'Checked',
      deadlineIn({ minutes: -30 })
    )
    await client
      .patch(`/api/v1/lists/${list.id}/items/${checked.id}`)
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ checked: true })

    const noDeadline = await createDeadlineList(client, owner.token, false, 'Off list')
    await createItem(client, owner.token, noDeadline.id, 'Off list', deadlineIn({ minutes: -30 }))

    await subscribe(client, owner.token, 'https://push.example.com/catch-up-skips')
    const sent: { endpoint: string }[] = []
    recordSends(sent)

    const response = await client
      .post('/api/v1/push/catch-up')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({})
    assert.equal(bodyData<{ sent: number }>(response).sent, 0)
    assert.lengthOf(sent, 0)
  })

  test('the scheduler skips a subscription when its member is removed mid-batch', async ({
    client,
    assert,
  }) => {
    const owner = await signupAndGetUser(client)
    const other = await signupAndGetUser(client)
    const list = await createDeadlineList(client, owner.token)
    await addMember(list.id, other.id, 'editor')
    await createItem(client, owner.token, list.id, 'Overdue', deadlineIn({ minutes: -5 }))
    await subscribe(client, owner.token, 'https://push.example.com/scheduler-owner')
    await subscribe(client, other.token, 'https://push.example.com/scheduler-other')

    let pushes = 0
    webpush.sendNotification = (async () => {
      pushes += 1
      if (pushes === 1) {
        await ListMember.query().where('listId', list.id).delete()
      }
      return { statusCode: 201, headers: {}, body: '' }
    }) as typeof webpush.sendNotification

    await sendDueDeadlineNotifications(DateTime.now())

    assert.equal(pushes, 1)
  })

  test('skips a subscription reassigned while an earlier push was in flight', async ({
    client,
    assert,
  }) => {
    const owner = await signupAndGetUser(client)
    const other = await signupAndGetUser(client)
    const list = await createDeadlineList(client, owner.token)
    await createItem(client, owner.token, list.id, 'Overdue', deadlineIn({ minutes: -30 }))
    const first = await subscribe(client, owner.token, 'https://push.example.com/device-a')
    const second = await subscribe(client, owner.token, 'https://push.example.com/device-b')

    let pushes = 0
    webpush.sendNotification = (async () => {
      pushes += 1
      if (pushes === 1) {
        await PushSubscription.query()
          .whereIn('id', [first.id, second.id])
          .update({ userId: other.id })
      }
      return { statusCode: 201, headers: {}, body: '' }
    }) as typeof webpush.sendNotification

    const response = await client
      .post('/api/v1/push/catch-up')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({})
    assert.equal(bodyData<{ sent: number }>(response).sent, 1)
    assert.equal(pushes, 1)
  })

  test('skips later items when the caller is removed from the list mid-batch', async ({
    client,
    assert,
  }) => {
    const owner = await signupAndGetUser(client)
    const list = await createDeadlineList(client, owner.token)
    await createItem(client, owner.token, list.id, 'First', deadlineIn({ minutes: -30 }))
    await createItem(client, owner.token, list.id, 'Second', deadlineIn({ minutes: -30 }))
    await subscribe(client, owner.token, 'https://push.example.com/device-membership')

    let pushes = 0
    webpush.sendNotification = (async () => {
      pushes += 1
      if (pushes === 1) {
        await ListMember.query().where('listId', list.id).where('userId', owner.id).delete()
      }
      return { statusCode: 201, headers: {}, body: '' }
    }) as typeof webpush.sendNotification

    const response = await client
      .post('/api/v1/push/catch-up')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({})
    assert.equal(bodyData<{ sent: number }>(response).sent, 1)
    assert.equal(pushes, 1)
  })

  test('the scheduler also skips an item checked off during an earlier push', async ({
    client,
    assert,
  }) => {
    const owner = await signupAndGetUser(client)
    const list = await createDeadlineList(client, owner.token)
    const first = await createItem(
      client,
      owner.token,
      list.id,
      'First',
      deadlineIn({ minutes: -5 })
    )
    const second = await createItem(
      client,
      owner.token,
      list.id,
      'Second',
      deadlineIn({ minutes: -5 })
    )
    await subscribe(client, owner.token, 'https://push.example.com/scheduler-eligibility')

    let pushes = 0
    let pushedId = 0
    webpush.sendNotification = (async (_subscription: unknown, payload: unknown) => {
      pushes += 1
      const { itemId } = JSON.parse(payload as string) as { itemId: number }
      pushedId = itemId
      const other = itemId === first.id ? second.id : first.id
      await Item.query().where('id', other).update({ checked: true })
      return { statusCode: 201, headers: {}, body: '' }
    }) as typeof webpush.sendNotification

    await sendDueDeadlineNotifications(DateTime.now())

    assert.equal(pushes, 1)
    const skippedId = pushedId === first.id ? second.id : first.id
    assert.lengthOf(await DeadlineNotificationSend.query().where('itemId', skippedId), 0)
    assert.lengthOf(await DeadlineNotificationSend.query().where('itemId', pushedId), 1)
  })

  test('skips an item checked off while an earlier push was in flight', async ({
    client,
    assert,
  }) => {
    const owner = await signupAndGetUser(client)
    const list = await createDeadlineList(client, owner.token)
    const first = await createItem(
      client,
      owner.token,
      list.id,
      'First',
      deadlineIn({ minutes: -30 })
    )
    const second = await createItem(
      client,
      owner.token,
      list.id,
      'Second',
      deadlineIn({ minutes: -30 })
    )
    await subscribe(client, owner.token, 'https://push.example.com/catch-up-eligibility')

    let pushes = 0
    let pushedId = 0
    webpush.sendNotification = (async (_subscription: unknown, payload: unknown) => {
      pushes += 1
      const { itemId } = JSON.parse(payload as string) as { itemId: number }
      pushedId = itemId
      const other = itemId === first.id ? second.id : first.id
      await Item.query().where('id', other).update({ checked: true })
      return { statusCode: 201, headers: {}, body: '' }
    }) as typeof webpush.sendNotification

    const response = await client
      .post('/api/v1/push/catch-up')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({})
    assert.equal(bodyData<{ sent: number }>(response).sent, 1)
    assert.equal(pushes, 1)
    const skippedId = pushedId === first.id ? second.id : first.id
    assert.lengthOf(await DeadlineNotificationSend.query().where('itemId', skippedId), 0)
    assert.lengthOf(await DeadlineNotificationSend.query().where('itemId', pushedId), 1)
  })

  test("skips a soft-deleted list's overdue items", async ({ client, assert }) => {
    const owner = await signupAndGetUser(client)
    const list = await createDeadlineList(client, owner.token)
    await createItem(client, owner.token, list.id, 'Overdue', deadlineIn({ minutes: -30 }))
    await subscribe(client, owner.token, 'https://push.example.com/catch-up-deleted-list')
    const sent: { endpoint: string }[] = []
    recordSends(sent)

    const deleted = await client
      .delete(`/api/v1/lists/${list.id}`)
      .header('Authorization', `Bearer ${owner.token}`)
    assert.equal(deleted.status(), 204)

    const response = await client
      .post('/api/v1/push/catch-up')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ force: true })
    assert.equal(bodyData<{ sent: number }>(response).sent, 0)
    assert.lengthOf(sent, 0)
  })

  test('is a no-op for a user with no lists, no deadline list, or no subscription', async ({
    client,
    assert,
  }) => {
    // A user id with no list memberships at all (every real signup is seeded with starter
    // lists, so this branch is only reachable for an id that never joined anything).
    assert.equal(await sendOverdueNotificationsForUser(999_999), 0)

    const loner = await signupAndGetUser(client)
    const noLists = await client
      .post('/api/v1/push/catch-up')
      .header('Authorization', `Bearer ${loner.token}`)
      .json({})
    assert.equal(bodyData<{ sent: number }>(noLists).sent, 0)

    await createDeadlineList(client, loner.token, false, 'No deadline')
    const noDeadlineList = await client
      .post('/api/v1/push/catch-up')
      .header('Authorization', `Bearer ${loner.token}`)
      .json({})
    assert.equal(bodyData<{ sent: number }>(noDeadlineList).sent, 0)

    const list = await createDeadlineList(client, loner.token, true, 'Deadline list')
    await createItem(client, loner.token, list.id, 'Overdue', deadlineIn({ minutes: -30 }))
    const noSubscription = await client
      .post('/api/v1/push/catch-up')
      .header('Authorization', `Bearer ${loner.token}`)
      .json({})
    assert.equal(bodyData<{ sent: number }>(noSubscription).sent, 0)
  })

  test('targets only the requested owned subscription, and rejects a foreign one', async ({
    client,
    assert,
  }) => {
    const owner = await signupAndGetUser(client)
    const list = await createDeadlineList(client, owner.token)
    await createItem(client, owner.token, list.id, 'Overdue', deadlineIn({ minutes: -30 }))
    const first = await subscribe(client, owner.token, 'https://push.example.com/device-one')
    const second = await subscribe(client, owner.token, 'https://push.example.com/device-two')

    const sent: { endpoint: string }[] = []
    recordSends(sent)

    const response = await client
      .post('/api/v1/push/catch-up')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ subscriptionId: second.id })
    assert.equal(bodyData<{ sent: number }>(response).sent, 1)
    assert.deepEqual(
      sent.map((subscription) => subscription.endpoint),
      ['https://push.example.com/device-two']
    )

    const other = await signupAndGetUser(client)
    const foreign = await subscribe(client, other.token, 'https://push.example.com/foreign')
    const notFound = await client
      .post('/api/v1/push/catch-up')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({ subscriptionId: foreign.id })
    assert.equal(notFound.status(), 404)
    assert.notEqual(first.id, second.id)
  })

  test('logs and continues past a send failure', async ({ client, assert }) => {
    const owner = await signupAndGetUser(client)
    const list = await createDeadlineList(client, owner.token)
    const item = await createItem(
      client,
      owner.token,
      list.id,
      'Flaky',
      deadlineIn({ minutes: -30 })
    )
    await subscribe(client, owner.token, 'https://push.example.com/catch-up-flaky')

    webpush.sendNotification = (async () => {
      throw new Error('network blip')
    }) as typeof webpush.sendNotification

    const response = await client
      .post('/api/v1/push/catch-up')
      .header('Authorization', `Bearer ${owner.token}`)
      .json({})
    assert.equal(bodyData<{ sent: number }>(response).sent, 0)
    assert.lengthOf(await DeadlineNotificationSend.query().where('itemId', item.id), 0)
  })
})
