import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { SyncEventDto } from '@everylist/shared';
import { Transmit } from '@adonisjs/transmit-client';

const onMessage = vi.fn().mockReturnValue(vi.fn());
const create = vi.fn();
const forceCreate = vi.fn();
const del = vi.fn();
let subscriptionDeleted = false;
let subscriptionCreated = false;
let currentChannel = '';
let capturedOptions:
	| {
			beforeSubscribe: (request: { headers: { set: (k: string, v: string) => void } }) => void;
			onSubscription?: (channel: string) => void;
	  }
	| undefined;
function ackSubscription(channel = currentChannel) {
	capturedOptions?.onSubscription?.(channel);
}
function acknowledge(channel = currentChannel) {
	subscriptionCreated = true;
	ackSubscription(channel);
}
function sharedSubscription() {
	return {
		get isCreated() {
			return subscriptionCreated;
		},
		get isDeleted() {
			return subscriptionDeleted;
		},
		onMessage,
		create,
		delete: del,
		forceCreate
	};
}
const subscription = vi.fn();
const close = vi.fn();

vi.mock('@adonisjs/transmit-client', () => ({
	Transmit: vi.fn().mockImplementation(function (options: typeof capturedOptions) {
		capturedOptions = options;
		return { subscription, close };
	})
}));

vi.mock('./api/token', () => ({ getToken: vi.fn() }));
vi.mock('./api/base-url', () => ({ apiBaseUrl: vi.fn().mockReturnValue('') }));

const { getToken } = await import('./api/token');
const { apiBaseUrl } = await import('./api/base-url');
const { flushAppLifecycleForTesting, onAppResume, resetAppLifecycleForTesting } =
	await import('./app-lifecycle');
const { subscribeToList, resetRealtimeClientForTesting } = await import('./realtime');

function setHidden(hidden: boolean) {
	Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
	document.dispatchEvent(new Event('visibilitychange'));
}

async function resumeApp() {
	setHidden(true);
	setHidden(false);
	await flushAppLifecycleForTesting();
}

describe('realtime', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		subscriptionDeleted = false;
		subscriptionCreated = false;
		subscription.mockReset();
		subscription.mockImplementation((channel: string) => {
			currentChannel = channel;
			return sharedSubscription();
		});
		create.mockReset();
		create.mockImplementation(async () => {
			acknowledge();
		});
		forceCreate.mockReset();
		forceCreate.mockImplementation(async () => {
			acknowledge();
		});
		del.mockReset();
		del.mockImplementation(async () => {
			subscriptionDeleted = true;
			subscriptionCreated = false;
		});
		resetRealtimeClientForTesting();
		resetAppLifecycleForTesting();
		Object.defineProperty(document, 'hidden', { value: false, configurable: true });
	});

	afterEach(() => {
		vi.useRealTimers();
		resetRealtimeClientForTesting();
		resetAppLifecycleForTesting();
		Object.defineProperty(document, 'hidden', { value: false, configurable: true });
		vi.mocked(apiBaseUrl).mockReturnValue('');
	});

	it('subscribes to the given list channel and forwards messages', () => {
		const onEvent = vi.fn();
		subscribeToList(1, onEvent);

		expect(subscription).toHaveBeenCalledWith('list/1');
		expect(onMessage).toHaveBeenCalledWith(onEvent);
		expect(create).toHaveBeenCalled();
	});

	it('attaches the bearer token to the subscribe request when present', () => {
		vi.mocked(getToken).mockReturnValue('secret-token');
		subscribeToList(1, vi.fn());

		const setHeader = vi.fn();
		capturedOptions?.beforeSubscribe({ headers: { set: setHeader } });
		expect(setHeader).toHaveBeenCalledWith('Authorization', 'Bearer secret-token');
	});

	it('does not set an Authorization header when there is no token', () => {
		vi.mocked(getToken).mockReturnValue(null);
		subscribeToList(1, vi.fn());

		const setHeader = vi.fn();
		capturedOptions?.beforeSubscribe({ headers: { set: setHeader } });
		expect(setHeader).not.toHaveBeenCalled();
	});

	it('connects to same-origin when no absolute base URL is configured', () => {
		subscribeToList(1, vi.fn());
		expect(capturedOptions).toBeDefined();
		expect(vi.mocked(Transmit).mock.calls[0][0]).toMatchObject({
			baseUrl: window.location.origin
		});
	});

	it('connects to the configured absolute base URL for the native build', () => {
		vi.mocked(apiBaseUrl).mockReturnValue('https://api.example.com');
		subscribeToList(1, vi.fn());
		expect(vi.mocked(Transmit).mock.calls[0][0]).toMatchObject({
			baseUrl: 'https://api.example.com'
		});
	});

	it('resolves a Home Assistant Ingress root-relative base to an absolute URL', () => {
		vi.mocked(apiBaseUrl).mockReturnValue('/api/hassio_ingress/abc123');
		subscribeToList(1, vi.fn());
		expect(vi.mocked(Transmit).mock.calls[0][0]).toMatchObject({
			baseUrl: `${window.location.origin}/api/hassio_ingress/abc123`
		});
	});

	it('reuses the same client across multiple subscriptions', () => {
		subscribeToList(1, vi.fn());
		subscribeToList(2, vi.fn());

		expect(subscription).toHaveBeenCalledTimes(2);
	});

	it('unsubscribe stops the message handler and deletes the subscription', () => {
		const unsubscribe = subscribeToList(1, vi.fn());
		unsubscribe();

		expect(del).toHaveBeenCalled();
	});

	it('resetRealtimeClientForTesting closes the client', () => {
		subscribeToList(1, vi.fn());
		resetRealtimeClientForTesting();

		expect(close).toHaveBeenCalled();
	});

	it('swallows a subscribe failure instead of throwing', async () => {
		create.mockRejectedValueOnce(new Error('connection failed'));
		expect(() => subscribeToList(1, vi.fn())).not.toThrow();
		await Promise.resolve();
	});

	it('swallows an unsubscribe failure instead of throwing', async () => {
		del.mockRejectedValueOnce(new Error('connection failed'));
		const unsubscribe = subscribeToList(1, vi.fn());
		expect(() => unsubscribe()).not.toThrow();
		await Promise.resolve();
	});

	it('rebuilds the subscription on resume for the web/PWA build through the shared lifecycle', async () => {
		subscribeToList(1, vi.fn());
		expect(subscription).toHaveBeenCalledTimes(1);
		expect(create).toHaveBeenCalledTimes(1);

		await resumeApp();

		expect(del).toHaveBeenCalledTimes(1);
		expect(subscription).toHaveBeenCalledTimes(2);
		expect(create).toHaveBeenCalledTimes(2);
	});

	it('swallows a create failure during the resume replacement and retries it', async () => {
		vi.useFakeTimers();
		subscribeToList(1, vi.fn());
		create.mockRejectedValueOnce(new Error('create failed'));

		setHidden(true);
		setHidden(false);
		const resume = flushAppLifecycleForTesting();
		await vi.advanceTimersByTimeAsync(1000);
		await expect(resume).resolves.toBeUndefined();

		expect(subscription).toHaveBeenCalledTimes(2);
		expect(create).toHaveBeenCalledTimes(3);
		vi.useRealTimers();
	});

	it('re-subscribes the cached subscription when delete resolves without removing it', async () => {
		// Lost unsubscribe response: delete() resolves, but Transmit still caches the created
		// subscription (isDeleted stays false). Looking it up and calling create() would no-op.
		del.mockResolvedValueOnce(undefined);
		const onEvent = vi.fn();
		subscribeToList(1, onEvent);

		await resumeApp();

		expect(subscription).toHaveBeenCalledTimes(1);
		expect(forceCreate).toHaveBeenCalledTimes(1);
		expect(create).toHaveBeenCalledTimes(1);
		expect(onMessage).toHaveBeenCalledTimes(2);
		expect(onMessage).toHaveBeenLastCalledWith(onEvent);
	});

	it('re-subscribes the cached subscription when delete rejects', async () => {
		del.mockRejectedValueOnce(new Error('network down'));
		subscribeToList(1, vi.fn());

		await expect(resumeApp()).resolves.toBeUndefined();

		expect(subscription).toHaveBeenCalledTimes(1);
		expect(forceCreate).toHaveBeenCalledTimes(1);
	});

	it('swallows a forceCreate failure while resubscribing the cached subscription and retries it', async () => {
		vi.useFakeTimers();
		del.mockResolvedValueOnce(undefined);
		forceCreate.mockRejectedValueOnce(new Error('subscribe failed'));
		subscribeToList(1, vi.fn());

		setHidden(true);
		setHidden(false);
		const resume = flushAppLifecycleForTesting();
		await vi.advanceTimersByTimeAsync(1000);
		await expect(resume).resolves.toBeUndefined();

		expect(forceCreate).toHaveBeenCalledTimes(2);
		vi.useRealTimers();
	});

	it('removes its lifecycle listener on unsubscribe', async () => {
		const unsubscribe = subscribeToList(1, vi.fn());
		unsubscribe();
		await resumeApp();

		expect(subscription).toHaveBeenCalledTimes(1);
		expect(create).toHaveBeenCalledTimes(1);
	});

	it('deletes a socket created after the component unsubscribed mid-reconnect', async () => {
		const unsubscribe = subscribeToList(1, vi.fn());
		let resolveCreate!: () => void;
		create.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					resolveCreate = () => {
						acknowledge();
						resolve();
					};
				})
		);

		setHidden(true);
		setHidden(false);
		await new Promise((resolve) => setTimeout(resolve, 0));
		unsubscribe();
		del.mockRejectedValueOnce(new Error('late cleanup failed'));
		resolveCreate();
		await flushAppLifecycleForTesting();

		// Old-socket delete on reconnect + unsubscribe's delete + late cleanup of the new socket.
		expect(del).toHaveBeenCalledTimes(3);
	});

	it('does not let a subscription that never connects block later resume listeners', async () => {
		vi.useFakeTimers();
		const later = vi.fn();
		subscribeToList(1, vi.fn());
		onAppResume(later);
		create.mockImplementationOnce(() => new Promise<void>(() => {}));

		setHidden(true);
		setHidden(false);
		const dispatch = flushAppLifecycleForTesting();
		await vi.advanceTimersByTimeAsync(0);
		expect(later).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(2000);
		await dispatch;

		expect(later).toHaveBeenCalledTimes(1);
		vi.useRealTimers();
	});

	it('waits for the old subscription removal before looking up its replacement', async () => {
		let finishDelete!: () => void;
		del.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					finishDelete = () => {
						subscriptionDeleted = true;
						subscriptionCreated = false;
						resolve();
					};
				})
		);
		const later = vi.fn();
		subscribeToList(1, vi.fn());
		onAppResume(later);

		setHidden(true);
		setHidden(false);
		const dispatch = flushAppLifecycleForTesting();
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(subscription).toHaveBeenCalledTimes(1);
		expect(later).not.toHaveBeenCalled();

		finishDelete();
		await dispatch;

		expect(subscription).toHaveBeenCalledTimes(2);
		expect(create).toHaveBeenCalledTimes(2);
		expect(later).toHaveBeenCalledTimes(1);
	});

	it('finishes replacing the subscription after deletion outlives the reconnect deadline', async () => {
		vi.useFakeTimers();
		let finishDelete!: () => void;
		del.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					finishDelete = () => {
						subscriptionDeleted = true;
						subscriptionCreated = false;
						resolve();
					};
				})
		);
		const later = vi.fn();
		subscribeToList(1, vi.fn());
		onAppResume(later);

		setHidden(true);
		setHidden(false);
		const dispatch = flushAppLifecycleForTesting();
		await vi.advanceTimersByTimeAsync(2000);
		await dispatch;

		// The bounded foreground wait releases later listeners; the replacement still completes.
		expect(later).toHaveBeenCalledTimes(1);
		expect(subscription).toHaveBeenCalledTimes(1);

		finishDelete();
		await vi.advanceTimersByTimeAsync(0);

		expect(subscription).toHaveBeenCalledTimes(2);
		expect(create).toHaveBeenCalledTimes(2);
		expect(later).toHaveBeenCalledTimes(1);
		vi.useRealTimers();
	});

	it('coalesces pending deletions across resumes so a late removal still delivers messages', async () => {
		vi.useFakeTimers();
		let finishLateDelete!: () => void;
		let cached: FakeSubscription | null = null;
		type FakeSubscription = {
			readonly isDeleted: boolean;
			create: ReturnType<typeof vi.fn>;
			forceCreate: ReturnType<typeof vi.fn>;
			delete: ReturnType<typeof vi.fn>;
			onMessage: (handler: (event: SyncEventDto) => void) => () => void;
			dispatch: (event: SyncEventDto) => void;
		};
		function makeFakeSubscription(waitForDelete: boolean): FakeSubscription {
			let deleted = false;
			const handlers = new Set<(event: SyncEventDto) => void>();
			const fake: FakeSubscription = {
				get isDeleted() {
					return deleted;
				},
				create: vi.fn(async () => {
					acknowledge('list/1');
				}),
				forceCreate: vi.fn(async () => {
					acknowledge('list/1');
				}),
				delete: vi.fn(async () => {
					if (waitForDelete) {
						await new Promise<void>((resolve) => {
							finishLateDelete = resolve;
						});
					}
					deleted = true;
					if (cached === fake) cached = null;
				}),
				onMessage: (handler) => {
					handlers.add(handler);
					return () => handlers.delete(handler);
				},
				dispatch: (event) => {
					for (const handler of handlers) handler(event);
				}
			};
			return fake;
		}
		const first = makeFakeSubscription(true);
		cached = first;
		subscription.mockImplementation(() => {
			if (!cached) cached = makeFakeSubscription(false);
			return cached;
		});
		const onEvent = vi.fn();
		subscribeToList(1, onEvent);

		// First resume hits its deadline while the old subscription's delete is still pending.
		setHidden(true);
		setHidden(false);
		const firstResume = flushAppLifecycleForTesting();
		await vi.advanceTimersByTimeAsync(2000);
		await firstResume;
		expect(first.delete).toHaveBeenCalledTimes(1);
		expect(subscription).toHaveBeenCalledTimes(1);

		// A second resume joins the pending removal instead of deleting the cached channel again.
		setHidden(true);
		setHidden(false);
		const secondResume = flushAppLifecycleForTesting();
		await vi.advanceTimersByTimeAsync(2000);
		await secondResume;
		expect(first.delete).toHaveBeenCalledTimes(1);
		expect(subscription).toHaveBeenCalledTimes(1);

		// The late delete completes, then the replacement is opened and receives live messages.
		finishLateDelete();
		await vi.advanceTimersByTimeAsync(0);
		expect(subscription).toHaveBeenCalledTimes(2);
		expect(cached).not.toBe(first);
		expect(cached?.create).toHaveBeenCalledTimes(1);
		const event = {
			entityType: 'item',
			entityId: 1,
			op: 'create',
			payload: null,
			version: 1
		} as SyncEventDto;
		cached!.dispatch(event);
		expect(onEvent).toHaveBeenCalledWith(event);
		vi.useRealTimers();
	});

	it('signals once when a delayed replacement connects after the deadline', async () => {
		vi.useFakeTimers();
		const onLateReconnect = vi.fn();
		subscribeToList(1, vi.fn(), onLateReconnect);
		let resolveCreate!: () => void;
		create.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					resolveCreate = () => {
						acknowledge();
						resolve();
					};
				})
		);

		setHidden(true);
		setHidden(false);
		const firstResume = flushAppLifecycleForTesting();
		await vi.advanceTimersByTimeAsync(2000);
		await firstResume;
		expect(onLateReconnect).not.toHaveBeenCalled();

		setHidden(true);
		setHidden(false);
		const secondResume = flushAppLifecycleForTesting();
		await vi.advanceTimersByTimeAsync(2000);
		await secondResume;
		expect(onLateReconnect).not.toHaveBeenCalled();

		resolveCreate();
		await vi.advanceTimersByTimeAsync(0);

		expect(onLateReconnect).toHaveBeenCalledTimes(1);
		vi.useRealTimers();
	});

	it('waits out a previous removal before remounting the channel', async () => {
		vi.useFakeTimers();
		let finishLateDelete!: () => void;
		type FakeSubscription = {
			readonly isDeleted: boolean;
			create: ReturnType<typeof vi.fn>;
			forceCreate: ReturnType<typeof vi.fn>;
			delete: ReturnType<typeof vi.fn>;
			onMessage: (handler: (event: SyncEventDto) => void) => () => void;
			dispatch: (event: SyncEventDto) => void;
		};
		let cached: FakeSubscription | null = null;
		let resolveReplacementCreate!: () => void;
		const replacementCreate = new Promise<void>((resolve) => {
			resolveReplacementCreate = () => {
				acknowledge('list/1');
				resolve();
			};
		});
		const makeFakeSubscription = (waitForDelete: boolean): FakeSubscription => {
			let deleted = false;
			const handlers = new Set<(event: SyncEventDto) => void>();
			const fake: FakeSubscription = {
				get isDeleted() {
					return deleted;
				},
				create: vi.fn(
					waitForDelete
						? async () => {
								acknowledge('list/1');
							}
						: () => replacementCreate
				),
				forceCreate: vi.fn(async () => {
					acknowledge('list/1');
				}),
				delete: vi.fn(async () => {
					if (waitForDelete) {
						await new Promise<void>((resolve) => {
							finishLateDelete = resolve;
						});
					}
					deleted = true;
					if (cached === fake) cached = null;
				}),
				onMessage: (handler) => {
					handlers.add(handler);
					return () => handlers.delete(handler);
				},
				dispatch: (event) => {
					for (const handler of handlers) handler(event);
				}
			};
			return fake;
		};
		const first = makeFakeSubscription(true);
		cached = first;
		subscription.mockImplementation(() => {
			if (!cached) cached = makeFakeSubscription(false);
			return cached;
		});
		const firstEvents = vi.fn();
		const unsubscribe = subscribeToList(1, firstEvents);

		setHidden(true);
		setHidden(false);
		const firstResume = flushAppLifecycleForTesting();
		await vi.advanceTimersByTimeAsync(2000);
		await firstResume;
		expect(first.delete).toHaveBeenCalledTimes(1);
		expect(subscription).toHaveBeenCalledTimes(1);

		// Dispose the old page and mount a new one while the old removal is still pending.
		unsubscribe();
		const secondEvents = vi.fn();
		const onLateReconnect = vi.fn();
		const unsubscribeNew = subscribeToList(1, secondEvents, onLateReconnect);
		await vi.advanceTimersByTimeAsync(0);
		expect(subscription).toHaveBeenCalledTimes(1);

		// A resume before the new mount opens waits for the removal and then the connection.
		setHidden(true);
		setHidden(false);
		const secondResume = flushAppLifecycleForTesting();
		await vi.advanceTimersByTimeAsync(2000);
		await secondResume;
		expect(subscription).toHaveBeenCalledTimes(1);

		finishLateDelete();
		await vi.advanceTimersByTimeAsync(0);
		expect(subscription).toHaveBeenCalledTimes(2);
		expect(onLateReconnect).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(2000);
		expect(onLateReconnect).not.toHaveBeenCalled();

		resolveReplacementCreate();
		await vi.advanceTimersByTimeAsync(0);
		expect(onLateReconnect).toHaveBeenCalledTimes(1);
		const replacement = cached!;
		expect(replacement).not.toBe(first);
		const event = {
			entityType: 'item',
			entityId: 1,
			op: 'create',
			payload: null,
			version: 1
		} as SyncEventDto;
		replacement.dispatch(event);
		expect(secondEvents).toHaveBeenCalledWith(event);
		expect(firstEvents).not.toHaveBeenCalled();
		unsubscribeNew();
		vi.useRealTimers();
	});

	it('force-resubscribes a cached subscription left by an earlier mount', async () => {
		const cached = {
			get isCreated() {
				return true;
			},
			get isDeleted() {
				return false;
			},
			create: vi.fn(async () => {}),
			forceCreate: vi.fn().mockRejectedValueOnce(new Error('subscribe failed')),
			onMessage: vi.fn(() => () => {}),
			delete: vi.fn(async () => {})
		};
		subscription.mockReturnValue(cached);

		subscribeToList(1, vi.fn());
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(subscription).toHaveBeenCalledTimes(1);
		expect(cached.forceCreate).toHaveBeenCalledTimes(1);
		expect(cached.create).not.toHaveBeenCalled();
	});

	it('does not open a remounted subscription disposed while the old removal is pending', async () => {
		vi.useFakeTimers();
		let finishDelete!: () => void;
		let deleted = false;
		const first = {
			get isCreated() {
				return true;
			},
			get isDeleted() {
				return deleted;
			},
			create: vi.fn(async () => {}),
			forceCreate: vi.fn(async () => {}),
			onMessage: vi.fn(() => () => {}),
			delete: vi.fn(async () => {
				await new Promise<void>((resolve) => {
					finishDelete = resolve;
				});
				deleted = true;
			})
		};
		subscription.mockImplementation(() => first);
		const unsubscribe = subscribeToList(1, vi.fn());

		setHidden(true);
		setHidden(false);
		const firstResume = flushAppLifecycleForTesting();
		await vi.advanceTimersByTimeAsync(2000);
		await firstResume;
		unsubscribe();

		const unsubscribeNew = subscribeToList(1, vi.fn());
		await vi.advanceTimersByTimeAsync(0);
		expect(subscription).toHaveBeenCalledTimes(1);
		unsubscribeNew();

		finishDelete();
		await vi.advanceTimersByTimeAsync(0);
		expect(subscription).toHaveBeenCalledTimes(1);
		vi.useRealTimers();
	});

	it('does not replace a subscription unsubscribed while its old removal is still pending', async () => {
		let finishDelete!: () => void;
		del.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					finishDelete = resolve;
				})
		);
		const unsubscribe = subscribeToList(1, vi.fn());

		setHidden(true);
		setHidden(false);
		await new Promise((resolve) => setTimeout(resolve, 0));
		unsubscribe();
		finishDelete();
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(subscription).toHaveBeenCalledTimes(1);
	});

	it('does not replace a subscription unsubscribed while removal outlives the deadline', async () => {
		vi.useFakeTimers();
		let finishDelete!: () => void;
		del.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					finishDelete = resolve;
				})
		);
		const unsubscribe = subscribeToList(1, vi.fn());
		onAppResume(() => {});

		setHidden(true);
		setHidden(false);
		const dispatch = flushAppLifecycleForTesting();
		await vi.advanceTimersByTimeAsync(2000);
		await dispatch;
		unsubscribe();
		finishDelete();
		await vi.advanceTimersByTimeAsync(0);

		expect(subscription).toHaveBeenCalledTimes(1);
		vi.useRealTimers();
	});

	it('does not let a disposed mount delete a subscription its successor adopted', async () => {
		const handlers = new Set<(event: SyncEventDto) => void>();
		const pendingCreates: Array<() => void> = [];
		let effectiveDeletes = 0;
		const fake = {
			created: false,
			deleted: false,
			get isCreated() {
				return this.created;
			},
			get isDeleted() {
				return this.deleted;
			},
			onMessage: vi.fn((handler: (event: SyncEventDto) => void) => {
				handlers.add(handler);
				return () => handlers.delete(handler);
			}),
			create: vi.fn(
				() =>
					new Promise<void>((resolve) => {
						pendingCreates.push(() => {
							fake.created = true;
							ackSubscription('list/1');
							resolve();
						});
					})
			),
			forceCreate: vi.fn(async () => {}),
			delete: vi.fn(async () => {
				if (!fake.created || fake.deleted) return;
				fake.created = false;
				fake.deleted = true;
				effectiveDeletes += 1;
			})
		};
		subscription.mockReturnValue(fake);

		const firstEvents = vi.fn();
		const unsubscribeFirst = subscribeToList(1, firstEvents);
		unsubscribeFirst();
		await Promise.resolve();

		const secondEvents = vi.fn();
		const unsubscribeSecond = subscribeToList(1, secondEvents);
		expect(pendingCreates).toHaveLength(2);
		pendingCreates[1]();
		await Promise.resolve();
		await Promise.resolve();

		// Mount A's late create now settles and its cleanup runs; B owns the channel so it must stay.
		pendingCreates[0]();
		await Promise.resolve();
		await Promise.resolve();

		expect(effectiveDeletes).toBe(0);
		const event = {
			entityType: 'item',
			entityId: 1,
			op: 'create',
			payload: null,
			version: 1
		} as SyncEventDto;
		for (const handler of handlers) handler(event);
		expect(secondEvents).toHaveBeenCalledWith(event);
		expect(firstEvents).not.toHaveBeenCalled();
		unsubscribeSecond();
	});

	it('does not notify a fast initial mount after it connects', async () => {
		const onLateReconnect = vi.fn();
		subscribeToList(1, vi.fn(), onLateReconnect);
		await Promise.resolve();
		await Promise.resolve();
		expect(onLateReconnect).not.toHaveBeenCalled();
	});

	it('notifies once a delayed remount subscription is acknowledged, even without a resume', async () => {
		vi.useFakeTimers();
		let finishDelete!: () => void;
		del.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					finishDelete = () => {
						subscriptionDeleted = true;
						subscriptionCreated = false;
						resolve();
					};
				})
		);
		const firstUnsubscribe = subscribeToList(1, vi.fn());
		setHidden(true);
		setHidden(false);
		const firstResume = flushAppLifecycleForTesting();
		await vi.advanceTimersByTimeAsync(2000);
		await firstResume;
		firstUnsubscribe();

		const onLateReconnect = vi.fn();
		const secondUnsubscribe = subscribeToList(1, vi.fn(), onLateReconnect);
		await vi.advanceTimersByTimeAsync(0);
		expect(onLateReconnect).not.toHaveBeenCalled();

		finishDelete();
		await vi.advanceTimersByTimeAsync(0);

		expect(onLateReconnect).toHaveBeenCalledTimes(1);
		secondUnsubscribe();
		vi.useRealTimers();
	});

	it('retries a failed replacement subscription and notifies only after a new acknowledgement', async () => {
		vi.useFakeTimers();
		const onLateReconnect = vi.fn();
		const unsubscribe = subscribeToList(1, vi.fn(), onLateReconnect);
		create.mockRejectedValueOnce(new Error('503'));
		create.mockRejectedValueOnce(new Error('503'));
		create.mockRejectedValueOnce(new Error('503'));

		setHidden(true);
		setHidden(false);
		const resume = flushAppLifecycleForTesting();
		await vi.advanceTimersByTimeAsync(2000);
		await resume;
		expect(onLateReconnect).not.toHaveBeenCalled();
		expect(create).toHaveBeenCalledTimes(4);

		await vi.advanceTimersByTimeAsync(1000);
		expect(create).toHaveBeenCalledTimes(5);
		expect(onLateReconnect).toHaveBeenCalledTimes(1);
		expect(onLateReconnect).toHaveBeenCalled();
		unsubscribe();
		vi.useRealTimers();
	});

	it('retries a failed forceCreate resubscribe until acknowledged', async () => {
		vi.useFakeTimers();
		del.mockResolvedValueOnce(undefined);
		forceCreate.mockRejectedValueOnce(new Error('503'));
		forceCreate.mockRejectedValueOnce(new Error('503'));
		forceCreate.mockRejectedValueOnce(new Error('503'));
		const onLateReconnect = vi.fn();
		const unsubscribe = subscribeToList(1, vi.fn(), onLateReconnect);

		setHidden(true);
		setHidden(false);
		const resume = flushAppLifecycleForTesting();
		await vi.advanceTimersByTimeAsync(2000);
		await resume;
		expect(onLateReconnect).not.toHaveBeenCalled();
		expect(forceCreate).toHaveBeenCalledTimes(3);

		await vi.advanceTimersByTimeAsync(1000);
		expect(forceCreate).toHaveBeenCalledTimes(4);
		expect(onLateReconnect).toHaveBeenCalledTimes(1);
		unsubscribe();
		vi.useRealTimers();
	});

	it('stops retrying a failed subscription when unsubscribed while waiting to retry', async () => {
		vi.useFakeTimers();
		create.mockRejectedValueOnce(new Error('503'));
		const unsubscribe = subscribeToList(1, vi.fn());
		await vi.advanceTimersByTimeAsync(0);
		expect(create).toHaveBeenCalledTimes(1);

		unsubscribe();
		await vi.advanceTimersByTimeAsync(5000);
		expect(create).toHaveBeenCalledTimes(1);
		vi.useRealTimers();
	});

	it('cancels an initial retry when a resume starts a replacement', async () => {
		vi.useFakeTimers();
		create.mockRejectedValueOnce(new Error('503'));
		subscribeToList(1, vi.fn());
		await vi.advanceTimersByTimeAsync(0);
		expect(create).toHaveBeenCalledTimes(1);

		setHidden(true);
		setHidden(false);
		const resume = flushAppLifecycleForTesting();
		await vi.advanceTimersByTimeAsync(0);
		await resume;
		expect(create).toHaveBeenCalledTimes(2);

		await vi.advanceTimersByTimeAsync(1000);
		expect(create).toHaveBeenCalledTimes(2);
		vi.useRealTimers();
	});

	it('does not delete a subscription once a disposed mount no longer owns the channel', () => {
		const cached = sharedSubscription();
		subscription.mockReturnValue(cached);
		const first = subscribeToList(1, vi.fn());
		const second = subscribeToList(1, vi.fn());

		first();
		expect(del).not.toHaveBeenCalled();

		second();
		expect(del).toHaveBeenCalledTimes(1);
	});

	it('stops without retrying when an in-flight attempt fails after unsubscribe', async () => {
		let rejectCreate!: (err: Error) => void;
		create.mockImplementationOnce(
			() =>
				new Promise<void>((_resolve, reject) => {
					rejectCreate = reject;
				})
		);
		const unsubscribe = subscribeToList(1, vi.fn());
		unsubscribe();
		rejectCreate(new Error('503'));
		await Promise.resolve();
		await Promise.resolve();

		expect(create).toHaveBeenCalledTimes(1);
	});

	it('does not evict a successor channel entry when a late create re-creates the old object', async () => {
		let xCreated = false;
		let xDeleted = false;
		let resolveXCreate!: () => void;
		const x = {
			get isCreated() {
				return xCreated;
			},
			get isDeleted() {
				return xDeleted;
			},
			onMessage: vi.fn(() => () => {}),
			create: vi.fn(
				() =>
					new Promise<void>((resolve) => {
						resolveXCreate = () => {
							xCreated = true;
							ackSubscription('list/1');
							resolve();
						};
					})
			),
			forceCreate: vi.fn(async () => {}),
			delete: vi.fn(async () => {
				if (!xCreated || xDeleted) return;
				xCreated = false;
				xDeleted = true;
			})
		};
		const handlers = new Set<(event: SyncEventDto) => void>();
		let yCreated = false;
		let yDeleted = false;
		const y = {
			get isCreated() {
				return yCreated;
			},
			get isDeleted() {
				return yDeleted;
			},
			onMessage: vi.fn((handler: (event: SyncEventDto) => void) => {
				handlers.add(handler);
				return () => handlers.delete(handler);
			}),
			create: vi.fn(async () => {
				yCreated = true;
				ackSubscription('list/1');
			}),
			forceCreate: vi.fn(async () => {}),
			delete: vi.fn(async () => {
				yDeleted = true;
			})
		};
		subscription.mockReturnValueOnce(x).mockReturnValueOnce(y);
		const unsubscribeFirst = subscribeToList(1, vi.fn());
		unsubscribeFirst();
		await new Promise((resolve) => setTimeout(resolve, 0));

		const secondEvents = vi.fn();
		const unsubscribeSecond = subscribeToList(1, secondEvents);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(y.create).toHaveBeenCalledTimes(1);
		expect(yDeleted).toBe(false);

		// The old mount's slow create now succeeds and marks X created after Y owns the channel.
		resolveXCreate();
		await new Promise((resolve) => setTimeout(resolve, 0));

		// X.delete was only the initial no-op while X was pending; no late delete evicted Y.
		expect(x.delete).toHaveBeenCalledTimes(1);
		expect(xDeleted).toBe(false);
		expect(yDeleted).toBe(false);
		const event = {
			entityType: 'item',
			entityId: 1,
			op: 'create',
			payload: null,
			version: 1
		} as SyncEventDto;
		for (const handler of handlers) handler(event);
		expect(secondEvents).toHaveBeenCalledWith(event);
		unsubscribeSecond();
	});

	it('keeps cleanup responsibility when a waiting remount leaves before attaching', async () => {
		let xCreated = false;
		let xDeleted = false;
		let createCalls = 0;
		let deleteCalls = 0;
		let cleanupDeletes = 0;
		let resolveFirstCreate!: () => void;
		let finishRemoval!: () => void;
		const x = {
			get isCreated() {
				return xCreated;
			},
			get isDeleted() {
				return xDeleted;
			},
			onMessage: vi.fn(() => () => {}),
			create: vi.fn(() => {
				createCalls += 1;
				if (createCalls === 1) {
					return new Promise<void>((resolve) => {
						resolveFirstCreate = () => {
							xCreated = true;
							xDeleted = false;
							ackSubscription('list/1');
							resolve();
						};
					});
				}
				xCreated = true;
				ackSubscription('list/1');
				return Promise.resolve();
			}),
			forceCreate: vi.fn(async () => {}),
			delete: vi.fn(async () => {
				deleteCalls += 1;
				if (deleteCalls === 1) return;
				if (deleteCalls === 2) {
					await new Promise<void>((resolve) => {
						finishRemoval = () => {
							xCreated = false;
							xDeleted = true;
							resolve();
						};
					});
					return;
				}
				if (!xCreated) return;
				xCreated = false;
				xDeleted = true;
				cleanupDeletes += 1;
			})
		};
		subscription.mockReturnValue(x);

		const firstUnsubscribe = subscribeToList(1, vi.fn());
		setHidden(true);
		setHidden(false);
		const resume = flushAppLifecycleForTesting();
		await resume;
		expect(createCalls).toBe(2);
		expect(xCreated).toBe(true);

		firstUnsubscribe();
		expect(deleteCalls).toBe(2);

		const secondUnsubscribe = subscribeToList(1, vi.fn());
		secondUnsubscribe();
		finishRemoval();
		await new Promise((resolve) => setTimeout(resolve, 0));

		resolveFirstCreate();
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(subscription).toHaveBeenCalledTimes(1);
		expect(deleteCalls).toBe(3);
		expect(cleanupDeletes).toBe(1);
	});

	it('releases channel ownership on disposal so an earlier mount can still clean up', async () => {
		let xCreated = false;
		let xDeleteCalls = 0;
		let cleanupDeletes = 0;
		let resolveXCreate!: () => void;
		const x = {
			get isCreated() {
				return xCreated;
			},
			get isDeleted() {
				return false;
			},
			onMessage: vi.fn(() => () => {}),
			create: vi.fn(
				() =>
					new Promise<void>((resolve) => {
						resolveXCreate = () => {
							xCreated = true;
							ackSubscription('list/1');
							resolve();
						};
					})
			),
			forceCreate: vi.fn(async () => {}),
			delete: vi.fn(async () => {
				xDeleteCalls += 1;
				if (!xCreated) return;
				cleanupDeletes += 1;
			})
		};
		let yCreated = false;
		let yDeleted = false;
		const y = {
			get isCreated() {
				return yCreated;
			},
			get isDeleted() {
				return yDeleted;
			},
			onMessage: vi.fn(() => () => {}),
			create: vi.fn(async () => {
				yCreated = true;
				ackSubscription('list/1');
			}),
			forceCreate: vi.fn(async () => {}),
			delete: vi.fn(async () => {
				yDeleted = true;
			})
		};
		subscription.mockReturnValueOnce(x).mockReturnValueOnce(y);

		const firstUnsubscribe = subscribeToList(1, vi.fn());
		firstUnsubscribe();
		await new Promise((resolve) => setTimeout(resolve, 0));

		// A successor attaches, then leaves while the first mount's create is still pending.
		const secondUnsubscribe = subscribeToList(1, vi.fn());
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(y.create).toHaveBeenCalledTimes(1);
		secondUnsubscribe();
		expect(yDeleted).toBe(true);
		await new Promise((resolve) => setTimeout(resolve, 0));

		resolveXCreate();
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(xDeleteCalls).toBe(2);
		expect(cleanupDeletes).toBe(1);
	});
});
