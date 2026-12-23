/**
 * Public (no-login) market data connection for the AI Scanner - new Deriv API.
 *
 * Market data (active_symbols, ticks, ticks_history, contracts_for) is served on the public
 * channel, which needs no token, OTP or app_id. The object returned by getPublicApi() behaves
 * like the app's other API instances:
 *   - api.send(request)          -> resolves with the response, REJECTS with the response when it has `error`
 *   - api.forget(id)             -> also accepts { forget: id }
 *   - api.forgetAll('ticks')
 *   - api.onMessage().subscribe(({ data }) => ...)   (like chart_api.api)
 *   - api.connection.addEventListener('message', evt => JSON.parse(evt.data))
 * Listeners survive reconnects, and open streams are re-subscribed automatically.
 */

const NEW_PUBLIC_WS_URL = 'wss://api.derivws.com/trading/v1/options/ws/public';
const REQUEST_TIMEOUT_MS = 30000;
const PING_INTERVAL_MS = 30000;

type TRequest = Record<string, any>;
type TResponse = Record<string, any>;
type TPending = {
    resolve: (value: TResponse) => void;
    reject: (reason: TResponse) => void;
    timer: ReturnType<typeof setTimeout>;
    request: TRequest;
};
type TMessageCallback = (message: { data: TResponse }) => void;

export const getPublicSocketUrl = () => NEW_PUBLIC_WS_URL;

/** Symbol code from an active_symbols item (new API: underlying_symbol, legacy: symbol) or a plain string. */
export const symbolOf = (item: any): string => {
    if (typeof item === 'string') return item;
    return item?.underlying_symbol ?? item?.symbol ?? '';
};

/** Display name from an active_symbols item (new API: underlying_symbol_name, legacy: display_name). */
export const displayNameOf = (item: any): string =>
    item?.underlying_symbol_name ?? item?.display_name ?? symbolOf(item);

const makeError = (code: string, message: string, request?: TRequest): TResponse => ({
    error: { code, message },
    message,
    ...(request ? { echo_req: request } : {}),
});

/** EventTarget that stays the same object across reconnects, so addEventListener keeps working. */
class PublicConnection extends EventTarget {
    ws: WebSocket | null = null;

    get readyState() {
        return this.ws ? this.ws.readyState : WebSocket.CLOSED;
    }
}

class DerivPublicApi {
    readonly connection = new PublicConnection();

    private openPromise: Promise<void> | null = null;
    private nextReqId = 1;
    private pending = new Map<number, TPending>();
    private streams = new Map<string, TRequest>(); // subscription id -> original request
    private messageSubscribers = new Set<TMessageCallback>();
    private pingTimer: ReturnType<typeof setInterval> | null = null;
    private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    private closedByUser = false;

    private connect(): Promise<void> {
        if (this.connection.ws && this.connection.ws.readyState === WebSocket.OPEN) return Promise.resolve();
        if (this.openPromise) return this.openPromise;
        this.closedByUser = false;

        const promise = new Promise<void>((resolve, reject) => {
            const socket = new WebSocket(getPublicSocketUrl());
            this.connection.ws = socket;
            let opened = false;

            socket.onopen = () => {
                opened = true;
                this.startPing();
                this.connection.dispatchEvent(new Event('open'));
                resolve();
            };

            socket.onmessage = evt => this.handleMessage(evt);

            socket.onerror = () => {
                if (!opened) reject(makeError('ConnectionError', 'Could not connect to Deriv market data.'));
            };

            socket.onclose = () => {
                this.stopPing();
                if (this.connection.ws === socket) {
                    this.connection.ws = null;
                    this.openPromise = null;
                }
                if (!opened) reject(makeError('ConnectionError', 'Deriv market data connection closed.'));

                this.pending.forEach(p => {
                    clearTimeout(p.timer);
                    p.reject(makeError('ConnectionClosed', 'Connection closed', p.request));
                });
                this.pending.clear();

                this.connection.dispatchEvent(new Event('close'));
                if (!this.closedByUser) this.scheduleReconnect();
            };
        });

        this.openPromise = promise;
        promise.catch(() => {
            if (this.openPromise === promise) this.openPromise = null;
        });
        return promise;
    }

    private handleMessage(evt: MessageEvent) {
        let data: TResponse;
        try {
            data = JSON.parse(evt.data);
        } catch {
            return;
        }

        const entry = data?.req_id !== undefined ? this.pending.get(data.req_id) : undefined;
        if (entry) {
            clearTimeout(entry.timer);
            this.pending.delete(data.req_id);
            // echo_req is optional in the new API; put the request back for callers that read it
            const response = data.echo_req ? data : { ...data, echo_req: entry.request };
            if (data.error) {
                entry.reject(response);
            } else {
                if (entry.request.subscribe && data.subscription?.id) {
                    this.streams.set(data.subscription.id, entry.request);
                }
                entry.resolve(response);
            }
        }

        this.connection.dispatchEvent(new MessageEvent('message', { data: evt.data }));
        this.messageSubscribers.forEach(fn => {
            try {
                fn({ data });
            } catch (e) {
                // eslint-disable-next-line no-console
                console.error('Public API listener error:', e);
            }
        });
    }

    private startPing() {
        this.stopPing();
        this.pingTimer = setInterval(() => {
            if (this.connection.readyState === WebSocket.OPEN) this.send({ ping: 1 }).catch(() => undefined);
        }, PING_INTERVAL_MS);
    }

    private stopPing() {
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
            this.pingTimer = null;
        }
    }

    private scheduleReconnect(delay = 2000) {
        if (this.reconnectTimer || this.streams.size === 0) return;
        this.reconnectTimer = setTimeout(async () => {
            this.reconnectTimer = null;
            const requests = Array.from(this.streams.values());
            try {
                await this.connect();
            } catch {
                this.scheduleReconnect(Math.min(delay * 2, 30000));
                return;
            }
            // Old subscription ids are dead; re-subscribe and record the new ids
            this.streams.clear();
            requests.forEach(request => {
                this.send(request).catch(e => {
                    // eslint-disable-next-line no-console
                    console.error('Public API re-subscribe failed:', e?.error?.message || e);
                });
            });
        }, delay);
    }

    async send(request: TRequest): Promise<TResponse> {
        await this.connect();
        const req_id = this.nextReqId++;
        return new Promise<TResponse>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(req_id);
                reject(makeError('Timeout', `Request timed out: ${Object.keys(request)[0]}`, request));
            }, REQUEST_TIMEOUT_MS);

            this.pending.set(req_id, { resolve, reject, timer, request });

            try {
                this.connection.ws!.send(JSON.stringify({ ...request, req_id }));
            } catch (e: any) {
                clearTimeout(timer);
                this.pending.delete(req_id);
                reject(makeError('SendFailed', e?.message || 'Could not send request', request));
            }
        });
    }

    /** Cancels one stream. Accepts an id or { forget: id }. Never throws. */
    forget(idOrRequest: string | { forget?: string } | null | undefined): Promise<TResponse> {
        const id = typeof idOrRequest === 'string' ? idOrRequest : idOrRequest?.forget;
        if (!id) return Promise.resolve({});
        this.streams.delete(id);
        if (this.connection.readyState !== WebSocket.OPEN) return Promise.resolve({});
        return this.send({ forget: id }).catch(() => ({}));
    }

    /** Cancels every stream of the given type(s), e.g. 'ticks' or ['ticks', 'candles']. Never throws. */
    forgetAll(...types: Array<string | string[]>): Promise<TResponse> {
        const list = types.flat().filter(Boolean);
        if (!list.length) return Promise.resolve({});

        this.streams.forEach((request, id) => {
            const isCandles = request.ticks_history && request.style === 'candles';
            const isTicks = request.ticks || (request.ticks_history && !isCandles);
            if ((list.includes('ticks') && isTicks) || (list.includes('candles') && isCandles)) {
                this.streams.delete(id);
            }
        });

        if (this.connection.readyState !== WebSocket.OPEN) return Promise.resolve({});
        return this.send({ forget_all: list.length === 1 ? list[0] : list }).catch(() => ({}));
    }

    /** Observable-style stream of every incoming message, like chart_api.api.onMessage(). */
    onMessage() {
        return {
            subscribe: (callback: TMessageCallback) => {
                this.messageSubscribers.add(callback);
                return { unsubscribe: () => this.messageSubscribers.delete(callback) };
            },
        };
    }

    disconnect() {
        this.closedByUser = true;
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        this.streams.clear();
        this.stopPing();
        const socket = this.connection.ws;
        this.connection.ws = null;
        this.openPromise = null;
        if (socket) {
            try {
                socket.close();
            } catch {
                /* already closed */
            }
        }
    }
}

let instance: DerivPublicApi | null = null;

/** Shared public market-data connection (one socket for the whole scanner). */
export const getPublicApi = (): DerivPublicApi => {
    if (!instance) instance = new DerivPublicApi();
    return instance;
};

export type { DerivPublicApi };
export default getPublicApi;