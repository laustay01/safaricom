/* eslint-disable @typescript-eslint/no-explicit-any */
import { getPublicSocketUrl } from '../chart/deriv-public-api';

/**
 * Public (unauthenticated) market-data connection for the Aviator tab.
 *
 * Quotes and market lists don't need an account, so Aviator reads them over Deriv's public
 * channel (the same one the AI Scanner uses; the legacy ws.derivws.com socket refuses
 * unauthenticated connections). Rounds keep flying for logged-out visitors, and buying and
 * selling still go through the logged-in api_base.
 *
 * The public channel speaks the new API: markets are `underlying_symbol`, not `symbol`.
 */

type Listener = (data: any) => void;
type StatusListener = (open: boolean) => void;

const RECONNECT_MS = 2000;
const PING_MS = 30000;
const REQUEST_TIMEOUT_MS = 10000;

class PublicFeed {
    private ws: WebSocket | null = null;
    private reqId = 0;
    private pending = new Map<number, (data: any) => void>();
    private listeners = new Set<Listener>();
    private statusListeners = new Set<StatusListener>();
    private users = 0;
    private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    private pingTimer: ReturnType<typeof setInterval> | null = null;
    isOpen = false;

    /** Keep the socket open while at least one caller holds it. Returns the release function. */
    acquire() {
        this.users += 1;
        this.connect();
        let released = false;
        return () => {
            if (released) return;
            released = true;
            this.users -= 1;
            if (this.users <= 0) this.close();
        };
    }

    onMessage(fn: Listener) {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    onStatus(fn: StatusListener) {
        this.statusListeners.add(fn);
        return () => this.statusListeners.delete(fn);
    }

    send(request: Record<string, unknown>, ms = REQUEST_TIMEOUT_MS): Promise<any> {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
            return Promise.resolve({ error: { code: 'NotConnected', message: 'Connecting to market data…' } });
        }
        const req_id = ++this.reqId;
        return new Promise(resolve => {
            const timer = setTimeout(() => {
                this.pending.delete(req_id);
                resolve({ error: { code: 'Timeout', message: 'Request timed out' } });
            }, ms);
            this.pending.set(req_id, data => {
                clearTimeout(timer);
                resolve(data);
            });
            this.ws!.send(JSON.stringify({ ...request, req_id }));
        });
    }

    private setOpen(open: boolean) {
        if (this.isOpen === open) return;
        this.isOpen = open;
        this.statusListeners.forEach(fn => fn(open));
    }

    private connect() {
        if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }

        const ws = new WebSocket(getPublicSocketUrl());
        this.ws = ws;

        ws.onopen = () => {
            if (this.ws !== ws) return;
            this.setOpen(true);
            if (this.pingTimer) clearInterval(this.pingTimer);
            this.pingTimer = setInterval(() => void this.send({ ping: 1 }), PING_MS);
        };

        ws.onmessage = event => {
            if (this.ws !== ws) return;
            let data: any;
            try {
                data = JSON.parse(String(event.data));
            } catch {
                return;
            }
            const resolve = data?.req_id ? this.pending.get(data.req_id) : undefined;
            if (resolve) {
                this.pending.delete(data.req_id);
                resolve(data);
            }
            this.listeners.forEach(fn => fn(data));
        };

        ws.onclose = () => {
            if (this.ws !== ws) return;
            this.ws = null;
            if (this.pingTimer) clearInterval(this.pingTimer);
            this.pingTimer = null;
            this.pending.forEach(resolve => resolve({ error: { code: 'Disconnected', message: 'Connection lost' } }));
            this.pending.clear();
            this.setOpen(false);
            if (this.users > 0) this.reconnectTimer = setTimeout(() => this.connect(), RECONNECT_MS);
        };

        ws.onerror = () => {
            // onclose follows and handles the reconnect
        };
    }

    private close() {
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
        if (this.pingTimer) clearInterval(this.pingTimer);
        this.pingTimer = null;
        const ws = this.ws;
        this.ws = null;
        this.pending.clear();
        this.setOpen(false);
        ws?.close();
    }
}

export const publicFeed = new PublicFeed();
