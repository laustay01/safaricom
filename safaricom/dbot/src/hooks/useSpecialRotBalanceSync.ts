import React from 'react';
import { SPECIAL_ROT_UI_OUTCOMES_KEY } from '@/utils/special-accounts-config';

/**
 * ROT state lives under per-login keys: `${SPECIAL_ROT_UI_OUTCOMES_KEY}:${loginid}`.
 * A stale format from an earlier build shouldn't be able to break the header,
 * so validate each record and remove only the ones that fail to parse.
 *
 * Header code already tolerates malformed JSON (readState has its own
 * try/catch), but removing the bad record keeps localStorage clean.
 */
export function validateSpecialRotStorage(): void {
    try {
        const toRemove: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (!key) continue;
            if (
                key === SPECIAL_ROT_UI_OUTCOMES_KEY ||
                key.startsWith(`${SPECIAL_ROT_UI_OUTCOMES_KEY}:`)
            ) {
                const raw = localStorage.getItem(key);
                if (!raw) continue;
                try {
                    JSON.parse(raw);
                } catch {
                    toRemove.push(key);
                }
            }
        }
        for (const key of toRemove) localStorage.removeItem(key);
    } catch {
        /* localStorage unavailable */
    }
}

/**
 * Wipe ROT state for one login id, or all logins when called without an
 * argument. Call this only from an explicit "reset" action — never on
 * every page load, or it will erase the seed balance and decided trades.
 */
export function clearRawSpecialRotBalance(loginid?: string): void {
    try {
        if (loginid) {
            localStorage.removeItem(`${SPECIAL_ROT_UI_OUTCOMES_KEY}:${loginid}`);
            return;
        }
        const toRemove: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (!key) continue;
            if (
                key === SPECIAL_ROT_UI_OUTCOMES_KEY ||
                key.startsWith(`${SPECIAL_ROT_UI_OUTCOMES_KEY}:`)
            ) {
                toRemove.push(key);
            }
        }
        for (const key of toRemove) localStorage.removeItem(key);
    } catch {
        /* localStorage unavailable */
    }
}

/**
 * Kept for backward compatibility with `<SpecialRotBalanceSync />`.
 * On mount it validates stored records; it does NOT clear user data.
 */
export function useSpecialRotBalanceSync(): void {
    React.useEffect(() => {
        validateSpecialRotStorage();
    }, []);
}

/** Preserved so existing importers don't break. Always returns null. */
export function getRawSpecialRotBalance(_loginid: string): number | null {
    return null;
}