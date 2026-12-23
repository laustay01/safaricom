import Cookies from 'js-cookie';
import CommonStore from '@/stores/common-store';
import { TAuthData } from '@/types/api-types';
import { clearAuthData } from '@/utils/auth-utils';
import { authDebugLog } from '@/utils/auth-debug';
import { observer as globalObserver } from '../../utils/observer';
import { doUntilDone, socket_state } from '../tradeEngine/utils/helpers';
import {
    CONNECTION_STATUS,
    setAccountList,
    setAuthData,
    setConnectionStatus,
    setIsAuthorized,
    setIsAuthorizing,
} from './observables/connection-status-stream';
import ApiHelpers from './api-helpers';
import {
    generateDerivApiInstance,
    getCurrentConnectionAppId,
    hasAppIdChanged,
    isV2TradingSession,
    V2GetActiveClientId,
    V2GetActiveToken,
} from './appId';
import { getAppId } from '@/components/shared';
import chart_api from './chart-api';
import { installCopyTradingSendHook, prefetchCopierApis } from '@/services/v2-copy-trading.service';

type CurrentSubscription = {
    id: string;
    unsubscribe: () => void;
};

type SubscriptionPromise = Promise<{
    subscription: CurrentSubscription;
}>;

type TApiBaseApi = {
    connection: {
        readyState: keyof typeof socket_state;
        addEventListener: (event: string, callback: () => void) => void;
        removeEventListener: (event: string, callback: () => void) => void;
    };
    send: (data: unknown) => void;
    disconnect: () => void;
    authorize: (token: string) => Promise<{ authorize: TAuthData; error: unknown }>;
    balance: () => Promise<{ balance?: any; error?: any }>;
    getSelfExclusion: () => Promise<unknown>;
    onMessage: () => {
        subscribe: (callback: (message: unknown) => void) => {
            unsubscribe: () => void;
        };
    };
} & ReturnType<typeof generateDerivApiInstance>;

/** On /callback with a code: the app is mid-way through exchanging it for a new login. */
const isOAuthCallbackPending = () => {
    try {
        return window.location.pathname === '/callback' && new URLSearchParams(window.location.search).has('code');
    } catch {
        return false;
    }
};

class APIBase {
    api: TApiBaseApi | null = null;
    token: string = '';
    account_id: string = '';
    pip_sizes = {};
    account_info = {};
    is_running = false;
    subscriptions: CurrentSubscription[] = [];
    time_interval: ReturnType<typeof setInterval> | null = null;
    has_active_symbols = false;
    is_stopping = false;
    active_symbols = [];
    current_auth_subscriptions: SubscriptionPromise[] = [];
    is_authorized = false;
    active_symbols_promise: Promise<void> | null = null;
    common_store: CommonStore | undefined;
    landing_company: string | null = null;

    // V2-only state for graceful reconnects (legacy is unaffected).
    private v2_close_debounce_timer: ReturnType<typeof setTimeout> | null = null;
    private v2_session_dead = false;
    private static readonly V2_CLOSE_GRACE_MS = 3000;

    // Reconnects back off (with jitter) so an unreachable server isn't hammered, and the counter
    // resets once a connection is authorized. Offline browsers wait for the 'online' event.
    private static readonly RECONNECT_DELAYS_MS = [0, 1000, 2000, 4000, 8000, 15000];
    // A socket stuck in CONNECTING (no open, no close) is abandoned after this long
    private static readonly CONNECT_TIMEOUT_MS = 8000;
    private reconnect_attempts = 0;
    private reconnect_timer: ReturnType<typeof setTimeout> | null = null;
    private connect_timer: ReturnType<typeof setTimeout> | null = null;
    // Bumped for every new socket, so a reconnect scheduled for an old socket can tell it was replaced
    private socket_generation = 0;
    // One init at a time; calls made meanwhile are queued (forced if any caller asked) and run next
    private init_in_flight: Promise<void> | null = null;
    private init_pending_force: boolean | null = null;
    // Renews the OAuth access token shortly before it expires, so reconnects never start from a dead one
    private token_refresh_timer: ReturnType<typeof setTimeout> | null = null;
    // Set during a run when the restore hit something temporary (network, 5xx); the run then
    // schedules a backed-off retry, since an open public socket would otherwise never trigger one
    private restore_needs_retry = false;
    // Fresh OTP sockets refused in a row; past the limit the session is treated as dead
    private v2_unauthorized_streak = 0;
    private static readonly V2_UNAUTHORIZED_LIMIT = 3;

    // Session restore: retry transient balance/authorize failures instead of looking logged out.
    private static readonly AUTH_RETRY_DELAYS_MS = [1000, 2500];
    // Later retries keep going with growing gaps until the session is authorized or really gone
    private static readonly AUTH_LATE_RETRY_DELAYS_MS = [5000, 10000, 20000, 30000, 60000];
    // Server answers that mean the session is really gone; retrying them only hides a real logout.
    private static readonly AUTH_FATAL_CODES = ['InvalidToken', 'AuthorizationRequired', 'InvalidAppID', 'DisabledClient'];
    private auth_late_retries = 0;
    private auth_retry_timer: ReturnType<typeof setTimeout> | null = null;

    // Heartbeat: a socket can die without a close event (Wi-Fi switch, laptop sleep, mobile
    // network change). Any incoming message proves it's alive; after HEARTBEAT_IDLE_MS of silence
    // we ping, and no answer within the timeout means it's dead — detected in about 2s. The
    // timeout grows with the measured round trip so slow networks don't reconnect in a loop.
    private static readonly HEARTBEAT_CHECK_MS = 250;
    private static readonly HEARTBEAT_IDLE_MS = 750;
    private static readonly HEARTBEAT_MIN_TIMEOUT_MS = 1000;
    private static readonly HEARTBEAT_MAX_TIMEOUT_MS = 8000;
    // A check arriving this late means the page was frozen rather than the socket being silent
    private static readonly HEARTBEAT_STALL_MS = 600;
    private heartbeat_timer: ReturnType<typeof setInterval> | null = null;
    private last_check_at = 0;
    private last_message_at = 0;
    private ping_sent_at = 0;
    private ping_rtt_ms = 0;

    // Bound once so removeEventListener can actually detach them from an old socket.
    private readonly bound_onsocketopen = () => this.onsocketopen();
    private readonly bound_onsocketclose = () => this.onsocketclose();
    private readonly bound_onsocketmessage = () => {
        this.last_message_at = Date.now();
    };

    private static isTransientAuthError(error: any) {
        const code = error?.code ?? error?.error?.code;
        return !APIBase.AUTH_FATAL_CODES.includes(code);
    }

    private static wait(ms: number) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    /** api.balance() with short retries for network blips / timeouts. Fatal auth errors return at once. */
    private async balanceWithRetry() {
        let last: any = null;
        for (let attempt = 0; attempt <= APIBase.AUTH_RETRY_DELAYS_MS.length; attempt++) {
            try {
                const res = await this.api!.balance();
                if (!res?.error) return res;
                last = res;
                if (!APIBase.isTransientAuthError(res.error)) return res;
            } catch (e) {
                last = { error: e };
                if (!APIBase.isTransientAuthError(e)) return last;
            }
            const delay = APIBase.AUTH_RETRY_DELAYS_MS[attempt];
            if (delay === undefined || this.api?.connection?.readyState !== 1) break;
            authDebugLog('v2_balance_retry', { attempt: attempt + 1 });
            await APIBase.wait(delay);
        }
        return last;
    }

    /**
     * The session still exists but authorizing failed for a transient reason. Try again a
     * little later (bounded), so a brief outage doesn't leave the user looking logged out.
     */
    private scheduleLateAuthRetry(error: unknown) {
        if (!APIBase.isTransientAuthError(error)) return;
        if (this.auth_retry_timer) return;
        const delays = APIBase.AUTH_LATE_RETRY_DELAYS_MS;
        const delay = delays[Math.min(this.auth_late_retries, delays.length - 1)];
        this.auth_late_retries += 1;
        authDebugLog('auth_late_retry_scheduled', { attempt: this.auth_late_retries, delay });
        this.auth_retry_timer = setTimeout(() => {
            this.auth_retry_timer = null;
            if (this.is_authorized) return;
            if (!V2GetActiveToken() && !isV2TradingSession()) return; // logged out meanwhile
            if (this.api?.connection?.readyState === 1) {
                this.authorizeAndSubscribe();
            } else {
                this.scheduleReconnect('late_auth_retry', true);
            }
        }, delay);
    }

    /** True while the current socket is opening or open (a dead-but-open socket is caught by the heartbeat). */
    private isSocketAlive() {
        const state = this.api?.connection?.readyState;
        return state === 0 || state === 1;
    }

    /**
     * Single entry point for automatic reconnects. Waits per the backoff (0s when `immediate`),
     * skips if a newer socket has come up meanwhile, and never runs alongside another init.
     */
    private scheduleReconnect(reason: string, immediate = false) {
        if (this.reconnect_timer) {
            if (!immediate) return;
            clearTimeout(this.reconnect_timer);
            this.reconnect_timer = null;
        }
        // No network: the 'online' event starts the reconnect when it's back
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            authDebugLog('reconnect_deferred_offline', { reason });
            return;
        }
        const delays = APIBase.RECONNECT_DELAYS_MS;
        const base = immediate ? 0 : delays[Math.min(this.reconnect_attempts, delays.length - 1)];
        const delay = base ? Math.round(base + Math.random() * base * 0.3) : 0;
        this.reconnect_attempts += 1;
        const generation = this.socket_generation;
        authDebugLog('reconnect_scheduled', { reason, delay, attempt: this.reconnect_attempts });

        this.reconnect_timer = setTimeout(() => {
            this.reconnect_timer = null;
            const run = () => {
                // A newer socket came up meanwhile (account switch, another reconnect): nothing to do
                if (this.socket_generation !== generation && this.isSocketAlive()) return;
                console.log(`[WEBSOCKET] Reconnecting (${reason}).`);
                this.init(true);
            };
            if (this.init_in_flight) this.init_in_flight.then(run, run);
            else run();
        }, delay);
    }

    private armConnectTimeout() {
        this.clearConnectTimeout();
        const generation = this.socket_generation;
        this.connect_timer = setTimeout(() => {
            this.connect_timer = null;
            if (this.socket_generation !== generation || this.api?.connection?.readyState !== 0) return;
            console.warn('[WEBSOCKET] Connection did not open in time, retrying.');
            authDebugLog('connect_timeout');
            this.scheduleReconnect('connect_timeout', true);
        }, APIBase.CONNECT_TIMEOUT_MS);
    }

    private clearConnectTimeout() {
        if (this.connect_timer) clearTimeout(this.connect_timer);
        this.connect_timer = null;
    }

    /** A connection is fully working again: reset the backoff and retry counters. */
    private onConnectionRecovered() {
        this.reconnect_attempts = 0;
        this.auth_late_retries = 0;
        this.v2_unauthorized_streak = 0;
        void import('@/utils/silent-relogin').then(({ clearSessionExpired }) => clearSessionExpired());
        if (this.auth_retry_timer) {
            clearTimeout(this.auth_retry_timer);
            this.auth_retry_timer = null;
        }
    }

    /** Renew the OAuth access token a few minutes before it expires (jittered so tabs don't collide). */
    private async scheduleTokenRefresh() {
        if (this.token_refresh_timer) clearTimeout(this.token_refresh_timer);
        this.token_refresh_timer = null;
        const { OAuthTokenExchangeService } = await import('@/services/oauth-token-exchange.service');
        const auth = OAuthTokenExchangeService.getAuthInfo();
        if (!auth?.expires_at || !auth.refresh_token) return;
        const lead_ms = 5 * 60_000 + Math.random() * 60_000;
        const delay = Math.max(30_000, auth.expires_at - Date.now() - lead_ms);
        const scheduled_token = auth.access_token;
        this.token_refresh_timer = setTimeout(async () => {
            this.token_refresh_timer = null;
            if (this.v2_session_dead) return;
            try {
                // Passing the token we scheduled from lets another tab's newer token be reused
                const refreshed = await OAuthTokenExchangeService.refreshAccessToken(scheduled_token);
                authDebugLog('token_refreshed_early', { ok: !!refreshed });
                if (!refreshed) return; // rejected: the next reconnect will surface the logout
            } catch (error) {
                authDebugLog('token_refresh_early_failed', { error: (error as Error)?.message });
            }
            this.scheduleTokenRefresh();
        }, delay);
    }

    unsubscribeAllSubscriptions = () => {
        this.current_auth_subscriptions?.forEach(subscription_promise => {
            subscription_promise.then(({ subscription }) => {
                if (subscription?.id) {
                    this.api?.send({
                        forget: subscription.id,
                    });
                }
            });
        });
        this.current_auth_subscriptions = [];
    };

    onsocketopen() {
        // Cancel any pending "looks-disconnected" UI flip from a recent close — the new socket beat the timer.
        if (this.v2_close_debounce_timer) {
            clearTimeout(this.v2_close_debounce_timer);
            this.v2_close_debounce_timer = null;
        }
        this.clearConnectTimeout();
        setConnectionStatus(CONNECTION_STATUS.OPENED);
        this.startHeartbeat();
        // Logged-out sockets have nothing to authorize, so being open is full recovery for them
        if (!V2GetActiveToken() && !isV2TradingSession()) this.onConnectionRecovered();
    }

    private startHeartbeat() {
        this.stopHeartbeat();
        this.last_message_at = Date.now();
        this.last_check_at = Date.now();
        this.heartbeat_timer = setInterval(this.checkHeartbeat, APIBase.HEARTBEAT_CHECK_MS);
    }

    private stopHeartbeat() {
        if (this.heartbeat_timer) clearInterval(this.heartbeat_timer);
        this.heartbeat_timer = null;
        this.ping_sent_at = 0;
    }

    private checkHeartbeat = () => {
        const api = this.api;
        // A socket that isn't open is handled by the close event / reconnect path
        if (!api || api.connection.readyState !== 1) return;
        const now = Date.now();
        // This tick ran far later than scheduled: the page was frozen (heavy work, a throttled
        // background tab, a sleeping device). Replies that arrived meanwhile are still queued
        // behind this timer, so judging now would wrongly call a live socket dead.
        const stalled = now - this.last_check_at > APIBase.HEARTBEAT_STALL_MS;
        this.last_check_at = now;

        if (this.ping_sent_at) {
            // Anything received after the ping proves the socket is alive
            if (this.last_message_at >= this.ping_sent_at) {
                this.ping_sent_at = 0;
                return;
            }
            if (stalled) {
                // Restart the pending ping's clock so the freeze isn't counted against the socket
                this.ping_sent_at = now;
                return;
            }
            const timeout = Math.min(
                APIBase.HEARTBEAT_MAX_TIMEOUT_MS,
                Math.max(APIBase.HEARTBEAT_MIN_TIMEOUT_MS, this.ping_rtt_ms * 3)
            );
            if (now - this.ping_sent_at > timeout) this.onHeartbeatTimeout(now - this.ping_sent_at);
            return;
        }

        if (now - this.last_message_at < APIBase.HEARTBEAT_IDLE_MS) return;
        const sent_at = now;
        this.ping_sent_at = sent_at;
        Promise.resolve((api.send as (data: unknown) => unknown)({ ping: 1 }))
            .then(() => {
                const rtt = Date.now() - sent_at;
                // Smoothed round trip, so one slow reply doesn't swing the timeout
                this.ping_rtt_ms = this.ping_rtt_ms ? this.ping_rtt_ms * 0.8 + rtt * 0.2 : rtt;
            })
            .catch(() => {
                // An error reply still means the socket answered; the message listener saw it
            });
    };

    private onHeartbeatTimeout(waited_ms: number) {
        console.warn(`[WEBSOCKET] No reply for ${waited_ms}ms — connection is dead, reconnecting.`);
        authDebugLog('heartbeat_timeout', { waited_ms });
        this.stopHeartbeat();
        if (this.v2_close_debounce_timer) {
            clearTimeout(this.v2_close_debounce_timer);
            this.v2_close_debounce_timer = null;
        }
        setConnectionStatus(CONNECTION_STATUS.CLOSED);
        this.scheduleReconnect('heartbeat_timeout', true);
    }

    /** The browser lost the network: show it at once rather than waiting for the socket to time out. */
    private onBrowserOffline = () => {
        this.stopHeartbeat();
        setConnectionStatus(CONNECTION_STATUS.CLOSED);
    };

    /**
     * Back online, or the tab/device woke up: the old socket may still claim to be open, so probe
     * it straight away; a closed one reconnects at once without waiting out the backoff.
     */
    private onBrowserOnline = () => {
        if (this.api?.connection?.readyState === 1) {
            this.startHeartbeat();
            this.last_message_at = 0; // forces an immediate ping on the next check
            this.checkHeartbeat();
        } else if (this.api?.connection?.readyState !== 0) {
            this.reconnect_attempts = 0;
            this.scheduleReconnect('network_back', true);
        }
    };

    private onVisibilityChange = () => {
        if (document.visibilityState === 'visible') this.onBrowserOnline();
    };

    onsocketclose() {
        this.stopHeartbeat();
        this.clearConnectTimeout();
        // For V2 sessions the reconnect path is heavy (REST OTP refresh + new WS open + balance()
        // round-trip), and flipping is_socket_opened to false instantly makes the whole UI look
        // logged-out for 1–2s on every flicker / tab focus. Hold the CLOSED flag for a short
        // grace period — if the new socket opens within it (onsocketopen above), the timer is
        // cancelled and the user sees no flicker. Legacy keeps the original instant behaviour.
        if (isV2TradingSession()) {
            if (this.v2_close_debounce_timer) clearTimeout(this.v2_close_debounce_timer);
            this.v2_close_debounce_timer = setTimeout(() => {
                this.v2_close_debounce_timer = null;
                if (this.api?.connection?.readyState !== 1) {
                    setConnectionStatus(CONNECTION_STATUS.CLOSED);
                }
            }, APIBase.V2_CLOSE_GRACE_MS);
        } else {
            setConnectionStatus(CONNECTION_STATUS.CLOSED);
        }
        this.scheduleReconnect('socket_closed');
    }

    /**
     * Refreshes v2 OTP websocket URL on app boot/reconnect.
     * OTP URLs are short-lived; on 401 we transparently refresh the OAuth access_token and
     * retry once. Repeated failures inside V2_OTP_FAIL_WINDOW_MS clear v2_ws_url so the
     * reconnect loop can't burn through retries against a dead session.
     */
    private async refreshV2WebSocketSessionIfNeeded() {
        if (this.v2_session_dead) return;

        const readAccessToken = (): string | null => {
            try {
                // localStorage only: it has the newest tokens, and a sessionStorage-only copy is a
                // session the user logged out of in another tab
                const raw = localStorage.getItem('auth_info');
                if (!raw) return null;
                const info = JSON.parse(raw) as { access_token?: string };
                return info?.access_token ?? null;
            } catch {
                return null;
            }
        };

        // A V2 login lives on in localStorage, but a new tab or a restarted browser has lost the
        // sessionStorage half (auth_mode, auth_info, v2_ws_url). Detect it from localStorage too,
        // otherwise the saved login is ignored and the user looks logged out.
        if (!isV2TradingSession()) {
            const isV2Login =
                sessionStorage.getItem('auth_mode') === 'v2' || localStorage.getItem('auth_mode') === 'v2';
            if (!isV2Login) return;
            const { OAuthTokenExchangeService } = await import('@/services/oauth-token-exchange.service');
            // Copies auth_info back into sessionStorage. Its expiry check is only a local estimate,
            // so restore on any stored token and let the OTP request below get the server's verdict.
            OAuthTokenExchangeService.getAuthInfo();
            if (!readAccessToken()) return;
            sessionStorage.setItem('auth_mode', 'v2');
        }

        const { DerivWSAccountsService, DerivAPIHttpError } = await import('@/services/derivws-accounts.service');

        const accessToken = readAccessToken();
        if (!accessToken) return;

        let activeLoginId = V2GetActiveClientId() || localStorage.getItem('active_loginid');
        if (!activeLoginId) {
            // Login succeeded but the account bootstrap didn't (e.g. the accounts endpoint failed
            // during the callback), so no account was chosen. Choose one now instead of leaving a
            // valid login looking logged out forever.
            activeLoginId = await this.resolveV2AccountId(accessToken, DerivWSAccountsService, DerivAPIHttpError);
            if (!activeLoginId) return;
        }

        // The account list is per tab too; reload it so the session restores with every account.
        // It runs alongside the OTP request below (they don't depend on each other) and is awaited
        // before returning, since authorizing reads it.
        const accounts_restore = DerivWSAccountsService.getStoredAccounts()?.length
            ? Promise.resolve()
            : DerivWSAccountsService.fetchAccountsList(accessToken).then(
                  () => undefined,
                  error => authDebugLog('v2_accounts_restore_failed', { error: (error as Error)?.message })
              );
        try {
            await this.fetchOTPAndStore(accessToken, activeLoginId, DerivWSAccountsService, DerivAPIHttpError);
        } finally {
            await accounts_restore;
            // If it failed on an expired token that the OTP step has since refreshed, try once more
            const latest_token = readAccessToken();
            if (!DerivWSAccountsService.getStoredAccounts()?.length && latest_token && latest_token !== accessToken) {
                await DerivWSAccountsService.fetchAccountsList(latest_token).catch(error =>
                    authDebugLog('v2_accounts_restore_failed', { error: (error as Error)?.message })
                );
            }
        }
    }

    /**
     * Pick the account to restore when none is saved: a real account if there is one, else the
     * first. Returns null when it can't tell yet (the restore is retried) or the login is rejected.
     */
    private async resolveV2AccountId(
        accessToken: string,
        DerivWSAccountsService: typeof import('@/services/derivws-accounts.service').DerivWSAccountsService,
        DerivAPIHttpError: typeof import('@/services/derivws-accounts.service').DerivAPIHttpError
    ): Promise<string | null> {
        let accounts = DerivWSAccountsService.getStoredAccounts();
        if (!accounts?.length) {
            try {
                accounts = await DerivWSAccountsService.fetchAccountsList(accessToken);
            } catch (error) {
                const status = error instanceof DerivAPIHttpError ? error.status : 0;
                authDebugLog('v2_account_resolve_failed', { status, error: (error as Error)?.message });
                if (status === 403) {
                    this.markV2SessionDead('account_forbidden');
                    return null;
                }
                if (status !== 401) {
                    this.restore_needs_retry = true;
                    return null;
                }
                // Expired token: renew it once (same rules as the OTP step) and ask again
                const { OAuthTokenExchangeService } = await import('@/services/oauth-token-exchange.service');
                let refreshed: string | null;
                try {
                    refreshed = await OAuthTokenExchangeService.refreshAccessToken(accessToken);
                } catch {
                    this.restore_needs_retry = true;
                    return null;
                }
                if (!refreshed) {
                    this.markV2SessionDead('access_token_unrecoverable');
                    return null;
                }
                try {
                    accounts = await DerivWSAccountsService.fetchAccountsList(refreshed);
                } catch {
                    this.restore_needs_retry = true;
                    return null;
                }
            }
        }
        const chosen = accounts?.find(account => account.account_type === 'real') ?? accounts?.[0];
        if (!chosen?.account_id) return null;
        localStorage.setItem('active_loginid', chosen.account_id);
        localStorage.setItem('account_type', chosen.account_type === 'demo' ? 'demo' : 'real');
        authDebugLog('v2_account_resolved', { account_id: chosen.account_id });
        return chosen.account_id;
    }

    private async fetchOTPAndStore(
        accessToken: string,
        activeLoginId: string,
        DerivWSAccountsService: typeof import('@/services/derivws-accounts.service').DerivWSAccountsService,
        DerivAPIHttpError: typeof import('@/services/derivws-accounts.service').DerivAPIHttpError
    ) {
        const tryFetch = async (token: string) =>
            DerivWSAccountsService.fetchOTPWebSocketURL(token, activeLoginId);

        const storeWsUrl = (wsUrl: string) => {
            sessionStorage.setItem('v2_ws_url', wsUrl);
            sessionStorage.setItem('auth_mode', 'v2');
            sessionStorage.setItem('v2_otp_account_id', activeLoginId);
            this.scheduleTokenRefresh();
        };

        try {
            const wsUrl = await tryFetch(accessToken);
            if (wsUrl) {
                storeWsUrl(wsUrl);
                authDebugLog('v2_ws_refreshed', { activeLoginId });
            }
            return;
        } catch (error) {
            const status = error instanceof DerivAPIHttpError ? error.status : 0;

            // 401 → OAuth access_token expired. Try the refresh-token grant once, then retry the OTP fetch.
            if (status === 401) {
                const { OAuthTokenExchangeService } = await import('@/services/oauth-token-exchange.service');
                let refreshed: string | null;
                try {
                    refreshed = await OAuthTokenExchangeService.refreshAccessToken(accessToken);
                } catch (refreshErr) {
                    // Network trouble, not a rejection: the login may still be fine, so keep it and
                    // let the reconnect backoff try again rather than logging the user out.
                    authDebugLog('v2_token_refresh_transient_failure', { error: (refreshErr as Error)?.message });
                    this.restore_needs_retry = true;
                    return;
                }
                if (!refreshed) {
                    // The auth server rejected the refresh token: this login is over.
                    this.markV2SessionDead('access_token_unrecoverable');
                    return;
                }
                try {
                    const wsUrl = await tryFetch(refreshed);
                    if (wsUrl) {
                        storeWsUrl(wsUrl);
                        authDebugLog('v2_ws_refreshed_after_token_refresh', { activeLoginId });
                    }
                } catch (innerErr) {
                    const inner_status = innerErr instanceof DerivAPIHttpError ? innerErr.status : 0;
                    authDebugLog('v2_otp_retry_after_refresh_failed', {
                        status: inner_status,
                        error: (innerErr as Error)?.message,
                    });
                    // A brand-new token still refused means the account itself is unauthorized
                    if (inner_status === 401 || inner_status === 403) {
                        this.markV2SessionDead('access_token_unrecoverable');
                    } else {
                        this.restore_needs_retry = true;
                    }
                }
                return;
            }

            // 403: this login may not use the account (e.g. it was closed); nothing to retry
            if (status === 403) {
                this.markV2SessionDead('account_forbidden');
                return;
            }

            // Network / 5xx: temporary. Keep the session; runInit schedules a backed-off retry.
            console.warn('[V2] OTP refresh failed (will retry):', error);
            authDebugLog('v2_ws_refresh_failed', { status, error: (error as Error)?.message });
            this.restore_needs_retry = true;
        }
    }

    /**
     * The V2 session can no longer renew its OTP socket. Clear the stale URL + mode so the next
     * connection attempt doesn't open against a dead URL forever, surface the auth-loss to the
     * UI, and let the user re-OAuth manually. Does nothing for legacy sessions.
     */
    private markV2SessionDead(reason: string) {
        this.v2_session_dead = true;
        if (this.token_refresh_timer) clearTimeout(this.token_refresh_timer);
        this.token_refresh_timer = null;
        sessionStorage.removeItem('v2_ws_url');
        // Keep auth_mode=v2 so we never fall through to legacy authorize(ory_at_)
        // which reloads the page via clearAuthData.
        authDebugLog('v2_session_dead', { reason });
        setIsAuthorized(false);
        this.is_authorized = false;
        globalObserver.emit('V2SessionExpired', { reason });
        // Do not emit InvalidToken. Cloudflare ROT poll must not restart OAuth.
        // Instead get a fresh login quietly (prompt=none, rate-limited) so a user who is still
        // signed in at Deriv stays logged in here. The saved login is never wiped from this side.
        void import('@/utils/silent-relogin').then(({ trySilentRelogin }) =>
            trySilentRelogin({ is_bot_running: this.is_running, reason })
        );
    }

    /**
     * Connect (or reconnect) and authorize. Runs one at a time: overlapping runs would open extra
     * sockets and authorize twice. A call made while one is running is queued and the returned
     * promise resolves after that queued run, so callers like account switching still get their own.
     */
    init(force_create_connection = false): Promise<void> {
        this.init_pending_force = (this.init_pending_force ?? false) || force_create_connection;
        if (!this.init_in_flight) {
            this.init_in_flight = (async () => {
                try {
                    while (this.init_pending_force !== null) {
                        const force = this.init_pending_force;
                        this.init_pending_force = null;
                        try {
                            await this.runInit(force);
                        } catch (error) {
                            console.error('[WEBSOCKET] Connecting failed, will retry:', error);
                            authDebugLog('init_failed', { error: (error as Error)?.message });
                            setIsAuthorizing(false);
                            this.scheduleReconnect('init_failed');
                        }
                    }
                } finally {
                    this.init_in_flight = null;
                }
            })();
        }
        return this.init_in_flight;
    }

    private async runInit(force_create_connection: boolean) {
        this.toggleRunButton(true);

        if (this.api) {
            this.unsubscribeAllSubscriptions();
        }

        // If the user (or callback page) just re-established a fresh V2 session, the new
        // v2_ws_url + auth_info wins — clear the "dead" flag so we'll try again.
        if (
            this.v2_session_dead &&
            sessionStorage.getItem('v2_ws_url') &&
            sessionStorage.getItem('auth_mode') === 'v2'
        ) {
            this.v2_session_dead = false;
        }

        // On /callback with a fresh code, App is exchanging it for new tokens and reloads when
        // done. Restoring the *old* session meanwhile wastes requests and can mark it dead (or
        // drop the new socket URL) mid-exchange, so connect logged-out and let the reload log in.
        const is_callback_exchange = isOAuthCallbackPending();

        // Cover the whole restore (accounts, OTP, socket, balance), not just the final authorize
        // step, so the login gate and splash know a saved login is still being restored.
        const is_restoring = !is_callback_exchange && !this.v2_session_dead && !!V2GetActiveToken();
        if (is_restoring) setIsAuthorizing(true);

        // For v2 sessions, always try to refresh OTP websocket URL before opening a socket.
        this.restore_needs_retry = false;
        if (!is_callback_exchange) await this.refreshV2WebSocketSessionIfNeeded();

        if (!this.api || this.api?.connection.readyState !== 1 || force_create_connection) {
            if (this.api?.connection) {
                this.stopHeartbeat();
                ApiHelpers.disposeInstance();
                setConnectionStatus(CONNECTION_STATUS.CLOSED);
                this.api.disconnect();
                this.api.connection.removeEventListener('open', this.bound_onsocketopen);
                this.api.connection.removeEventListener('close', this.bound_onsocketclose);
                this.api.connection.removeEventListener('message', this.bound_onsocketmessage);
            }
            this.api = generateDerivApiInstance();
            this.socket_generation += 1;
            if (this.api) installCopyTradingSendHook(this.api);
            this.api?.connection.addEventListener('open', this.bound_onsocketopen);
            this.api?.connection.addEventListener('close', this.bound_onsocketclose);
            this.api?.connection.addEventListener('message', this.bound_onsocketmessage);
            if (this.api?.connection.readyState === 0) this.armConnectTimeout();
        }

        if (!this.has_active_symbols && !V2GetActiveToken() && !isV2TradingSession()) {
            this.active_symbols_promise = this.getActiveSymbols();
        }

        this.initEventListeners();

        if (this.time_interval) clearInterval(this.time_interval);
        this.time_interval = null;

        if (!is_callback_exchange && (V2GetActiveToken() || isV2TradingSession())) {
            setIsAuthorizing(true);
            await this.authorizeAndSubscribe();
        } else if (is_restoring) {
            setIsAuthorizing(false);
        }

        chart_api.init(force_create_connection);

        // Something temporary stopped the restore. The public socket may open fine and never
        // close, so nothing else would retry it: schedule one on the reconnect backoff.
        if (this.restore_needs_retry && !this.v2_session_dead) {
            this.restore_needs_retry = false;
            this.scheduleReconnect('restore_retry');
        }
    }

    getConnectionStatus() {
        if (this.api?.connection) {
            const ready_state = this.api.connection.readyState;
            return socket_state[ready_state as keyof typeof socket_state] || 'Unknown';
        }
        return 'Socket not initialized';
    }

    /**
     * Ensure the WebSocket connection is using the current app_id from localStorage
     * If app_id has changed, reconnect safely (only when no active trades)
     */
    async ensureCurrentAppId() {
        if (isV2TradingSession()) return;
        // Only check if we have an active connection
        if (!this.api || this.api?.connection.readyState !== 1) {
            return;
        }

        // Check if app_id has changed
        if (hasAppIdChanged()) {
            const oldAppId = getCurrentConnectionAppId();
            const newAppId = getAppId();

            console.log(`🔌 [APP ID] App ID changed: ${oldAppId} → ${newAppId}`);

            // Check if we're currently running trades - if so, don't reconnect (causes logout)
            if (this.is_running) {
                console.log(
                    `⚠️ [APP ID] Bot is running, cannot reconnect. New app_id ${newAppId} will be used on next connection.`
                );
                return;
            }

            // Safe to reconnect - no active trades
            console.log(`🔄 [APP ID] Reconnecting with new app_id ${newAppId} (safe - no active trades)...`);
            const token = V2GetActiveToken();
            const savedAccountId = this.account_id;

            if (!token) {
                console.warn('⚠️ [APP ID] No token found, cannot reconnect');
                return;
            }

            try {
                // Save token before reconnecting
                this.token = token;

                // Reconnect
                await this.init(true);

                // Wait for connection to be ready
                if (this.api && this.api.connection) {
                    await new Promise<void>(resolve => {
                        if (this.api?.connection.readyState === 1) {
                            resolve();
                        } else {
                            const onOpen = () => {
                                this.api?.connection?.removeEventListener('open', onOpen);
                                resolve();
                            };
                            this.api?.connection?.addEventListener('open', onOpen);
                            setTimeout(() => resolve(), 5000); // Timeout after 5 seconds
                        }
                    });
                }

                // Re-authorize with saved token
                if (this.api && this.api.connection.readyState === 1) {
                    const { authorize, error } = await this.api.authorize(token);
                    if (error) {
                        console.error('❌ [APP ID] Re-authorization failed:', error);
                        throw error;
                    } else {
                        console.log(`✅ [APP ID] Reconnected and re-authorized with App ID ${newAppId}`);
                        this.account_id = savedAccountId;
                        this.account_info = authorize;
                        setAccountList(authorize?.account_list || []);
                        setAuthData(authorize);
                        setIsAuthorized(true);
                        this.is_authorized = true;
                    }
                }
            } catch (err) {
                console.error('❌ [APP ID] Reconnection error:', err);
                // If reconnection fails, the old connection should still work
            }
        }
    }

    /**
     * Reconnect WebSocket with new app_id after trade completion
     * This is safe because:
     * - Trade is already complete
     * - We're between trades (no active trade to interrupt)
     * - We preserve the token and re-authorize automatically
     */
    async reconnectWithNewAppId() {
        if (isV2TradingSession()) return;
        if (!hasAppIdChanged()) {
            return; // No change needed
        }

        const oldAppId = getCurrentConnectionAppId();
        const newAppId = getAppId();
        const token = V2GetActiveToken();

        if (!token) {
            console.warn('⚠️ [WEBSOCKET] No token found, cannot reconnect');
            return;
        }

        console.log(`🔄 [WEBSOCKET] Reconnecting: ${oldAppId} → ${newAppId} (after trade completion)`);

        // Save token before reconnecting
        const savedToken = token;
        const savedAccountId = this.account_id;

        // Reconnect with new app_id
        await this.init(true);

        // Wait for connection to be ready
        if (this.api?.connection) {
            await new Promise<void>(resolve => {
                if (this.api?.connection.readyState === 1) {
                    resolve();
                } else {
                    const onOpen = () => {
                        this.api?.connection?.removeEventListener('open', onOpen);
                        resolve();
                    };
                    this.api?.connection?.addEventListener('open', onOpen);
                    setTimeout(() => resolve(), 5000); // Timeout after 5 seconds
                }
            });
        }

        // Re-authorize with saved token (init() should do this, but ensure it happens)
        if (savedToken && this.api && this.api.connection.readyState === 1) {
            try {
                const { authorize, error } = await this.api.authorize(savedToken);
                if (error) {
                    console.error('❌ [WEBSOCKET] Re-authorization failed:', error);
                } else {
                    console.log(`✅ [WEBSOCKET] Reconnected and re-authorized with App ID ${newAppId}`);
                    this.account_id = savedAccountId;
                    // Restore account info
                    this.account_info = authorize;
                    setAccountList(authorize?.account_list || []);
                    setAuthData(authorize);
                    setIsAuthorized(true);
                    this.is_authorized = true;
                }
            } catch (err) {
                console.error('❌ [WEBSOCKET] Re-authorization error:', err);
            }
        }
    }

    terminate() {
        this.stopHeartbeat();
        this.clearConnectTimeout();
        if (this.reconnect_timer) clearTimeout(this.reconnect_timer);
        this.reconnect_timer = null;
        if (this.token_refresh_timer) clearTimeout(this.token_refresh_timer);
        this.token_refresh_timer = null;
        // eslint-disable-next-line no-console
        if (this.api) this.api.disconnect();
    }

    initEventListeners() {
        if (window) {
            window.addEventListener('online', this.onBrowserOnline);
            window.addEventListener('offline', this.onBrowserOffline);
            // Phones and laptops waking up: check the connection as soon as the page is visible
            document.addEventListener('visibilitychange', this.onVisibilityChange);
            // V2 sessions burn an OTP REST round-trip on every reconnect, so we *don't* want
            // simply switching tabs to trigger one — that's what makes the UI flash logged-out
            // for a few seconds whenever the user comes back to the page.
            if (!isV2TradingSession()) {
                window.addEventListener('focus', this.reconnectIfNotConnected);
            }
        }
    }

    async createNewInstance(account_id: string) {
        if (this.account_id !== account_id) {
            await this.init();
        }
    }

    reconnectIfNotConnected = () => {
        // eslint-disable-next-line no-console
        console.log('connection state: ', this.api?.connection?.readyState);
        if (this.api?.connection?.readyState && this.api?.connection?.readyState > 1) {
            // eslint-disable-next-line no-console
            console.log('Info: Connection to the server was closed, trying to reconnect.');
            this.scheduleReconnect('focus', true);
        }
    };

    async authorizeAndSubscribe() {
        const token = V2GetActiveToken();
        if (!this.api) {
            setIsAuthorizing(false);
            return;
        }

        this.token = token || '';
        this.account_id = V2GetActiveClientId() ?? '';
        setIsAuthorizing(true);

        try {
            if (isV2TradingSession()) {
                const { balance, error } = (await this.balanceWithRetry()) ?? {};
                if (error) {
                    console.error('V2 authorization error:', error);
                    authDebugLog('v2_balance_failed', { error });
                    if (APIBase.isTransientAuthError(error)) {
                        this.scheduleLateAuthRetry(error);
                    } else if (++this.v2_unauthorized_streak >= APIBase.V2_UNAUTHORIZED_LIMIT) {
                        // Fresh sockets keep being refused although the OTP request succeeds:
                        // retrying forever can't fix that, so hand over to a re-login.
                        this.markV2SessionDead('socket_unauthorized');
                    } else {
                        // This socket's one-time URL was refused: fetch a fresh one. If the login
                        // itself is gone, that fetch marks the session dead and the retries stop.
                        sessionStorage.removeItem('v2_ws_url');
                        this.scheduleReconnect('v2_socket_unauthorized');
                    }
                    return error;
                }
                this.onConnectionRecovered();

                const loginidFromBalance = balance?.loginid;
                const stored_accounts = sessionStorage.getItem('deriv_accounts');
                const parsed_accounts = stored_accounts ? JSON.parse(stored_accounts) : [];
                const normalized_accounts = parsed_accounts.map((account: any) => ({
                    balance: parseFloat(account.balance || '0'),
                    currency: account.currency || 'USD',
                    is_virtual: account.account_type === 'demo' ? 1 : 0,
                    loginid: account.account_id,
                }));
                const fallbackLoginId = localStorage.getItem('active_loginid') || normalized_accounts?.[0]?.loginid || '';
                const resolvedLoginId = loginidFromBalance || fallbackLoginId;
                // Without a stored account list the app never sees an active account and the
                // user looks logged out; fall back to the account this socket belongs to.
                if (!normalized_accounts.length && resolvedLoginId) {
                    normalized_accounts.push({
                        balance: Number(balance?.balance ?? 0),
                        currency: balance?.currency || 'USD',
                        is_virtual: /^(VRT|VRTC|DOT)/.test(resolvedLoginId) ? 1 : 0,
                        loginid: resolvedLoginId,
                    });
                }
                const resolvedAccount =
                    normalized_accounts.find((account: any) => account.loginid === resolvedLoginId) || normalized_accounts?.[0];
                const resolvedCurrency = balance?.currency || resolvedAccount?.currency || 'USD';
                const resolvedIsVirtual =
                    resolvedLoginId.startsWith('VRT') ||
                    resolvedLoginId.startsWith('VRTC') ||
                    resolvedLoginId.startsWith('DOT');

                this.account_info = balance || {};
                this.account_id = resolvedLoginId;
                this.token = resolvedLoginId;
                setAccountList(normalized_accounts);
                setAuthData({
                    ...(balance || {}),
                    loginid: resolvedLoginId,
                    currency: resolvedCurrency,
                    is_virtual: resolvedIsVirtual ? 1 : 0,
                    account_list: normalized_accounts,
                } as TAuthData);
                setIsAuthorized(true);
                this.is_authorized = true;
                localStorage.setItem('client_account_details', JSON.stringify(normalized_accounts));
                localStorage.setItem('client.country', (balance as any)?.country || '');
                if (resolvedLoginId) {
                    localStorage.setItem('active_loginid', resolvedLoginId);
                    localStorage.setItem('account_type', resolvedIsVirtual ? 'demo' : 'real');
                }
                globalObserver.emit('api.authorize', {
                    account_list: normalized_accounts,
                    current_account: {
                        loginid: resolvedLoginId,
                        currency: resolvedCurrency,
                        is_virtual: resolvedIsVirtual ? 1 : 0,
                        balance: typeof balance?.balance === 'number' ? balance.balance : undefined,
                    },
                });

                if (this.has_active_symbols) {
                    this.toggleRunButton(false);
                } else {
                    this.active_symbols_promise = this.getActiveSymbols();
                    // In V2 mode the socket already opened before auth completed, so
                    // the initial registerOnAccountSwitch reaction fired with empty symbols.
                    // Notify once symbols are actually ready so Blockly blocks can repopulate.
                    this.active_symbols_promise.then(() => {
                        globalObserver.emit('symbols.ready');
                    });
                }
                this.subscribe();
                this.getSelfExclusion();
                installCopyTradingSendHook(this.api);
                prefetchCopierApis();
                authDebugLog('v2_authorized', {
                    resolvedLoginId,
                    normalized_accounts_count: normalized_accounts.length,
                });
                return;
            }

            // V2 OTP sessions must never fall through to legacy authorize() with an
            // OAuth bearer token (ory_at_...). That returns InvalidToken and restarts login.
            if (sessionStorage.getItem('auth_mode') === 'v2') {
                authDebugLog('v2_skip_legacy_authorize', { has_token: !!token });
                return;
            }

            if (!token) return;
            const { authorize, error } = await this.api.authorize(this.token);
            if (error) {
                if (error.code === 'InvalidToken') {
                    authDebugLog('legacy_invalid_token', { error_code: error.code });
                    const isV2Session = sessionStorage.getItem('auth_mode') === 'v2';
                    if (isV2Session || String(this.token || '').startsWith('ory_at_')) {
                        authDebugLog('skip_invalid_token_oauth_bearer');
                        return error;
                    }
                    const is_tmb_enabled = window.is_tmb_enabled === true;
                    if (Cookies.get('logged_state') === 'true' && !is_tmb_enabled) {
                        globalObserver.emit('InvalidToken', { error });
                        authDebugLog('emit_invalid_token_event');
                    } else {
                        authDebugLog('clear_auth_data_due_to_invalid_token');
                        clearAuthData();
                    }
                } else {
                    console.error('Authorization error:', error);
                    authDebugLog('legacy_authorize_failed', { error });
                    this.scheduleLateAuthRetry(error);
                }
                return error;
            }

            this.onConnectionRecovered();
            this.account_info = authorize;
            setAccountList(authorize?.account_list || []);
            setAuthData(authorize);
            setIsAuthorized(true);
            this.is_authorized = true;
            localStorage.setItem('client_account_details', JSON.stringify(authorize?.account_list));
            localStorage.setItem('client.country', authorize?.country);

            if (this.has_active_symbols) {
                this.toggleRunButton(false);
            } else {
                this.active_symbols_promise = this.getActiveSymbols();
            }
            this.subscribe();
            this.getSelfExclusion();
            installCopyTradingSendHook(this.api);
            prefetchCopierApis();
        } catch (e) {
            console.error('Authorization failed:', e);
            this.is_authorized = false;
            const isV2Session =
                sessionStorage.getItem('auth_mode') === 'v2' ||
                localStorage.getItem('auth_mode') === 'v2' ||
                !!sessionStorage.getItem('auth_info') ||
                !!localStorage.getItem('auth_info');
            if (!isV2Session) {
                clearAuthData();
            } else {
                authDebugLog('v2_authorize_caught_exception_kept_session', {
                    error: (e as Error)?.message,
                });
                // Session kept: try again shortly instead of staying logged-out until reload
                this.scheduleLateAuthRetry(e);
            }
            setIsAuthorized(false);
            globalObserver.emit('Error', e);
        } finally {
            setIsAuthorizing(false);
        }
    }

    async getSelfExclusion() {
        if (!this.api || !this.is_authorized) return;
        await this.api.getSelfExclusion();
        // TODO: fix self exclusion
    }

    async subscribe() {
        const isV2Session = isV2TradingSession();

        const subscribeToStream = (streamName: string) => {
            return doUntilDone(
                () => {
                    const payload: Record<string, unknown> = {
                        [streamName]: 1,
                        subscribe: 1,
                    };
                    // V2 OTP sockets are per-account and reject `account: 'all'`, which
                    // breaks live balance updates after bot trades.
                    if (streamName === 'balance' && !isV2Session) {
                        payload.account = 'all';
                    }
                    const subscription = this.api?.send(payload);
                    if (subscription) {
                        this.current_auth_subscriptions.push(subscription);
                    }
                    return subscription;
                },
                isV2Session ? ['InvalidToken', 'AuthorizationRequired', 'InputValidationFailed'] : [],
                this
            );
        };

        const streamsToSubscribe = ['balance', 'transaction', 'proposal_open_contract'];

        await Promise.all(
            streamsToSubscribe.map(stream =>
                subscribeToStream(stream).catch(error => {
                    if (isV2Session) {
                        console.warn(`[V2] subscribe(${stream}) failed:`, error);
                        return undefined;
                    }
                    throw error;
                })
            )
        );
    }

    getActiveSymbols = async () => {
        await doUntilDone(() => this.api?.send({ active_symbols: 'brief' }), [], this).then(
            ({ active_symbols = [], error = {} }) => {
                if (!active_symbols.length) return error;

                // Normalize V2 new-API field names → legacy field names so the rest of the
                // codebase (processActiveSymbols, Blockly blocks, pip_sizes map) keeps working.
                // New API renames: symbol→underlying_symbol, display_name→underlying_symbol_name,
                //   pip→pip_size, and removes market_display_name / submarket_display_name /
                //   subgroup_display_name.
                // Ref: https://developers.deriv.com/comparison/active-symbols/
                const V2_MARKET_DISPLAY_NAMES: Record<string, string> = {
                    synthetic_index: 'Derived',
                    forex: 'Forex',
                    indices: 'Stock Indices',
                    stocks: 'Stocks',
                    commodities: 'Commodities',
                    cryptocurrency: 'Cryptocurrencies',
                    basket_index: 'Basket Indices',
                };
                const V2_SUBMARKET_DISPLAY_NAMES: Record<string, string> = {
                    random_index: 'Continuous Indices',
                    random_daily: 'Daily Reset Indices',
                    random_nightly: 'Nightly Reset Indices',
                    crash_index: 'Crash/Boom',
                    step_index: 'Step Indices',
                    range_break: 'Range Break Indices',
                    jump_index: 'Jump Indices',
                    smart_fx: 'Smart FX',
                    forex_basket: 'Forex Basket',
                    commodity_basket: 'Commodities Basket',
                    major_pairs: 'Major Pairs',
                    minor_pairs: 'Minor Pairs',
                    exotic_pairs: 'Exotic Pairs',
                    metals: 'Metals',
                    energy: 'Energy',
                    asia_oceania: 'Asia/Oceania',
                    europe_africa: 'Europe/Africa',
                    americas: 'Americas',
                    middle_east: 'Middle East',
                    non_stable_coin: 'Cryptocurrencies',
                    stable_coin: 'Stable Coins',
                };

                const titleCase = (snake: string) =>
                    String(snake || '')
                        .replace(/_/g, ' ')
                        .replace(/\b\w/g, c => c.toUpperCase());

                const normalized = active_symbols.map((s: any) => ({
                    ...s,
                    // identity fields
                    symbol:       s.symbol       || s.underlying_symbol || '',
                    symbol_type:  s.symbol_type  || s.underlying_symbol_type || '',
                    // display names — V2 strips them, fall back to a friendly map then to title-cased code
                    display_name:          s.display_name          || s.underlying_symbol_name || s.symbol || s.underlying_symbol || '',
                    market_display_name:
                        s.market_display_name ||
                        V2_MARKET_DISPLAY_NAMES[s.market] ||
                        titleCase(s.market || ''),
                    submarket_display_name:
                        s.submarket_display_name ||
                        V2_SUBMARKET_DISPLAY_NAMES[s.submarket] ||
                        titleCase(s.submarket || ''),
                    // pip
                    pip: s.pip ?? s.pip_size ?? 0,
                }));

                const pip_sizes: Record<string, number> = {};
                normalized.forEach(({ symbol, pip }: { symbol: string; pip: string | number }) => {
                    if (symbol) pip_sizes[symbol] = +(+pip).toExponential().substring(3);
                });

                this.pip_sizes = pip_sizes;
                this.has_active_symbols = true;
                this.toggleRunButton(false);
                this.active_symbols = normalized;
                return normalized;
            }
        );
    };

    toggleRunButton = (toggle: boolean) => {
        const run_button = document.querySelector('#db-animation__run-button');
        if (!run_button) return;
        (run_button as HTMLButtonElement).disabled = toggle;
    };

    setIsRunning(toggle = false) {
        this.is_running = toggle;
    }

    pushSubscription(subscription: CurrentSubscription) {
        this.subscriptions.push(subscription);
    }

    clearSubscriptions() {
        this.subscriptions.forEach(s => s.unsubscribe());
        this.subscriptions = [];

        // Resetting timeout resolvers
        const global_timeouts = globalObserver.getState('global_timeouts') ?? [];

        global_timeouts.forEach((_: unknown, i: number) => {
            clearTimeout(i);
        });
    }
}

export const api_base = new APIBase();
