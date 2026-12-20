import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// client.ts's only dependency on storage is this module — faking it here
// keeps these tests focused on apiFetch's own logic (headers, envelope
// unwrapping, error handling) instead of the localStorage/SSR concerns
// that token.spec.ts and token.svelte.spec.ts already cover directly.
let fakeToken: string | null = null;
vi.mock('./token', () => ({
	getToken: () => fakeToken,
	setToken: (token: string) => {
		fakeToken = token;
	},
	clearToken: () => {
		fakeToken = null;
	}
}));

const refreshWidget = vi.fn();
vi.mock('../widget-refresh', () => ({ refreshWidget: () => refreshWidget() }));

let fakeServerUrl = '';
vi.mock('./server-url', () => ({
	getServerUrl: () => fakeServerUrl
}));

const {
	apiDelete,
	apiFetch,
	apiGet,
	apiPatch,
	apiPost,
	ApiError,
	setUnauthorizedCoordinator,
	resetUnauthorizedCoordinatorForTesting
} = await import('./client');
const { clearToken, getToken, setToken } = await import('./token');

function jsonResponse(status: number, body: unknown): Response {
	return {
		ok: status >= 200 && status < 300,
		status,
		json: () => Promise.resolve(body)
	} as Response;
}

describe('apiFetch', () => {
	beforeEach(() => {
		// Each 401-coordination spec registers its own coordinator; drop it between specs so
		// nothing leaks into the plain-path specs below.
		resetUnauthorizedCoordinatorForTesting();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		resetUnauthorizedCoordinatorForTesting();
		clearToken();
	});

	it('attaches the bearer token when one is stored', async () => {
		setToken('secret-token');
		const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { data: { ok: true } }));
		vi.stubGlobal('fetch', fetchMock);

		await apiFetch('/api/v1/whoami');

		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect((init.headers as Headers).get('Authorization')).toBe('Bearer secret-token');
	});

	it('omits the Authorization header when there is no token', async () => {
		const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { data: {} }));
		vi.stubGlobal('fetch', fetchMock);

		await apiFetch('/api/v1/whoami');

		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect((init.headers as Headers).has('Authorization')).toBe(false);
	});

	it('unwraps a { data } envelope', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(200, { data: { id: 1 } })));

		await expect(apiFetch('/x')).resolves.toEqual({ id: 1 });
	});

	it('returns the body as-is when there is no { data } envelope', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(200, { id: 1 })));

		await expect(apiFetch('/x')).resolves.toEqual({ id: 1 });
	});

	it('returns undefined for a 204 response without reading a body', async () => {
		const json = vi.fn();
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue({ ok: true, status: 204, json } as unknown as Response)
		);

		await expect(apiFetch('/x')).resolves.toBeUndefined();
		expect(json).not.toHaveBeenCalled();
	});

	it('throws an ApiError with the server message on failure', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(jsonResponse(422, { message: 'Name is required' }))
		);

		await expect(apiFetch('/x')).rejects.toMatchObject({
			status: 422,
			message: 'Name is required'
		});
	});

	it('falls back to the first validator error message', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(jsonResponse(422, { errors: [{ message: 'Invalid email' }] }))
		);

		await expect(apiFetch('/x')).rejects.toMatchObject({ message: 'Invalid email' });
	});

	it('falls back to the generic message when the errors array is empty', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(500, { errors: [] })));

		await expect(apiFetch('/x')).rejects.toMatchObject({
			message: 'Request failed with status 500'
		});
	});

	it('falls back to a generic message when the error body is not JSON', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue({
				ok: false,
				status: 500,
				json: () => Promise.reject(new Error('not json'))
			} as unknown as Response)
		);

		await expect(apiFetch('/x')).rejects.toMatchObject({
			status: 500,
			message: 'Request failed with status 500'
		});
	});

	it('carries the parsed body on ApiError, for callers that need the conflicting row', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(jsonResponse(409, { data: { id: 1, version: 2 }, conflict: true }))
		);

		await expect(apiFetch('/x')).rejects.toMatchObject({
			status: 409,
			body: { data: { id: 1, version: 2 }, conflict: true }
		});
	});

	it('leaves the body undefined when the error response was not JSON', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue({
				ok: false,
				status: 500,
				json: () => Promise.reject(new Error('not json'))
			} as unknown as Response)
		);

		await expect(apiFetch('/x')).rejects.toMatchObject({ status: 500, body: undefined });
	});

	it('clears the stored token on a 401', async () => {
		setToken('stale-token');
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(jsonResponse(401, { message: 'Unauthorized' }))
		);

		await expect(apiFetch('/x')).rejects.toBeInstanceOf(ApiError);
		expect(getToken()).toBeNull();
	});

	it('preserves a replacement token on a 401 of an older in-flight request', async () => {
		setToken('old-token');
		const fetchMock = vi.fn().mockImplementation(async () => {
			// A concurrent token rotation replaces the stored token while this
			// request is in flight, then the stale request's response arrives.
			setToken('rotated-token');
			return jsonResponse(401, { message: 'Unauthorized' });
		});
		vi.stubGlobal('fetch', fetchMock);

		await expect(apiFetch('/x')).rejects.toBeInstanceOf(ApiError);
		expect(getToken()).toBe('rotated-token');
	});

	it('re-checks the stored token after the 401 coordination settles, so a concurrent login is not wiped', async () => {
		// A 401 parked on an in-flight rotation sits there while the user logs in with a
		// different (newer) session — the deferred clear must not remove that new session.
		setToken('old-token');
		setUnauthorizedCoordinator(() => {
			// The rotation settles while this 401's decision is in flight, and a concurrent
			// login replaces the stored token before the decision comes back.
			setToken('fresh-login-token');
			return Promise.resolve(true);
		});
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(jsonResponse(401, { message: 'Unauthorized' }))
		);

		await expect(apiFetch('/x')).rejects.toBeInstanceOf(ApiError);
		expect(getToken()).toBe('fresh-login-token');
	});

	it('bypass401Coordinator skips the coordinator entirely (the rotation refresh path)', async () => {
		let coordinatorCalls = 0;
		setUnauthorizedCoordinator(() => {
			coordinatorCalls += 1;
			return true;
		});
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(jsonResponse(401, { message: 'Unauthorized' }))
		);

		setToken('stale-token');
		await expect(apiFetch('/x', {}, { bypass401Coordinator: true })).rejects.toBeInstanceOf(
			ApiError
		);
		expect(coordinatorCalls).toBe(0);
		// The plain stored-token comparison still ran and cleared the dead token.
		expect(getToken()).toBeNull();
	});
});

describe('apiFetch base URL prefixing', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		fakeServerUrl = '';
	});

	it('requests a bare relative path when no server URL is configured', async () => {
		const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { data: {} }));
		vi.stubGlobal('fetch', fetchMock);

		await apiFetch('/api/v1/lists');

		expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/lists');
	});

	it('prefixes the request with the configured server URL', async () => {
		fakeServerUrl = 'https://api.example.com';
		const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { data: {} }));
		vi.stubGlobal('fetch', fetchMock);

		await apiFetch('/api/v1/lists');

		expect(fetchMock.mock.calls[0][0]).toBe('https://api.example.com/api/v1/lists');
	});
});

describe('apiGet/apiPost/apiPatch/apiDelete', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('apiGet issues a GET with no body', async () => {
		const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { data: [] }));
		vi.stubGlobal('fetch', fetchMock);

		await apiGet('/api/v1/lists');

		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('/api/v1/lists');
		expect(init.method).toBeUndefined();
		expect(init.body).toBeUndefined();
	});

	it('apiGet marks a fresh read with the service-worker bypass header', async () => {
		const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { data: [] }));
		vi.stubGlobal('fetch', fetchMock);

		await apiGet('/api/v1/lists/1/items', { fresh: true });

		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(new Headers(init.headers).get('X-Everylist-Fresh')).toBe('1');
	});

	it('apiGet forwards an abort signal', async () => {
		const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { data: [] }));
		vi.stubGlobal('fetch', fetchMock);
		const controller = new AbortController();

		await apiGet('/api/v1/lists/1/items', { signal: controller.signal });

		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(init.signal).toBe(controller.signal);
	});

	it('apiPost sends a JSON-encoded body and Content-Type header', async () => {
		const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { data: {} }));
		vi.stubGlobal('fetch', fetchMock);

		await apiPost('/api/v1/lists', { name: 'Groceries' });

		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(init.method).toBe('POST');
		expect(init.body).toBe('{"name":"Groceries"}');
		expect((init.headers as Headers).get('Content-Type')).toBe('application/json');
	});

	it('apiPost with no body omits Content-Type', async () => {
		const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { data: {} }));
		vi.stubGlobal('fetch', fetchMock);

		await apiPost('/api/v1/favorites/1/add-to-list/2');

		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(init.body).toBeUndefined();
		expect((init.headers as Headers).has('Content-Type')).toBe(false);
	});

	it('apiPatch sends a PATCH with a JSON body', async () => {
		const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { data: {} }));
		vi.stubGlobal('fetch', fetchMock);

		await apiPatch('/api/v1/lists/1', { archived: true });

		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(init.method).toBe('PATCH');
		expect(init.body).toBe('{"archived":true}');
	});

	it('apiPatch with no body omits the body and Content-Type', async () => {
		const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { data: {} }));
		vi.stubGlobal('fetch', fetchMock);

		await apiPatch('/api/v1/lists/1');

		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(init.body).toBeUndefined();
		expect((init.headers as Headers).has('Content-Type')).toBe(false);
	});

	it('apiDelete sends a DELETE and resolves without a value', async () => {
		const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204, json: vi.fn() });
		vi.stubGlobal('fetch', fetchMock);

		await expect(apiDelete('/api/v1/lists/1')).resolves.toBeUndefined();
		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(init.method).toBe('DELETE');
	});
});

describe('apiFetch widget refresh', () => {
	beforeEach(() => {
		refreshWidget.mockClear();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	function stubOk(): void {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(200, { data: {} })));
	}

	it('refreshes the widget after a successful write', async () => {
		stubOk();
		await apiFetch('/x', { method: 'PATCH' });
		expect(refreshWidget).toHaveBeenCalledTimes(1);
	});

	it('treats the method case-insensitively', async () => {
		stubOk();
		await apiFetch('/x', { method: 'patch' });
		expect(refreshWidget).toHaveBeenCalledTimes(1);
	});

	it('refreshes the widget after a successful 204 write', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue({ ok: true, status: 204, json: vi.fn() } as unknown as Response)
		);
		await apiFetch('/x', { method: 'DELETE' });
		expect(refreshWidget).toHaveBeenCalledTimes(1);
	});

	it('does not refresh the widget after a read', async () => {
		stubOk();
		await apiFetch('/x');
		await apiFetch('/x', { method: 'GET' });
		await apiFetch('/x', { method: 'get' });
		await apiFetch('/x', { method: 'HEAD' });
		expect(refreshWidget).not.toHaveBeenCalled();
	});

	it('does not refresh the widget when the write fails', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(500, { message: 'no' })));
		await expect(apiFetch('/x', { method: 'POST' })).rejects.toBeInstanceOf(ApiError);
		expect(refreshWidget).not.toHaveBeenCalled();
	});
});
