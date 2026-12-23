/**
 * Keeps logged-in users logged in when their OAuth session can't be renewed.
 *
 * When the server really rejects the session (expired token, no usable refresh token) we send
 * the browser through Deriv's login with prompt=none. If the user is still signed in at Deriv it
 * comes straight back with a new code — no login screen — and the app is logged in again. Only
 * when Deriv answers login_required (signed out there too) is the user shown as logged out.
 *
 * Attempts are rate-limited across reloads so a broken flow can't turn into a redirect loop.
 */
import { clearOAuthSession } from '@/utils/auth-utils';
import { hasExplicitLogout } from '@/utils/logout-sync';

const LAST_ATTEMPT_KEY = 'silent_relogin_at';
const PENDING_KEY = 'silent_relogin_pending';
const EXPIRED_KEY = 'session_expired';
const MIN_INTERVAL_MS = 15 * 60 * 1000;
const FRESH_LOGIN_KEY = 'fresh_login_at';
// A session that dies this soon after its login was never usable: another login can't fix it
const FRESH_LOGIN_WINDOW_MS = 3 * 60 * 1000;
// Same key the login gate reads (hooks/useOAuthCallback LOGIN_ERROR_KEY); not imported to avoid an import cycle
const LOGIN_ERROR_KEY = 'login_error';

const FRESH_LOGIN_FAILURES: Record<string, string> = {
    account_forbidden: 'Deriv refused access to your trading account',
    access_token_unrecoverable: "Deriv didn't accept the new login",
    socket_unauthorized: "Deriv's trading server refused the connection",
};

/** Called when a login (normal or silent) has just completed the code exchange. */
export const markFreshLogin = () => {
    try {
        sessionStorage.setItem(FRESH_LOGIN_KEY, String(Date.now()));
    } catch {
        // ignore
    }
};

/** True once per login: the session is within FRESH_LOGIN_WINDOW_MS of its code exchange. */
const consumeFreshLogin = () => {
    try {
        const at = Number(sessionStorage.getItem(FRESH_LOGIN_KEY) || 0);
        sessionStorage.removeItem(FRESH_LOGIN_KEY);
        return !!at && Date.now() - at < FRESH_LOGIN_WINDOW_MS;
    } catch {
        return false;
    }
};
// One pending "retry when the tab is visible" at a time, however often a dead session is reported
let waiting_for_visible = false;

// Answers to prompt=none that mean "the user has to sign in themselves"
const SIGNED_OUT_ERRORS = ['login_required', 'interaction_required', 'consent_required', 'account_selection_required'];

const canAttempt = () => {
    try {
        const last = Number(localStorage.getItem(LAST_ATTEMPT_KEY) || 0);
        return Date.now() - last >= MIN_INTERVAL_MS;
    } catch {
        return false;
    }
};

/**
 * Try to get a fresh login without showing anything. Returns false when it can't try now
 * (rate limit, hidden tab, a bot running); the session is then marked expired so the UI can
 * offer a normal login instead of a frozen account.
 */
export const trySilentRelogin = async ({
    is_bot_running = false,
    reason,
}: { is_bot_running?: boolean; reason?: string } = {}) => {
    const path = window.location.pathname;
    if (path.includes('callback') || path.includes('endpoint')) return false;
    // The session died right after its login. Going back through Deriv would return the same
    // kind of login and fail the same way, bouncing the user to Deriv and back for nothing:
    // stop here and tell them what failed.
    if (consumeFreshLogin()) {
        try {
            localStorage.setItem(LAST_ATTEMPT_KEY, String(Date.now()));
            sessionStorage.removeItem(PENDING_KEY);
            const what = (reason && FRESH_LOGIN_FAILURES[reason]) || "Deriv couldn't connect your account";
            sessionStorage.setItem(
                LOGIN_ERROR_KEY,
                `You signed in, but ${what}${reason ? ` (${reason})` : ''}. Please try logging in again.`
            );
        } catch {
            // ignore unavailable storage
        }
        markSessionExpired();
        return false;
    }
    // The user logged out on purpose (maybe in another tab): never sign them back in quietly
    if (hasExplicitLogout()) {
        markSessionExpired();
        return false;
    }

    if (is_bot_running || document.visibilityState !== 'visible' || !canAttempt()) {
        // Wait for the tab to be visible instead of navigating a page nobody is looking at
        if (!is_bot_running && document.visibilityState !== 'visible' && canAttempt() && !waiting_for_visible) {
            waiting_for_visible = true;
            const onVisible = () => {
                if (document.visibilityState !== 'visible') return;
                document.removeEventListener('visibilitychange', onVisible);
                waiting_for_visible = false;
                void trySilentRelogin();
            };
            document.addEventListener('visibilitychange', onVisible);
        }
        markSessionExpired();
        return false;
    }

    try {
        localStorage.setItem(LAST_ATTEMPT_KEY, String(Date.now()));
        sessionStorage.setItem(PENDING_KEY, '1');
        const { generateOAuthURL } = await import('@/components/shared');
        const url = await generateOAuthURL('none');
        if (!url) throw new Error('No OAuth URL');
        window.location.replace(url);
        return true;
    } catch {
        sessionStorage.removeItem(PENDING_KEY);
        markSessionExpired();
        return false;
    }
};

export const isSilentReloginPending = () => {
    try {
        return sessionStorage.getItem(PENDING_KEY) === '1';
    } catch {
        return false;
    }
};

/**
 * Called by the OAuth callback. Returns true when the error was the answer to a silent attempt and
 * has been handled (no error message for the user). A "signed out at Deriv" answer ends the
 * session for real; any other error just leaves it expired so the user can log in normally.
 */
export const handleSilentReloginError = (error: string | null): boolean => {
    if (!isSilentReloginPending()) return false;
    sessionStorage.removeItem(PENDING_KEY);
    if (error && SIGNED_OUT_ERRORS.includes(error)) {
        clearOAuthSession();
    }
    markSessionExpired();
    return true;
};

export const onSilentReloginSucceeded = () => {
    try {
        sessionStorage.removeItem(PENDING_KEY);
        sessionStorage.removeItem(EXPIRED_KEY);
    } catch {
        // ignore
    }
};

/** The saved login can't be used right now; the header stops showing it as an active account. */
export const markSessionExpired = () => {
    try {
        sessionStorage.setItem(EXPIRED_KEY, '1');
    } catch {
        // ignore
    }
};

export const isSessionExpired = () => {
    try {
        return sessionStorage.getItem(EXPIRED_KEY) === '1';
    } catch {
        return false;
    }
};

/** A connection authorized successfully: whatever expired earlier is fine again. */
export const clearSessionExpired = () => {
    try {
        sessionStorage.removeItem(EXPIRED_KEY);
    } catch {
        // ignore
    }
};
