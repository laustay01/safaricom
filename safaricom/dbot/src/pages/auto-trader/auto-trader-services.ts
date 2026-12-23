/* eslint-disable @typescript-eslint/no-explicit-any */
type ApiResponse = Record<string, any>;

export const MAX_HISTORY = 1000;
const REQUEST_TIMEOUT_MS = 10000;
const STALE_STREAM_MS = 10000; // no tick for this long means the stream died: restart it
const SETTLE_GRACE_MS = 300; // past the expected exit, fetch the contract directly
const POLL_MS = 250; // how often waiting contracts are checked
const RECHECK_MS = 600; // gap between direct fetches of the same contract
const GIVE_UP_MS = 60000;

export const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> =>
    new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject({ code: 'Timeout', message: 'Request timed out' }), ms);
        promise.then(
            value => {
                clearTimeout(timer);
                resolve(value);
            },
            error => {
                clearTimeout(timer);
                reject(error);
            }
        );
    });

export const getApiErrorMessage = (error: unknown): string => {
    if (!error) return 'Unknown error';
    if (typeof error === 'string') return error;
    const err = error as { message?: string; code?: string; error?: { message?: string; code?: string } };
    return err.message || err.error?.message || err.code || err.error?.code || 'Unknown error';
};

/** Never throws: resolves with the response or with { error }. */
export const safeSend = async (api: any, request: Record<string, unknown>, ms = REQUEST_TIMEOUT_MS) => {
    try {
        const res = (await withTimeout(Promise.resolve(api.send(request)), ms)) as ApiResponse;
        return res ?? { error: { code: 'EmptyResponse', message: 'Empty response' } };
    } catch (e) {
        const err = (e as any)?.error ?? e;
        return { error: { code: err?.code ?? 'Error', message: getApiErrorMessage(err) } } as ApiResponse;
    }
};

export const getLastDigit = (price: number, pip: number) => Number(price.toFixed(pip).slice(-1));

export const tickMsFor = (symbol: string) => (/^1HZ/i.test(symbol) ? 1000 : 2000);

export const isSoldContract = (c: ApiResponse) =>
    Boolean(Number(c?.is_sold)) || ['sold', 'won', 'lost'].includes(String(c?.status));

export type TickSnapshot = {
    prices: number[];
    digits: number[];
    pip: number;
    epoch: number;
};

type Listener = (snap: TickSnapshot) => void;

type StreamEntry = {
    listeners: Set<Listener>;
    snap: TickSnapshot;
    loaded: boolean;
    pending: Array<{ epoch: number; price: number; pip: number }>;
    streamId: string | null;
    lastTickAt: number;
    generation: number;
};

/**
 * One tick stream per market, shared by every card that watches it.
 * Cards on the same market would otherwise fight over Deriv's one-subscription-per-market rule.
 */
export class TickHub {
    private entries = new Map<string, StreamEntry>();
    private messageSub: any;
    private watchdog: ReturnType<typeof setInterval>;

    constructor(private api: any) {
        this.messageSub = api.onMessage?.().subscribe(({ data }: { data: ApiResponse }) => this.onMessage(data));
        this.watchdog = setInterval(() => this.restartStaleStreams(), STALE_STREAM_MS / 2);
    }

    subscribe(symbol: string, listener: Listener): () => void {
        let entry = this.entries.get(symbol);
        if (!entry) {
            entry = {
                listeners: new Set(),
                snap: { prices: [], digits: [], pip: 2, epoch: 0 },
                loaded: false,
                pending: [],
                streamId: null,
                lastTickAt: Date.now(),
                generation: 0,
            };
            this.entries.set(symbol, entry);
            void this.start(symbol, entry);
        }
        entry.listeners.add(listener);
        if (entry.loaded) listener(entry.snap);

        return () => {
            const current = this.entries.get(symbol);
            if (!current) return;
            current.listeners.delete(listener);
            if (current.listeners.size === 0) {
                this.entries.delete(symbol);
                current.generation++; // cancels an in-flight start
                if (current.streamId) void safeSend(this.api, { forget: current.streamId });
            }
        };
    }

    dispose() {
        clearInterval(this.watchdog);
        this.messageSub?.unsubscribe?.();
        this.entries.forEach(entry => {
            entry.generation++;
            if (entry.streamId) void safeSend(this.api, { forget: entry.streamId });
        });
        this.entries.clear();
    }

    private async start(symbol: string, entry: StreamEntry) {
        const generation = ++entry.generation;
        entry.loaded = false;
        entry.pending = [];
        entry.lastTickAt = Date.now();

        const historyRequest = {
            ticks_history: symbol,
            adjust_start_time: 1,
            count: MAX_HISTORY,
            end: 'latest',
            start: 1,
            style: 'ticks',
        };

        let res = await safeSend(this.api, { ...historyRequest, subscribe: 1 });
        // Another part of the app already streams this market: its ticks still reach onMessage.
        if (res.error?.code === 'AlreadySubscribed') res = await safeSend(this.api, historyRequest);

        const streamId = (res.subscription?.id as string | undefined) ?? null;
        if (generation !== entry.generation || this.entries.get(symbol) !== entry) {
            if (streamId) void safeSend(this.api, { forget: streamId });
            return;
        }
        entry.streamId = streamId;
        if (res.error) return; // the watchdog retries

        const pip = Number(res.pip_size ?? 2);
        const prices: number[] = (res.history?.prices ?? []).map(Number);
        const times: number[] = (res.history?.times ?? []).map(Number);
        entry.snap = {
            prices,
            digits: prices.map(p => getLastDigit(p, pip)),
            pip,
            epoch: times.length ? times[times.length - 1] : 0,
        };
        entry.loaded = true;
        entry.lastTickAt = Date.now();

        const pending = entry.pending;
        entry.pending = [];
        pending.forEach(t => this.applyTick(entry, t.epoch, t.price, t.pip, false));
        this.emit(entry);
    }

    private onMessage(data: ApiResponse) {
        if (data?.msg_type !== 'tick' || !data.tick) return;
        const entry = this.entries.get(data.tick.symbol);
        if (!entry) return;
        const price = Number(data.tick.quote);
        const epoch = Number(data.tick.epoch);
        if (!Number.isFinite(price) || !Number.isFinite(epoch)) return;
        const pip = Number(data.tick.pip_size ?? entry.snap.pip);
        entry.lastTickAt = Date.now();
        if (!entry.loaded) {
            entry.pending.push({ epoch, price, pip });
            return;
        }
        this.applyTick(entry, epoch, price, pip, true);
    }

    private applyTick(entry: StreamEntry, epoch: number, price: number, pip: number, notify: boolean) {
        if (epoch <= entry.snap.epoch) return;
        const keep = MAX_HISTORY - 1;
        entry.snap = {
            prices: [...entry.snap.prices.slice(-keep), price],
            digits: [...entry.snap.digits.slice(-keep), getLastDigit(price, pip)],
            pip,
            epoch,
        };
        if (notify) this.emit(entry);
    }

    private emit(entry: StreamEntry) {
        entry.listeners.forEach(listener => listener(entry.snap));
    }

    private restartStaleStreams() {
        const now = Date.now();
        this.entries.forEach((entry, symbol) => {
            if (now - entry.lastTickAt < STALE_STREAM_MS) return;
            if (entry.streamId) void safeSend(this.api, { forget: entry.streamId });
            entry.streamId = null;
            void this.start(symbol, entry);
        });
    }
}

type Waiter = {
    resolve: (poc: ApiResponse | null) => void;
    checkAt: number;
    giveUpAt: number;
};

/**
 * Follows contracts bought by the page until they settle.
 * Uses the open-contract stream, and fetches a contract directly when its update is late.
 */
export class ContractTracker {
    private waiters = new Map<number, Waiter>();
    private early = new Map<number, ApiResponse>(); // updates that arrived before the buy response
    private messageSub: any;
    private streamId: string | null = null;
    private disposed = false;
    private poller: ReturnType<typeof setInterval>;

    constructor(
        private api: any,
        private onUpdate: (poc: ApiResponse, isSold: boolean) => void
    ) {
        this.messageSub = api.onMessage?.().subscribe(({ data }: { data: ApiResponse }) => {
            if (data?.msg_type === 'proposal_open_contract' && data.proposal_open_contract) {
                this.handle(data.proposal_open_contract);
            }
        });
        void (async () => {
            const res = await safeSend(api, { proposal_open_contract: 1, subscribe: 1 });
            const id = (res.subscription?.id as string | undefined) ?? null;
            if (this.disposed) {
                if (id) void safeSend(api, { forget: id });
            } else {
                this.streamId = id;
            }
        })();
        this.poller = setInterval(() => this.poll(), POLL_MS);
    }

    /** Resolves with the settled contract, or null if it never reported back. */
    track(contractId: number, durationTicks: number, tickMs: number): Promise<ApiResponse | null> {
        return new Promise(resolve => {
            const now = Date.now();
            this.waiters.set(contractId, {
                resolve,
                checkAt: now + durationTicks * tickMs + SETTLE_GRACE_MS,
                giveUpAt: now + durationTicks * tickMs + GIVE_UP_MS,
            });
            const buffered = this.early.get(contractId);
            if (buffered) {
                this.early.delete(contractId);
                this.handle(buffered);
            }
        });
    }

    dispose() {
        this.disposed = true;
        clearInterval(this.poller);
        this.messageSub?.unsubscribe?.();
        if (this.streamId) void safeSend(this.api, { forget: this.streamId });
        this.waiters.forEach(w => w.resolve(null));
        this.waiters.clear();
    }

    private handle(poc: ApiResponse) {
        const id = Number(poc.contract_id);
        if (!id) return;
        const waiter = this.waiters.get(id);
        if (!waiter) {
            this.early.set(id, poc);
            if (this.early.size > 200) this.early.delete(this.early.keys().next().value as number);
            return;
        }
        const sold = isSoldContract(poc);
        this.onUpdate(poc, sold);
        if (sold) {
            this.waiters.delete(id);
            waiter.resolve(poc);
        }
    }

    private poll() {
        const now = Date.now();
        this.waiters.forEach((waiter, id) => {
            if (waiter.giveUpAt <= now) {
                this.waiters.delete(id);
                waiter.resolve(null);
            } else if (waiter.checkAt <= now) {
                waiter.checkAt = now + RECHECK_MS;
                void safeSend(this.api, { proposal_open_contract: 1, contract_id: id }, 6000).then(res => {
                    if (res.proposal_open_contract?.contract_id) this.handle(res.proposal_open_contract);
                });
            }
        });
    }
}
