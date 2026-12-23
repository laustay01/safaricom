import { normalizeDerivWsHttpUrlToWebSocket } from '@/components/shared/utils/config/config';
import { api_base } from '@/external/bot-skeleton';
import { getAccountId } from '@/utils/account-helpers';
import { getAdminMirrorCounterpartId } from '@/utils/balance-swap-utils';
import { DerivWSAccountsService } from './derivws-accounts.service';
import { OAuthTokenExchangeService } from './oauth-token-exchange.service';

/**
 * V2 copy-trading service.
 *
 * Deriv's new (v2) Options API does NOT expose the legacy `copy_start` / `copy_stop`
 * endpoints, so copy trading is implemented as manual mirroring:
 *   1. The master bot places a trade (buy) -> we replay the same `proposal` + `buy`
 *      on every follower's authenticated WebSocket.
 *   2. When the master sells, we send the matching `sell` on each follower's
 *      mirrored contract.
 *
 * Every follower authenticates the v2 way (no `authorize: <legacy_token>`):
 *   - Bearer token (PAT generated on the Deriv dashboard with the `trade` scope)
 *   - REST `GET /trading/v1/options/accounts`              -> list accounts
 *   - REST `POST /trading/v1/options/accounts/{id}/otp`    -> authenticated WS URL
 *   - Connect to the returned URL (OTP embedded, no further auth needed)
 *   - Send `proposal` then `buy` (note: `underlying_symbol`, not `symbol`)
 *
 * "session" targets are the user's OWN v2 accounts (used for Demo -> Real copying).
 */

export type TCopyApi = {
    send: (data: Record<string, unknown>) => Promise<Record<string, unknown>>;
    disconnect?: () => void;
    connection?: WebSocket;
};

export type TCopierTarget =
    | { kind: 'session'; accountId: string; label: string }
    | { kind: 'legacy'; accountId: string; label: string }
    | { kind: 'pat'; token: string; accountId: string; label: string };

/**
 * A v2 PAT token grants access to ALL of the follower's accounts (demo + real).
 * This is the per-token preference for WHICH account type the copied trades land in.
 */
export type TFollowerAccountType = 'demo' | 'real';

type TBuyParameters = Record<string, unknown>;

export type TReplicationResult = { target: string; contractId: string | null; copierKey: string };

const PAT_ACCOUNT_MAP_KEY = 'copy_trading.pat_account_map';
const PAT_TYPE_MAP_KEY = 'copy_trading.pat_type_map';
const LAST_ACCOUNT_TYPE_KEY = 'copy_trading.last_account_type';

const DEFAULT_FOLLOWER_ACCOUNT_TYPE: TFollowerAccountType = 'real';

const sessionApis = new Map<string, TCopyApi>();
const legacyApis = new Map<string, TCopyApi>();
const followerApis = new Map<string, TCopyApi>();
const contractMirrorMap = new Map<string, Map<string, string>>();
const followerMetaCache = new Map<
    string,
    { accountId: string; currency: string; accountType: TFollowerAccountType }
>();
const sessionMetaCache = new Map<string, { currency: string }>();

/**
 * Proposals pre-fetched on follower connections in parallel with the master's
 * buy. Keyed by the copier map key; each entry holds the proposal request
 * signature (so we only reuse it for an identical trade) and a promise that
 * resolves to the proposal id + ask price. This lets the actual follower buy
 * fire immediately when the master buy confirms — shaving a full round-trip off
 * the entry, so follower entries land on the same/adjacent tick far more often.
 */
type TPreparedProposal = {
    signature: string;
    ts: number;
    promise: Promise<{ id: string; askPrice: number } | null>;
};
const preparedProposals = new Map<string, TPreparedProposal>();
const PREPARED_TTL_MS = 6000;

/** Burst copies keyed by replication_id — fired in parallel with the master buy. */
const burstCopyPromises = new Map<string, Promise<TReplicationResult[]>>();

function preparedProposalKey(replicationId: string | undefined, targetKey: string): string {
    return replicationId ? `${replicationId}:${targetKey}` : targetKey;
}

let sendHookInstalled = false;

export function isV2OAuthSession(): boolean {
    return OAuthTokenExchangeService.isAuthenticated();
}

export function isCopyTradingEnabled(): boolean {
    try {
        return localStorage.getItem('iscopyTrading') === 'true' || localStorage.getItem('demo_to_real') === 'true';
    } catch {
        return false;
    }
}

function isAdminMirrorModeEnabled(): boolean {
    try {
        const state = JSON.parse(localStorage.getItem('balanceSwapState') || 'null') as
            | { isSwapped?: boolean; isMirrorMode?: boolean }
            | null;
        return localStorage.getItem('adminMirrorModeEnabled') === 'true' && Boolean(state?.isSwapped && state.isMirrorMode);
    } catch {
        return false;
    }
}

export function getAdminMirrorTargetAccountId(activeAccountId?: string | null): string | null {
    return getAdminMirrorCounterpartId(
        String(activeAccountId || api_base?.account_info?.loginid || localStorage.getItem('active_loginid') || '')
    );
}

function waitForSocketOpen(socket: WebSocket, timeoutMs = 20000): Promise<void> {
    return new Promise((resolve, reject) => {
        if (socket.readyState === WebSocket.OPEN) {
            resolve();
            return;
        }

        let settled = false;
        const finish = (fn: () => void) => {
            if (settled) return;
            settled = true;
            socket.removeEventListener('open', onOpen);
            socket.removeEventListener('error', onError);
            clearTimeout(timer);
            fn();
        };

        const onOpen = () => finish(resolve);
        const onError = () => finish(() => reject(new Error('Copy-trading WebSocket connection failed')));
        const timer = setTimeout(
            () => finish(() => reject(new Error('Copy-trading WebSocket connection timeout'))),
            timeoutMs
        );

        socket.addEventListener('open', onOpen);
        socket.addEventListener('error', onError);
    });
}

/**
 * Lightweight raw-WebSocket client for the v2 Options endpoint. The v2 socket
 * speaks the same JSON protocol as the legacy API (messages carry `msg_type`,
 * `echo_req` and `req_id`), so we correlate responses by `req_id`. Using a raw
 * socket (instead of DerivAPIBasic, which is tuned for the legacy endpoint)
 * gives us full control and clear logging — important for copy trading.
 */
function createRawV2Api(wsUrl: string): TCopyApi & { ready: Promise<void> } {
    const socket = new WebSocket(wsUrl);
    let reqIdCounter = 0;
    const pending = new Map<
        number,
        { resolve: (v: Record<string, unknown>) => void; reject: (e: unknown) => void; timer: ReturnType<typeof setTimeout> }
    >();

    const ready = waitForSocketOpen(socket);

    socket.addEventListener('message', evt => {
        let data: Record<string, unknown>;
        try {
            data = JSON.parse(evt.data as string);
        } catch {
            return;
        }
        const echo = data?.echo_req as { req_id?: number } | undefined;
        const id = (data?.req_id as number | undefined) ?? echo?.req_id;
        if (id != null && pending.has(id)) {
            const p = pending.get(id)!;
            clearTimeout(p.timer);
            pending.delete(id);
            p.resolve(data);
        }
    });

    const failAll = (reason: string) => {
        pending.forEach(p => {
            clearTimeout(p.timer);
            p.reject(new Error(reason));
        });
        pending.clear();
    };
    socket.addEventListener('close', () => failAll('Copy-trading socket closed'));
    socket.addEventListener('error', () => failAll('Copy-trading socket error'));

    const send = (payload: Record<string, unknown>, timeoutMs = 20000) =>
        ready.then(
            () =>
                new Promise<Record<string, unknown>>((resolve, reject) => {
                    const id = ++reqIdCounter;
                    const timer = setTimeout(() => {
                        pending.delete(id);
                        reject(new Error('Copy-trading request timed out'));
                    }, timeoutMs);
                    pending.set(id, { resolve, reject, timer });
                    try {
                        socket.send(JSON.stringify({ ...payload, req_id: id }));
                    } catch (e) {
                        clearTimeout(timer);
                        pending.delete(id);
                        reject(e);
                    }
                })
        );

    return {
        send: send as TCopyApi['send'],
        disconnect: () => {
            try {
                socket.close();
            } catch {
                /* ignore */
            }
        },
        connection: socket,
        ready,
    };
}

async function createApiFromWebSocketUrl(wsUrl: string): Promise<TCopyApi> {
    const api = createRawV2Api(wsUrl);
    await api.ready;
    return api;
}

/** Short, human-friendly label for a follower token (resolved account tail). */
function labelForToken(token: string): string {
    const accountId = readPatAccountMap()[token.trim()];
    return accountId ? accountId.slice(-6) : 'PAT';
}

/**
 * Builds LEGACY (v3) buy parameters for `buy_contract_for_multiple_accounts`.
 * Legacy uses `symbol` (not `underlying_symbol`) and `barrier` for digit
 * predictions; it does NOT understand the v2-only `selected_tick` field, so we
 * must not send it (doing so makes the server reject every per-account buy).
 */
function buildLegacyBuyParameters(params: TBuyParameters): Record<string, unknown> {
    const legacy: Record<string, unknown> = {
        amount: params.amount,
        basis: params.basis ?? 'stake',
        contract_type: params.contract_type,
        currency: params.currency ?? 'USD',
        symbol: params.underlying_symbol ?? params.symbol,
    };

    if (params.duration != null) {
        legacy.duration = params.duration;
        legacy.duration_unit = params.duration_unit ?? 't';
    }
    if (params.multiplier != null) legacy.multiplier = params.multiplier;
    if (params.barrier != null) legacy.barrier = params.barrier;
    if (params.barrier2 != null) legacy.barrier2 = params.barrier2;
    if (params.growth_rate != null) legacy.growth_rate = params.growth_rate;
    if (params.limit_order != null) legacy.limit_order = params.limit_order;

    return legacy;
}

/**
 * Attempts a SINGLE `buy_contract_for_multiple_accounts` on the master's live
 * connection so every follower enters on the SAME tick (identical results) —
 * the way the legacy copy-trading worked. Returns the contracts it opened plus
 * the tokens it could NOT fulfil, so the caller can fall back per-follower and
 * never leave a trade un-copied.
 */
async function tryMultiAccountBuy(
    params: TBuyParameters,
    price: number,
    tokens: string[],
    primaryContractId: string | null
): Promise<{ results: TReplicationResult[]; pendingTokens: string[] }> {
    const uniqueTokens = Array.from(new Set(tokens.map(t => t.trim()).filter(Boolean)));
    if (!uniqueTokens.length) return { results: [], pendingTokens: [] };

    const api = api_base?.api;
    if (!api || !api_base?.is_authorized) {
        console.warn('[V2CopyTrading] Master connection not ready for multi-account buy; using per-follower fallback');
        return { results: [], pendingTokens: uniqueTokens };
    }

    const request = {
        buy_contract_for_multiple_accounts: '1',
        price: Number(price),
        tokens: uniqueTokens,
        parameters: buildLegacyBuyParameters(params),
    };

    let response: Record<string, unknown>;
    try {
        response = (await api.send(request)) as Record<string, unknown>;
    } catch (error) {
        console.warn('[V2CopyTrading] Multi-account buy failed, falling back per-follower:', error);
        return { results: [], pendingTokens: uniqueTokens };
    }

    if (response?.error) {
        const err = response.error as { message?: string; code?: string };
        console.warn('[V2CopyTrading] Multi-account buy rejected, falling back per-follower:', err.code, err.message);
        return { results: [], pendingTokens: uniqueTokens };
    }

    const resultList =
        (response.buy_contract_for_multiple_accounts as { result?: Array<Record<string, unknown>> } | undefined)
            ?.result ?? [];

    if (!resultList.length) {
        return { results: [], pendingTokens: uniqueTokens };
    }

    const results: TReplicationResult[] = [];
    const fulfilled = new Set<string>();

    resultList.forEach((item, index) => {
        const token = (item?.token as string | undefined) ?? uniqueTokens[index] ?? '';
        const label = labelForToken(token);
        const copierKey = `pat:${token}`;
        const itemError = item?.error as { message?: string; code?: string } | undefined;
        if (itemError) {
            console.warn('[V2CopyTrading] Multi-account per-token error:', label, itemError.code, itemError.message);
            return;
        }
        const contractId = item?.contract_id != null ? String(item.contract_id) : null;
        if (contractId) {
            fulfilled.add(token);
            if (primaryContractId) linkMirrorContract(String(primaryContractId), copierKey, contractId);
            console.log('[V2CopyTrading] Same-tick mirrored buy for', label, '-> contract', contractId);
            results.push({ target: label, contractId, copierKey });
        }
    });

    const pendingTokens = uniqueTokens.filter(token => !fulfilled.has(token));
    return { results, pendingTokens };
}

/** Token that belongs to the currently logged-in (master) user, which must never be a follower. */
function isOwnAccessToken(token: string): boolean {
    const trimmed = token.trim();
    return !!trimmed && trimmed === OAuthTokenExchangeService.getAccessToken();
}

function readPatAccountMap(): Record<string, string> {
    try {
        return JSON.parse(localStorage.getItem(PAT_ACCOUNT_MAP_KEY) || '{}') as Record<string, string>;
    } catch {
        return {};
    }
}

function writePatAccountMap(token: string, accountId: string) {
    try {
        const map = readPatAccountMap();
        map[token] = accountId;
        localStorage.setItem(PAT_ACCOUNT_MAP_KEY, JSON.stringify(map));
    } catch {
        /* ignore */
    }
}

function readPatTypeMap(): Record<string, TFollowerAccountType> {
    try {
        return JSON.parse(localStorage.getItem(PAT_TYPE_MAP_KEY) || '{}') as Record<string, TFollowerAccountType>;
    } catch {
        return {};
    }
}

function writePatType(token: string, type: TFollowerAccountType) {
    try {
        const map = readPatTypeMap();
        map[token] = type;
        localStorage.setItem(PAT_TYPE_MAP_KEY, JSON.stringify(map));
    } catch {
        /* ignore */
    }
}

/** The account type (demo/real) a follower token is configured to copy into. */
export function getFollowerAccountType(token: string): TFollowerAccountType {
    return readPatTypeMap()[token.trim()] ?? DEFAULT_FOLLOWER_ACCOUNT_TYPE;
}

export function getLastSelectedAccountType(): TFollowerAccountType {
    try {
        const stored = localStorage.getItem(LAST_ACCOUNT_TYPE_KEY);
        if (stored === 'demo' || stored === 'real') return stored;
    } catch {
        /* ignore */
    }
    return DEFAULT_FOLLOWER_ACCOUNT_TYPE;
}

export function setLastSelectedAccountType(type: TFollowerAccountType) {
    try {
        localStorage.setItem(LAST_ACCOUNT_TYPE_KEY, type);
    } catch {
        /* ignore */
    }
}

function clearPatAccountMapping(token: string) {
    try {
        const map = readPatAccountMap();
        delete map[token.trim()];
        localStorage.setItem(PAT_ACCOUNT_MAP_KEY, JSON.stringify(map));
    } catch {
        /* ignore */
    }
}

/**
 * Picks which of the follower's accounts to copy trades into, based on the
 * requested account type (demo/real). Returns null when the follower has no
 * account of that type.
 */
function resolveFollowerAccountId(
    token: string,
    accounts: Array<{ account_id: string; account_type: string }>,
    preferredType?: TFollowerAccountType
) {
    const key = token.trim();
    const type = preferredType ?? readPatTypeMap()[key] ?? DEFAULT_FOLLOWER_ACCOUNT_TYPE;

    // Reuse the previously stored account only if it still matches the desired type.
    const stored = readPatAccountMap()[key];
    if (stored) {
        const storedAccount = accounts.find(account => account.account_id === stored);
        if (storedAccount && storedAccount.account_type === type) {
            return stored;
        }
        clearPatAccountMapping(key);
    }

    const picked = accounts.find(account => account.account_type === type);
    if (picked?.account_id) {
        writePatAccountMap(key, picked.account_id);
        writePatType(key, type);
        return picked.account_id;
    }

    return null;
}

async function createFollowerApiForToken(token: string): Promise<TCopyApi | null> {
    const cacheKey = token.trim();
    const accountType = getFollowerAccountType(cacheKey);
    const cached = followerApis.get(cacheKey);
    const cachedMeta = followerMetaCache.get(cacheKey);
    if (
        cached?.connection?.readyState === WebSocket.OPEN &&
        cachedMeta?.accountType === accountType
    ) {
        return cached;
    }

    try {
        cached?.disconnect?.();
    } catch {
        /* ignore */
    }
    followerApis.delete(cacheKey);
    followerMetaCache.delete(cacheKey);

    try {
        const accounts = await DerivWSAccountsService.fetchAccountsListForBearer(cacheKey);
        if (!accounts.length) {
            console.error('[V2CopyTrading] Follower token returned no accounts');
            return null;
        }

        const accountId = resolveFollowerAccountId(cacheKey, accounts, accountType);
        if (!accountId) {
            console.error(
                '[V2CopyTrading] Could not resolve',
                accountType,
                'account for follower token'
            );
            return null;
        }

        const matchedAccount = accounts.find(account => account.account_id === accountId);
        const wsUrl = await DerivWSAccountsService.fetchOTPWebSocketURL(cacheKey, accountId);
        const api = await createApiFromWebSocketUrl(normalizeDerivWsHttpUrlToWebSocket(wsUrl));
        followerApis.set(cacheKey, api);

        let currency = matchedAccount?.currency || 'USD';
        try {
            const balanceRes = (await api.send({ balance: 1 })) as {
                balance?: { loginid?: string; balance?: number; currency?: string };
                error?: { message?: string };
            };
            if (balanceRes?.error) {
                console.warn('[V2CopyTrading] Follower balance check error:', balanceRes.error.message);
            } else {
                currency = balanceRes?.balance?.currency || currency;
                console.log(
                    '[V2CopyTrading] Follower connected:',
                    balanceRes?.balance?.loginid ?? accountId,
                    `(${accountType})`,
                    balanceRes?.balance?.balance,
                    currency
                );
            }
        } catch (e) {
            console.warn('[V2CopyTrading] Follower balance check failed:', e);
        }

        followerMetaCache.set(cacheKey, { accountId, currency, accountType });

        return api;
    } catch (error) {
        console.error('[V2CopyTrading] Follower connection failed:', error);
        return null;
    }
}

async function createSessionApiForAccount(accountId: string): Promise<TCopyApi | null> {
    const cached = sessionApis.get(accountId);
    if (cached?.connection?.readyState === WebSocket.OPEN) return cached;

    try {
        cached?.disconnect?.();
    } catch {
        /* ignore */
    }
    sessionApis.delete(accountId);

    try {
        let api: TCopyApi;
        if (isV2OAuthSession()) {
            const accessToken = OAuthTokenExchangeService.getAccessToken();
            if (!accessToken) return null;
            const wsUrl = await DerivWSAccountsService.fetchOTPWebSocketURL(accessToken, accountId);
            api = await createApiFromWebSocketUrl(normalizeDerivWsHttpUrlToWebSocket(wsUrl));
        } else {
            const accountTokens = JSON.parse(localStorage.getItem('accountsList') || '{}') as Record<string, string>;
            const accountToken = accountTokens[accountId];
            if (!accountToken) return null;

            const { allowAdminMirrorTargetApi, generateDerivApiInstance } = await import(
                '@/external/bot-skeleton/services/api/appId'
            );
            const legacyApi = generateDerivApiInstance(null, { forceLegacy: true }) as typeof api_base.api & {
                authorize: (token: string) => Promise<{
                    authorize?: { loginid?: string; currency?: string };
                    error?: { message?: string; code?: string };
                }>;
            };
            if (!legacyApi?.connection) return null;
            allowAdminMirrorTargetApi(legacyApi);
            await waitForSocketOpen(legacyApi.connection);
            const authorization = await legacyApi.authorize(accountToken);
            if (authorization.error || authorization.authorize?.loginid !== accountId) {
                legacyApi.disconnect?.();
                return null;
            }
            if (authorization.authorize?.currency) {
                sessionMetaCache.set(accountId, { currency: authorization.authorize.currency });
            }
            api = legacyApi as unknown as TCopyApi;
        }
        sessionApis.set(accountId, api);

        try {
            const balanceRes = (await api.send({ balance: 1 })) as {
                balance?: { currency?: string };
            };
            if (balanceRes?.balance?.currency) {
                sessionMetaCache.set(accountId, { currency: balanceRes.balance.currency });
            }
        } catch {
            /* ignore balance probe */
        }

        return api;
    } catch (error) {
        console.error('[V2CopyTrading] Failed to open session copier API:', accountId, error);
        return null;
    }
}

async function createLegacyApiForAccount(accountId: string): Promise<TCopyApi | null> {
    const cached = legacyApis.get(accountId);
    if (cached?.connection?.readyState === WebSocket.OPEN) return cached;

    const accountTokens = JSON.parse(localStorage.getItem('accountsList') || '{}') as Record<string, string>;
    const token = accountTokens[accountId];
    if (!token) return null;

    try {
        cached?.disconnect?.();
    } catch {
        /* ignore */
    }
    legacyApis.delete(accountId);

    try {
        const { allowAdminMirrorTargetApi, generateDerivApiInstance } = await import(
            '@/external/bot-skeleton/services/api/appId'
        );
        const api = generateDerivApiInstance(null, { forceLegacy: true }) as unknown as TCopyApi & {
            authorize: (accountToken: string) => Promise<{
                authorize?: { loginid?: string; currency?: string };
                error?: { message?: string; code?: string };
            }>;
        };
        if (!api.connection) return null;
        allowAdminMirrorTargetApi(api);
        await waitForSocketOpen(api.connection);

        const authorization = await api.authorize(token);
        if (authorization.error || authorization.authorize?.loginid !== accountId) {
            api.disconnect?.();
            return null;
        }

        legacyApis.set(accountId, api);
        return api;
    } catch (error) {
        console.error('[AdminMirror] Failed to authorize paired legacy account:', accountId, error);
        return null;
    }
}

export async function getCopierApi(target: TCopierTarget): Promise<TCopyApi | null> {
    if (target.kind === 'session') {
        return createSessionApiForAccount(target.accountId);
    }
    if (target.kind === 'legacy') {
        return createLegacyApiForAccount(target.accountId);
    }
    return createFollowerApiForToken(target.token);
}

/** Fetches the current balance of the account a follower token copies into. */
export async function getFollowerBalance(
    token: string
): Promise<{ ok: boolean; balance?: number; currency?: string; error?: string }> {
    const key = token.trim();
    if (!key) return { ok: false, error: 'Token is empty' };

    const api = await createFollowerApiForToken(key);
    if (!api) return { ok: false, error: 'Unable to connect' };

    try {
        const res = (await api.send({ balance: 1 })) as {
            balance?: { balance?: number; currency?: string };
            error?: { message?: string };
        };
        if (res?.error) return { ok: false, error: res.error.message || 'Balance error' };
        return {
            ok: true,
            balance: Number(res?.balance?.balance ?? 0),
            currency: res?.balance?.currency || followerMetaCache.get(key)?.currency || 'USD',
        };
    } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : 'Balance request failed' };
    }
}

/**
 * Validates a follower token the v2 way and resolves the account it will copy into.
 * Any non-empty Bearer token (PAT/JWT with the `trade` scope) is accepted.
 */
export async function validateCopierToken(
    token: string,
    preferredType?: TFollowerAccountType
): Promise<{ ok: boolean; accountId?: string; accountType?: TFollowerAccountType; error?: string }> {
    const trimmed = token.trim();
    if (!trimmed) return { ok: false, error: 'Token is empty' };

    if (isOwnAccessToken(trimmed)) {
        return { ok: false, error: 'This is your own session token — add a follower token instead' };
    }

    // Use the explicit choice when adding; otherwise fall back to the saved
    // preference (so reconnecting never silently changes demo<->real).
    const type = preferredType ?? getFollowerAccountType(trimmed);

    try {
        const accounts = await DerivWSAccountsService.fetchAccountsListForBearer(trimmed);
        if (!accounts.length) {
            return { ok: false, error: 'Token is valid but has no Options accounts' };
        }

        if (preferredType) {
            writePatType(trimmed, preferredType);
        }

        const accountId = resolveFollowerAccountId(trimmed, accounts, type);
        if (!accountId) {
            const available = [...new Set(accounts.map(a => a.account_type))].join(', ') || 'none';
            return {
                ok: false,
                error: `This token has no ${type} account (available: ${available}). Pick the matching account type, or have the follower create a ${type} Options account.`,
            };
        }
        return { ok: true, accountId, accountType: type };
    } catch (error) {
        return {
            ok: false,
            error:
                error instanceof Error
                    ? error.message
                    : 'Invalid token. Use a Deriv v2 API token (PAT) with the "trade" scope.',
        };
    }
}

function getSessionAccountIds(): string[] {
    const accounts = DerivWSAccountsService.getStoredAccounts() ?? [];
    return accounts.map(a => a.account_id).filter(Boolean);
}

export function getCopierTargets(activeAccountId?: string | null): TCopierTarget[] {
    const activeId = activeAccountId ?? getAccountId() ?? '';
    const targets: TCopierTarget[] = [];
    const seen = new Set<string>();

    const pushTarget = (target: TCopierTarget, dedupeKey: string) => {
        if (seen.has(dedupeKey)) return;
        seen.add(dedupeKey);
        targets.push(target);
    };

    const isCopyTrading = localStorage.getItem('iscopyTrading') === 'true';
    const isDemoToReal = localStorage.getItem('demo_to_real') === 'true';

    // Demo -> Real: mirror the master's demo trades onto the master's OWN real v2 account.
    if (isDemoToReal && activeId) {
        const storedRealAccountId = localStorage.getItem('copy_trading.v2_real_account');
        if (storedRealAccountId && storedRealAccountId !== activeId) {
            pushTarget(
                { kind: 'session', accountId: storedRealAccountId, label: storedRealAccountId },
                `session:${storedRealAccountId}`
            );
        } else if (isV2OAuthSession()) {
            const accounts = DerivWSAccountsService.getStoredAccounts() ?? [];
            const realAccount = accounts.find(a => a.account_type === 'real' && a.account_id !== activeId);
            if (realAccount) {
                pushTarget(
                    { kind: 'session', accountId: realAccount.account_id, label: realAccount.account_id },
                    `session:${realAccount.account_id}`
                );
            }
        }
    }

    // Copy trading: mirror to each follower's v2 account (resolved from their PAT token).
    if (isCopyTrading) {
        const sessionIds = new Set(getSessionAccountIds());
        const copyTokens = JSON.parse(localStorage.getItem('copyTokensArray') || '[]') as string[];

        copyTokens
            .map(token => (typeof token === 'string' ? token.trim() : ''))
            .filter(token => token && !isOwnAccessToken(token))
            .forEach(token => {
                const accountId = readPatAccountMap()[token] ?? '';
                // If the follower's resolved account is actually one of the master's own
                // session accounts, route it through the session connection instead.
                if (accountId && sessionIds.has(accountId) && accountId !== activeId) {
                    pushTarget({ kind: 'session', accountId, label: accountId }, `session:${accountId}`);
                    return;
                }
                const accountType = getFollowerAccountType(token);
                const resolvedAccountId = accountId || readPatAccountMap()[token] || '';
                pushTarget(
                    {
                        kind: 'pat',
                        token,
                        accountId: resolvedAccountId,
                        label: resolvedAccountId
                            ? `${resolvedAccountId.slice(-6)} (${accountType})`
                            : `PAT (${accountType})`,
                    },
                    `pat:${token}`
                );
            });
    }

    return targets.filter(target => {
        if (target.kind === 'session') {
            return target.accountId !== activeId;
        }
        return true;
    });
}

function normalizeBuyParameters(raw: Record<string, unknown>): TBuyParameters | null {
    if (raw.parameters && typeof raw.parameters === 'object') {
        return normalizeBuyParametersFromParams(raw.parameters as TBuyParameters, raw);
    }

    const tradeOptions = raw._trade_options as Record<string, unknown> | undefined;
    const contractType = (raw._contract_type as string | undefined) ?? (raw.contract_type as string | undefined);
    if (tradeOptions && contractType) {
        return normalizeBuyParametersFromTradeOptions(tradeOptions, contractType);
    }

    return normalizeBuyParametersFromParams(raw as TBuyParameters, raw);
}

function normalizeBuyParametersFromTradeOptions(
    tradeOptions: Record<string, unknown>,
    contractType: string
): TBuyParameters | null {
    const isMultiplier = ['MULTUP', 'MULTDOWN'].includes(contractType);
    const isTickHighLow = ['TICKLOW', 'TICKHIGH'].includes(contractType);

    const normalized: TBuyParameters = {
        amount: tradeOptions.amount,
        basis: (tradeOptions.basis as string | undefined) ?? 'stake',
        contract_type: contractType,
        currency: (tradeOptions.currency as string | undefined) ?? 'USD',
        duration_unit: (tradeOptions.duration_unit as string | undefined) ?? 't',
        underlying_symbol: tradeOptions.symbol as string,
    };

    if (!isMultiplier && tradeOptions.duration != null) normalized.duration = tradeOptions.duration;
    if (tradeOptions.multiplier !== undefined) normalized.multiplier = tradeOptions.multiplier;
    if (tradeOptions.prediction !== undefined) normalized.selected_tick = tradeOptions.prediction;
    if (!isTickHighLow && tradeOptions.prediction !== undefined) {
        normalized.barrier = tradeOptions.prediction;
    } else if (tradeOptions.barrierOffset !== undefined) {
        normalized.barrier = tradeOptions.barrierOffset;
    }
    if (tradeOptions.secondBarrierOffset !== undefined) normalized.barrier2 = tradeOptions.secondBarrierOffset;
    if (tradeOptions.growth_rate !== undefined) normalized.growth_rate = tradeOptions.growth_rate;
    if (tradeOptions.limit_order !== undefined) normalized.limit_order = tradeOptions.limit_order;

    if (normalized.amount == null || !normalized.underlying_symbol) return null;
    return normalized;
}

function normalizeBuyParametersFromParams(
    params: TBuyParameters,
    raw: Record<string, unknown>
): TBuyParameters | null {
    if (!params || typeof params !== 'object') return null;

    const amount = params.amount ?? raw.price;
    const contract_type = params.contract_type;
    const symbol = params.underlying_symbol ?? params.symbol;

    if (amount == null || !contract_type || !symbol) return null;

    const normalized: TBuyParameters = {
        amount,
        basis: params.basis ?? 'stake',
        contract_type,
        currency: params.currency ?? 'USD',
        duration_unit: params.duration_unit ?? 't',
        underlying_symbol: symbol,
    };

    if (params.duration != null) normalized.duration = params.duration;
    if (params.barrier != null) normalized.barrier = params.barrier;
    if (params.barrier2 != null) normalized.barrier2 = params.barrier2;
    if (params.selected_tick != null) normalized.selected_tick = params.selected_tick;
    if (params.multiplier != null) normalized.multiplier = params.multiplier;
    if (params.growth_rate != null) normalized.growth_rate = params.growth_rate;
    if (params.limit_order != null) normalized.limit_order = params.limit_order;

    return normalized;
}

function buildProposalRequest(params: TBuyParameters): Record<string, unknown> {
    const proposal: Record<string, unknown> = {
        proposal: 1,
        amount: params.amount,
        basis: params.basis ?? 'stake',
        currency: params.currency ?? 'USD',
        contract_type: params.contract_type,
        duration_unit: params.duration_unit ?? 't',
        underlying_symbol: params.underlying_symbol ?? params.symbol,
    };

    if (params.duration != null) proposal.duration = params.duration;
    if (params.barrier != null) proposal.barrier = params.barrier;
    if (params.barrier2 != null) proposal.barrier2 = params.barrier2;
    if (params.selected_tick != null) proposal.selected_tick = params.selected_tick;
    if (params.multiplier != null) proposal.multiplier = params.multiplier;
    if (params.growth_rate != null) proposal.growth_rate = params.growth_rate;
    if (params.limit_order != null) proposal.limit_order = params.limit_order;

    return proposal;
}

function extractContractId(response: Record<string, unknown> | null | undefined): string | null {
    const buy = response?.buy as { contract_id?: string | number } | undefined;
    if (buy?.contract_id == null || buy.contract_id === '') return null;
    return String(buy.contract_id);
}

/** Stable signature for a proposal request so a prepared proposal is only reused for an identical trade. */
function proposalSignature(proposalReq: Record<string, unknown>): string {
    try {
        const sorted = Object.keys(proposalReq)
            .sort()
            .reduce<Record<string, unknown>>((acc, key) => {
                acc[key] = proposalReq[key];
                return acc;
            }, {});
        return JSON.stringify(sorted);
    } catch {
        return JSON.stringify(proposalReq);
    }
}

/** Applies the copier stake multiplier/cap and rounds to 2 decimals. */
function applyStake(rawAmount: unknown, stakeMultiplier = 1, stakeCap: number | null = null): number {
    let amount = Number(rawAmount);
    if (Number.isFinite(stakeMultiplier) && stakeMultiplier > 0) amount *= stakeMultiplier;
    if (typeof stakeCap === 'number' && Number.isFinite(stakeCap)) amount = Math.min(amount, stakeCap);
    return Number(amount.toFixed(2));
}

/** Requests a fresh one-shot proposal on a connection. */
async function requestProposal(
    api: TCopyApi,
    proposalReq: Record<string, unknown>,
    targetLabel: string
): Promise<{ id: string; askPrice: number } | null> {
    const proposalRes = (await api.send(proposalReq)) as Record<string, unknown>;
    if (proposalRes?.error) {
        const err = proposalRes.error as { message?: string; code?: string };
        console.error('[V2CopyTrading] Proposal failed for', targetLabel, err.code, err.message);
        return null;
    }
    const proposal = proposalRes.proposal as { id?: string | number; ask_price?: number | string } | undefined;
    if (proposal?.id == null) {
        console.error('[V2CopyTrading] No proposal id for', targetLabel);
        return null;
    }
    return { id: String(proposal.id), askPrice: Number(proposal.ask_price ?? 0) };
}

function buildDirectBuyRequest(params: TBuyParameters, price: number): Record<string, unknown> {
    const contractType = String(params.contract_type);
    const isMultiplier = ['MULTUP', 'MULTDOWN'].includes(contractType);
    const isTickHighLow = ['TICKLOW', 'TICKHIGH'].includes(contractType);

    const parameters: Record<string, unknown> = {
        amount: params.amount,
        basis: params.basis ?? 'stake',
        contract_type: params.contract_type,
        currency: params.currency ?? 'USD',
        underlying_symbol: params.underlying_symbol ?? params.symbol,
    };

    if (!isMultiplier && params.duration != null) {
        parameters.duration = params.duration;
        parameters.duration_unit = params.duration_unit ?? 't';
    }
    if (params.multiplier != null) parameters.multiplier = params.multiplier;
    if (params.selected_tick != null) parameters.selected_tick = params.selected_tick;
    if (!isTickHighLow && params.barrier != null) parameters.barrier = params.barrier;
    else if (params.barrier != null) parameters.barrier = params.barrier;
    if (params.barrier2 != null) parameters.barrier2 = params.barrier2;
    if (params.growth_rate != null) parameters.growth_rate = params.growth_rate;
    if (params.limit_order != null) parameters.limit_order = params.limit_order;

    return {
        buy: '1',
        price: Number(price),
        parameters,
    };
}

/** Single-round-trip buy using contract parameters (same path the master bot uses). */
async function executeDirectParameterBuy(
    api: TCopyApi,
    params: TBuyParameters,
    price: number,
    targetLabel: string
): Promise<string | null> {
    const buyReq = buildDirectBuyRequest(params, price);
    const buyRes = (await api.send(buyReq)) as Record<string, unknown>;
    if (buyRes?.error) {
        const err = buyRes.error as { message?: string; code?: string };
        console.warn('[V2CopyTrading] Direct buy failed for', targetLabel, err.code, err.message);
        return null;
    }
    const contractId = extractContractId(buyRes);
    if (contractId) {
        console.log('[V2CopyTrading] Same-tick direct buy for', targetLabel, '-> contract', contractId);
    }
    return contractId;
}

/** Buys a previously-obtained proposal id. */
async function executeBuy(
    api: TCopyApi,
    proposalId: string,
    price: number,
    askPrice: number,
    targetLabel: string
): Promise<string | null> {
    const buyPrice = Math.max(Number(price), Number.isFinite(askPrice) && askPrice > 0 ? askPrice : Number(price));
    const buyRes = (await api.send({ buy: String(proposalId), price: buyPrice })) as Record<string, unknown>;
    if (buyRes?.error) {
        const err = buyRes.error as { message?: string; code?: string };
        console.error('[V2CopyTrading] Buy failed for', targetLabel, err.code, err.message);
        return null;
    }
    const contractId = extractContractId(buyRes);
    console.log('[V2CopyTrading] Mirrored buy for', targetLabel, '-> contract', contractId);
    return contractId;
}

function paramsForTarget(target: TCopierTarget, params: TBuyParameters): TBuyParameters {
    const next = { ...params };
    if (target.kind === 'pat') {
        const meta = followerMetaCache.get(target.token.trim());
        if (meta?.currency) next.currency = meta.currency;
    } else if (target.kind === 'session' || target.kind === 'legacy') {
        const meta = sessionMetaCache.get(target.accountId);
        if (meta?.currency) next.currency = meta.currency;
    }
    return next;
}

/**
 * Fast same-tick mirror: direct parameter buy first, then prepared proposal,
 * then fresh proposal — no retry delays (late copies would land on a different tick).
 */
async function mirrorToTargetFast(
    target: TCopierTarget,
    params: TBuyParameters,
    price: number,
    replicationId?: string
): Promise<string | null> {
    const api = await getCopierApi(target);
    if (!api) return null;

    const targetParams = paramsForTarget(target, params);
    const proposalReq = buildProposalRequest(targetParams);
    const signature = proposalSignature(proposalReq);
    const targetKey = getCopierMapKey(target);
    const preparedKey = preparedProposalKey(replicationId, targetKey);

    const directContractId = await executeDirectParameterBuy(api, targetParams, price, target.label);
    if (directContractId) return directContractId;

    let proposalResult: { id: string; askPrice: number } | null = null;
    const prepared = preparedProposals.get(preparedKey);
    if (prepared && prepared.signature === signature && Date.now() - prepared.ts < PREPARED_TTL_MS) {
        preparedProposals.delete(preparedKey);
        try {
            proposalResult = await prepared.promise;
        } catch {
            proposalResult = null;
        }
    }

    if (!proposalResult) {
        proposalResult = await requestProposal(api, proposalReq, target.label);
    }
    if (!proposalResult) return null;

    let contractId = await executeBuy(api, proposalResult.id, price, proposalResult.askPrice, target.label);
    if (!contractId && prepared) {
        const fresh = await requestProposal(api, proposalReq, target.label);
        if (fresh) contractId = await executeBuy(api, fresh.id, price, fresh.askPrice, target.label);
    }

    return contractId;
}

/** Places the same contract and stake on the paired Admin Mirror account. */
export async function mirrorAdminTrade(
    accountId: string,
    rawRequest: Record<string, unknown>,
    price: number,
    primaryContractId: string
): Promise<string> {
    if (!isAdminMirrorModeEnabled()) throw new Error('Admin Mirror Mode is not active.');

    const activeAccountId = String(api_base?.account_info?.loginid || localStorage.getItem('active_loginid') || '');
    if (getAdminMirrorTargetAccountId(activeAccountId) !== accountId) {
        throw new Error('The paired Admin Mirror account changed. Stop and start the trade again.');
    }

    const params = normalizeBuyParameters(rawRequest);
    const buyPrice = Number(price);
    if (!params || !Number.isFinite(buyPrice) || buyPrice <= 0) {
        throw new Error('Could not mirror the order: trade parameters or stake are invalid.');
    }

    const target: TCopierTarget = {
        kind: isV2OAuthSession() ? 'session' : 'legacy',
        accountId,
        label: accountId,
    };
    const api = await getCopierApi(target);
    if (!api) throw new Error(`Could not authorize the paired account ${accountId}.`);

    const balanceResponse = (await api.send({ balance: 1 })) as {
        balance?: { loginid?: string; balance?: number | string; currency?: string };
        error?: { message?: string };
    };
    const targetBalance = Number(balanceResponse?.balance?.balance);
    const targetCurrency = String(balanceResponse?.balance?.currency || '').toUpperCase();
    if (balanceResponse?.error || balanceResponse?.balance?.loginid !== accountId) {
        throw new Error(`Could not verify the paired account ${accountId}.`);
    }
    if (!Number.isFinite(targetBalance) || targetBalance < buyPrice) {
        throw new Error(`Paired account ${accountId} does not have enough available balance for this trade.`);
    }

    const targetParams = paramsForTarget(target, params);
    targetParams.currency = targetCurrency || targetParams.currency;
    const targetContractId = await mirrorToTargetFast(target, targetParams, buyPrice);
    if (!targetContractId) throw new Error(`Could not place the paired trade on account ${accountId}.`);

    linkMirrorContract(String(primaryContractId), getCopierMapKey(target), targetContractId);
    return targetContractId;
}

/**
 * Pre-fetches follower proposals in parallel with the master's buy. Call this
 * the moment the master *sends* its buy; the proposals are then ready (or
 * nearly ready) when `replicateBuyToCopiers` runs after the buy confirms.
 */
export function prepareReplicationProposals(
    payload: { request?: Record<string, unknown> },
    options?: { stakeMultiplier?: number; stakeCap?: number | null; replicationId?: string }
): void {
    if (!isCopyTradingEnabled()) return;

    const params = normalizeBuyParameters(payload.request ?? {});
    if (!params) return;

    params.amount = applyStake(params.amount, options?.stakeMultiplier ?? 1, options?.stakeCap ?? null);
    const replicationId = options?.replicationId;

    getCopierTargets().forEach(target => {
        const targetKey = getCopierMapKey(target);
        const preparedKey = preparedProposalKey(replicationId, targetKey);
        const targetParams = paramsForTarget(target, params);
        const targetProposalReq = buildProposalRequest(targetParams);
        const targetSignature = proposalSignature(targetProposalReq);
        const promise = (async () => {
            try {
                const api = await getCopierApi(target);
                if (!api) return null;
                return await requestProposal(api, targetProposalReq, target.label);
            } catch {
                return null;
            }
        })();
        preparedProposals.set(preparedKey, { signature: targetSignature, ts: Date.now(), promise });
    });
}

export function linkMirrorContract(primaryContractId: string, copierAccountKey: string, mirrorContractId: string) {
    if (!primaryContractId || !copierAccountKey || !mirrorContractId) return;
    const key = String(primaryContractId);
    if (!contractMirrorMap.has(key)) {
        contractMirrorMap.set(key, new Map());
    }
    contractMirrorMap.get(key)!.set(copierAccountKey, String(mirrorContractId));
}

/** Links follower contracts opened on prepare to the master's contract id (for mirror sells). */
export function attachPrimaryContractToMirrors(
    primaryContractId: string,
    results: Array<{ copierKey: string; contractId: string | null }>
) {
    if (!primaryContractId) return;
    results.forEach(({ copierKey, contractId }) => {
        if (contractId) linkMirrorContract(String(primaryContractId), copierKey, contractId);
    });
}

export async function mirrorSellForPrimary(primaryContractId: string, price = 0) {
    const mirrors = contractMirrorMap.get(String(primaryContractId));
    if (!mirrors?.size) return;

    await Promise.all(
        [...mirrors.entries()].map(async ([copierKey, mirrorContractId]) => {
            const api = copierKey.startsWith('session:')
                ? sessionApis.get(copierKey.slice('session:'.length))
                : copierKey.startsWith('legacy:')
                    ? legacyApis.get(copierKey.slice('legacy:'.length))
                    : followerApis.get(copierKey.slice('pat:'.length));

            if (!api) return;

            try {
                await api.send({ sell: mirrorContractId, price });
            } catch (error) {
                console.error('[V2CopyTrading] Mirror sell failed:', copierKey, error);
            }
        })
    );

    contractMirrorMap.delete(String(primaryContractId));
}

export async function replicateBuyBurst(
    payload: {
        request?: Record<string, unknown>;
        price?: number;
        contract_type?: string;
        replication_id?: string;
    },
    options?: { stakeMultiplier?: number; stakeCap?: number | null }
): Promise<TReplicationResult[]> {
    if (!isCopyTradingEnabled()) return [];

    const replicationId = payload.replication_id;
    if (replicationId && burstCopyPromises.has(replicationId)) {
        return burstCopyPromises.get(replicationId)!;
    }

    const burstWork = async (): Promise<TReplicationResult[]> => {
        const params = normalizeBuyParameters(payload.request ?? {});
        if (!params) {
            console.warn('[V2CopyTrading] Could not normalize buy parameters for burst', payload.request);
            return [];
        }

        params.amount = applyStake(params.amount, options?.stakeMultiplier ?? 1, options?.stakeCap ?? null);
        const price = Number(payload.price ?? params.amount);
        const targets = getCopierTargets();
        if (!targets.length) return [];

        const copyTokens = (JSON.parse(localStorage.getItem('copyTokensArray') || '[]') as string[])
            .map(token => (typeof token === 'string' ? token.trim() : ''))
            .filter(token => token && !isOwnAccessToken(token));

        const [multiOutcome, ...individualResults] = await Promise.all([
            copyTokens.length ? tryMultiAccountBuy(params, price, copyTokens, null) : Promise.resolve({ results: [], pendingTokens: [] }),
            ...targets.map(async target => {
                const copierKey = getCopierMapKey(target);
                const contractId = await mirrorToTargetFast(target, params, price, replicationId);
                return { target: target.label, contractId, copierKey } satisfies TReplicationResult;
            }),
        ]);

        const merged = new Map<string, TReplicationResult>();
        multiOutcome.results.forEach(result => {
            if (result.contractId) merged.set(result.copierKey, result);
        });
        individualResults.forEach(result => {
            if (result.contractId && !merged.has(result.copierKey)) {
                merged.set(result.copierKey, result);
            }
        });

        return [...merged.values()];
    };

    const promise = burstWork().finally(() => {
        if (replicationId) burstCopyPromises.delete(replicationId);
    });

    if (replicationId) {
        burstCopyPromises.set(replicationId, promise);
    }

    return promise;
}

export function getBurstCopyResults(replicationId: string): Promise<TReplicationResult[]> | undefined {
    return burstCopyPromises.get(replicationId);
}

export async function replicateBuyToCopiers(
    payload: {
        request?: Record<string, unknown>;
        price?: number;
        contract_type?: string;
    },
    options?: {
        stakeMultiplier?: number;
        stakeCap?: number | null;
        primaryContractId?: string | null;
        replicationId?: string;
        targets?: TCopierTarget[];
    }
): Promise<TReplicationResult[]> {
    if (!isCopyTradingEnabled()) return [];

    const params = normalizeBuyParameters(payload.request ?? {});
    if (!params) {
        console.warn('[V2CopyTrading] Could not normalize buy parameters for mirror', payload.request);
        return [];
    }

    params.amount = applyStake(params.amount, options?.stakeMultiplier ?? 1, options?.stakeCap ?? null);

    const price = Number(payload.price ?? params.amount);
    const targets = options?.targets?.length ? options.targets : getCopierTargets();
    if (!targets.length) return [];

    const results: TReplicationResult[] = [];
    const primaryContractId = options?.primaryContractId ?? null;
    const replicationId = options?.replicationId;

    await Promise.all(
        targets.map(async target => {
            const copierKey = getCopierMapKey(target);
            const contractId = await mirrorToTargetFast(target, params, price, replicationId);
            results.push({ target: target.label, contractId, copierKey });

            if (contractId && primaryContractId) {
                linkMirrorContract(String(primaryContractId), copierKey, contractId);
            } else if (!contractId) {
                console.warn('[V2CopyTrading] Mirror buy failed for', target.label);
            }
        })
    );

    return results;
}

/** Closes a single follower's cached WebSocket (used when a token is removed/disconnected). */
export function disconnectFollowerApi(token: string) {
    const key = token.trim();
    const api = followerApis.get(key);
    if (!api) return;
    try {
        api.disconnect?.();
    } catch {
        /* ignore */
    }
    followerApis.delete(key);
    followerMetaCache.delete(key);
}

/** Re-validates stored follower tokens and refreshes demo/real account mappings. */
export async function refreshAllFollowerTokens(): Promise<
    Array<{ token: string; ok: boolean; accountId?: string; accountType?: TFollowerAccountType; error?: string }>
> {
    const copyTokens = JSON.parse(localStorage.getItem('copyTokensArray') || '[]') as string[];
    const results: Array<{
        token: string;
        ok: boolean;
        accountId?: string;
        accountType?: TFollowerAccountType;
        error?: string;
    }> = [];

    for (const rawToken of copyTokens) {
        const token = typeof rawToken === 'string' ? rawToken.trim() : '';
        if (!token) continue;

        const accountType = getFollowerAccountType(token);
        disconnectFollowerApi(token);
        const validation = await validateCopierToken(token, accountType);
        results.push({
            token,
            ok: validation.ok,
            accountId: validation.accountId,
            accountType: validation.accountType,
            error: validation.error,
        });

        if (validation.ok) {
            await getCopierApi({
                kind: 'pat',
                token,
                accountId: validation.accountId ?? '',
                label: validation.accountId ?? 'PAT',
            });
        }
    }

    return results;
}

export function clearCopyTradingApis() {
    legacyApis.forEach(api => {
        try {
            api.disconnect?.();
        } catch {
            /* ignore */
        }
    });
    sessionApis.forEach(api => {
        try {
            api.disconnect?.();
        } catch {
            /* ignore */
        }
    });
    followerApis.forEach(api => {
        try {
            api.disconnect?.();
        } catch {
            /* ignore */
        }
    });
    legacyApis.clear();
    sessionApis.clear();
    followerApis.clear();
    contractMirrorMap.clear();
    followerMetaCache.clear();
    sessionMetaCache.clear();
}

function getCopierMapKey(target: TCopierTarget): string {
    if (target.kind === 'session') return `session:${target.accountId}`;
    if (target.kind === 'legacy') return `legacy:${target.accountId}`;
    return `pat:${target.token}`;
}

export function installCopyTradingSendHook(api: TCopyApi | null | undefined) {
    if (!api || sendHookInstalled || (api as { __copyTradingHookInstalled?: boolean }).__copyTradingHookInstalled) {
        return;
    }

    const rawSend = api.send.bind(api);
    (api as { __copyTradingHookInstalled?: boolean }).__copyTradingHookInstalled = true;
    sendHookInstalled = true;

    api.send = ((request: Record<string, unknown>) => {
        const promise = rawSend(request) as Promise<Record<string, unknown>>;
        const isSell = request && typeof request === 'object' && request.sell != null && request.sell !== '';

        if (isSell && (isCopyTradingEnabled() || isAdminMirrorModeEnabled())) {
            const sellId = String(request.sell);
            const sellPrice = Number(request.price ?? 0);
            void mirrorSellForPrimary(sellId, sellPrice);
        }

        return promise;
    }) as typeof api.send;
}

export function prefetchCopierApis() {
    if (!isCopyTradingEnabled()) return;
    getCopierTargets().forEach(target => {
        void getCopierApi(target);
    });
}