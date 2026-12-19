import { ApiError, apiGet } from './client';

/** Options shared by cache-backed read fetchers. `fresh` marks a reconciliation read: it must be
 * answered by the server and must never fall back to Dexie (or, via the request header, to the
 * service worker cache). Initial paint/revisit reads omit it and keep the offline fallback. */
export interface ReadOptions {
	fresh?: boolean;
}

/** GET a JSON resource, adding the fresh-read marker only for reconciliation reads. Keeping the
 * non-fresh call shape identical (`apiGet(path)`) preserves the normal service-worker/runtime
 * cache path and every existing fetcher contract. */
export function readJson<T>(path: string, options: ReadOptions): Promise<T> {
	return options.fresh ? apiGet<T>(path, { fresh: true }) : apiGet<T>(path);
}

/**
 * Runs `request`; on a genuine network failure (anything other than an `ApiError` — that means
 * the server actually responded, e.g. 401/403/404, and must never be masked by stale cached data,
 * since a real 403 can mean the user was just removed from this list and `apiFetch` already calls
 * `clearToken()` on a 401) calls `fallback` instead. `sync-engine.ts`'s `offlineCreate`/
 * `offlineMutate` already draw this same `instanceof ApiError` distinction for the write path —
 * this mirrors it for reads. `fallback` returning `undefined` means "nothing cached at all," and
 * rethrows the original error; a collection-shaped fallback should return `[]` for "cached but
 * empty," never `undefined`, since that's a legitimate result, not a signal to rethrow.
 */
export async function withCacheFallback<T>(
	request: () => Promise<T>,
	fallback: () => Promise<T | undefined>,
	options: ReadOptions = {}
): Promise<T> {
	try {
		return await request();
	} catch (err) {
		// A fresh reconciliation read only succeeds on a real server response — cached data would
		// look like a successful catch-up and silently leave the screen stale.
		if (options.fresh || err instanceof ApiError) throw err;
		const cached = await fallback();
		if (cached === undefined) throw err;
		return cached;
	}
}
