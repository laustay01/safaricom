/**
 * Last account + balance shown in the header, kept in localStorage so a reload, a new tab or a
 * restarted browser can show it straight away while the session is being restored. The live
 * value replaces it as soon as the account is authorized.
 */

import { isSessionExpired } from '@/utils/silent-relogin';

const SNAPSHOT_KEY = 'header_balance_snapshot';
// Older than this and the number is more likely to mislead than help
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export type THeaderBalanceSnapshot = {
    loginid: string;
    /** Already formatted for display, e.g. "10,000.00" */
    balance: string;
    currency: string;
    currencyLabel?: string;
    isVirtual: boolean;
    saved_at: number;
};

/** True when a login is saved in this browser, so a session restore is (or will be) under way. */
export const hasSavedLogin = (): boolean => {
    try {
        const token = localStorage.getItem('authToken');
        return (
            (localStorage.getItem('auth_mode') === 'v2' && !!localStorage.getItem('auth_info')) ||
            (!!token && token !== 'null')
        );
    } catch {
        return false;
    }
};

export const saveHeaderBalanceSnapshot = (snapshot: Omit<THeaderBalanceSnapshot, 'saved_at'>): void => {
    if (!snapshot.loginid || !snapshot.balance) return;
    try {
        localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ ...snapshot, saved_at: Date.now() }));
    } catch {
        // Storage full or blocked: the header just waits for the live balance
    }
};

/** The saved snapshot, only while a saved login exists and it belongs to the account being restored. */
export const readHeaderBalanceSnapshot = (): THeaderBalanceSnapshot | null => {
    if (!hasSavedLogin()) return null;
    // The saved login couldn't be renewed: offer a normal login rather than a frozen account
    if (isSessionExpired()) return null;
    try {
        const snapshot = JSON.parse(localStorage.getItem(SNAPSHOT_KEY) || 'null') as THeaderBalanceSnapshot | null;
        if (!snapshot?.loginid || !snapshot.balance) return null;
        if (Date.now() - (snapshot.saved_at || 0) > MAX_AGE_MS) return null;
        const expected = localStorage.getItem('show_as_rot') || localStorage.getItem('active_loginid');
        if (expected && expected !== 'null' && expected.toUpperCase() !== snapshot.loginid.toUpperCase()) {
            // Belongs to another account (e.g. the user switched); showing it would be wrong
            return null;
        }
        return snapshot;
    } catch {
        return null;
    }
};

export const clearHeaderBalanceSnapshot = (): void => {
    try {
        localStorage.removeItem(SNAPSHOT_KEY);
    } catch {
        // ignore
    }
};
