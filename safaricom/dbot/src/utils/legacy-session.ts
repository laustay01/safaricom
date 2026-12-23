/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Logins made with older versions of the app stored account tokens under different keys
 * (`accountsList`, `clientAccounts`, or Deriv's `client.accounts`) and sometimes no `authToken`
 * or `active_loginid`. This rebuilds the keys the current app reads, so those visitors are
 * recognised as logged in instead of being sent back to the login screen.
 */

const readJson = (key: string): Record<string, any> => {
    try {
        const value = JSON.parse(localStorage.getItem(key) || '{}');
        return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch {
        return {};
    }
};

const isUsable = (value: unknown): value is string =>
    typeof value === 'string' && value.trim() !== '' && value !== 'null' && value !== 'undefined';

const isV2Session = () => {
    try {
        const raw = sessionStorage.getItem('auth_info') || localStorage.getItem('auth_info');
        return !!(raw && JSON.parse(raw)?.access_token);
    } catch {
        return false;
    }
};

/** Collects loginid -> token from every storage format the app has used. */
export const getLegacyTokens = (): Record<string, string> => {
    const tokens: Record<string, string> = {};
    const addFromAccounts = (accounts: Record<string, any>) => {
        Object.entries(accounts).forEach(([loginid, account]) => {
            const token = typeof account === 'string' ? account : account?.token;
            if (isUsable(token) && !tokens[loginid]) tokens[loginid] = token;
        });
    };
    addFromAccounts(readJson('accountsList'));
    addFromAccounts(readJson('clientAccounts'));
    addFromAccounts(readJson('client.accounts'));
    return tokens;
};

/** True when an old-style login with a usable token is saved on this device. */
export const hasLegacySession = (): boolean => {
    try {
        return Object.keys(getLegacyTokens()).length > 0;
    } catch {
        return false;
    }
};

/** Fills in `accountsList`, `active_loginid` and `authToken` from an old login. Safe to call repeatedly. */
export const restoreLegacySession = (): void => {
    try {
        // V2 OAuth sessions deliberately run without `authToken`; leave them alone.
        if (isV2Session()) return;

        const tokens = getLegacyTokens();
        const loginids = Object.keys(tokens);
        if (!loginids.length) return;

        // Keep `accountsList` complete so every part of the app can find each account's token.
        const accountsList = readJson('accountsList');
        let changed = false;
        loginids.forEach(loginid => {
            if (!isUsable(accountsList[loginid])) {
                accountsList[loginid] = tokens[loginid];
                changed = true;
            }
        });
        if (changed) localStorage.setItem('accountsList', JSON.stringify(accountsList));

        // Pick the account the visitor last used, else a real account, else any.
        const saved = [localStorage.getItem('active_loginid'), localStorage.getItem('client.loginid')].find(
            id => isUsable(id) && tokens[id as string]
        );
        const loginid = saved || loginids.find(id => !/^VR/i.test(id)) || loginids[0];

        if (localStorage.getItem('active_loginid') !== loginid) localStorage.setItem('active_loginid', loginid);

        // Never overwrite a token a newer login wrote; only fill it when missing.
        if (!isUsable(localStorage.getItem('authToken'))) localStorage.setItem('authToken', tokens[loginid]);
    } catch {
        // Storage unavailable (private mode, blocked): the normal login flow still works.
    }
};
