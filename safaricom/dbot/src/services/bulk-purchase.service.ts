/**
 * Bulk purchase via Deriv V2 REST:
 *   POST https://api.derivws.com/trading/v1/options/contracts/bulk-purchase/{real|demo}
 *
 * The same token/account pair is repeated N times; the API documents that duplicate
 * pairs result in repeated purchases. Up to 100 entries per request; larger counts are chunked.
 *
 * Every outcome is classified so the caller never double-buys:
 *   - transactions: entries the server answered (each one either bought or failed on its own)
 *   - notSent:      the server rejected the request before buying anything (4xx) -> safe to retry elsewhere
 *   - uncertain:    timeout / network drop / 5xx -> MAY have been bought; must be reconciled, never retried blindly
 *
 * The PAT is never logged and never sent anywhere except api.derivws.com.
 */

const BASE_URL = 'https://api.derivws.com';
const PATH = '/trading/v1/options/contracts/bulk-purchase';
export const BULK_MAX_PER_REQUEST = 100;
const REQUEST_TIMEOUT_MS = 20000;
const PROBE_TIMEOUT_MS = 8000;

export type AccountType = 'real' | 'demo';

export type BulkTx = {
    account_id: string;
    contract_id?: number;
    buy_price?: number;
    transaction_id?: number;
    error?: { code?: string; message?: string };
};

export type BulkOutcome = {
    transactions: BulkTx[];
    notSent: number;
    uncertain: number;
    error?: string;
};

const fetchWithTimeout = async (url: string, init: RequestInit, timeoutMs: number) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...init, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
};

const headersFor = (appId: string) => ({
    'Deriv-App-ID': appId,
    'Content-Type': 'application/json',
});

/** Reads app_id from the existing WebSocket URL so no extra config is needed. */
export const getAppIdFromConnection = (url?: string): string | null => {
    try {
        return url ? new URL(url).searchParams.get('app_id') : null;
    } catch {
        return null;
    }
};

const probeCache = new Map<string, Promise<boolean>>();

/**
 * Checks the browser can reach the endpoint (CORS, network) WITHOUT buying anything:
 * an empty accounts list is always rejected with a 400 validation error.
 * Only a positive result is cached, so a transient failure is retried next time.
 */
export const isBulkEndpointReachable = (appId: string, accountType: AccountType): Promise<boolean> => {
    const key = `${appId}:${accountType}`;
    const cached = probeCache.get(key);
    if (cached) return cached;

    const probe = (async () => {
        try {
            const res = await fetchWithTimeout(
                `${BASE_URL}${PATH}/${accountType}`,
                {
                    method: 'POST',
                    headers: headersFor(appId),
                    body: JSON.stringify({ contract_parameters: {}, accounts: [] }),
                },
                PROBE_TIMEOUT_MS
            );
            return res.status < 500;
        } catch {
            return false;
        }
    })();

    probeCache.set(key, probe);
    void probe.then(ok => {
        if (!ok) probeCache.delete(key);
    });
    return probe;
};

export async function bulkPurchase(opts: {
    appId: string;
    accountType: AccountType;
    token: string;
    accountId: string;
    contractParameters: Record<string, unknown>;
    count: number;
}): Promise<BulkOutcome> {
    const { appId, accountType, token, accountId, contractParameters, count } = opts;
    const outcome: BulkOutcome = { transactions: [], notSent: 0, uncertain: 0 };

    let sent = 0;
    while (sent < count) {
        const n = Math.min(BULK_MAX_PER_REQUEST, count - sent);

        let res: Response;
        try {
            res = await fetchWithTimeout(
                `${BASE_URL}${PATH}/${accountType}`,
                {
                    method: 'POST',
                    headers: headersFor(appId),
                    body: JSON.stringify({
                        contract_parameters: contractParameters,
                        accounts: Array.from({ length: n }, () => ({ token, account_id: accountId })),
                    }),
                },
                REQUEST_TIMEOUT_MS
            );
        } catch {
            // The request may have reached the server before the connection dropped.
            outcome.uncertain += n;
            outcome.notSent += count - sent - n;
            outcome.error = 'Connection to the bulk endpoint was interrupted.';
            return outcome;
        }

        const json = (await res.json().catch(() => null)) as {
            data?: { transactions?: BulkTx[] };
            errors?: Array<{ message?: string }>;
        } | null;

        if (res.ok) {
            const txs = Array.isArray(json?.data?.transactions) ? json!.data!.transactions! : [];
            outcome.transactions.push(...txs);
            // Fewer results than entries sent: the missing ones are unknown, not failed.
            if (txs.length < n) outcome.uncertain += n - txs.length;
            sent += n;
            continue;
        }

        const message = json?.errors?.[0]?.message || `Bulk purchase failed (HTTP ${res.status})`;
        outcome.error = message;

        if (res.status >= 400 && res.status < 500) {
            // Rejected before purchase (bad PAT, validation, rate limit). Later chunks would fail the same way.
            outcome.notSent += count - sent;
        } else {
            // 5xx: upstream failed somewhere in the pipeline; this chunk may be partly bought.
            outcome.uncertain += n;
            outcome.notSent += count - sent - n;
        }
        return outcome;
    }

    return outcome;
}