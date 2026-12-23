import React from 'react';
import { observer } from 'mobx-react-lite';
import ChunkLoader from '@/components/loader/chunk-loader';
import { redirectToSignUp } from '@/components/shared';
import { useApiBase } from '@/hooks/useApiBase';
import { LOGIN_ERROR_KEY } from '@/hooks/useOAuthCallback';
import { useStore } from '@/hooks/useStore';
import OAuthTokenExchangeService from '@/services/oauth-token-exchange.service';
import { hasLegacySession } from '@/utils/legacy-session';
import { isSessionExpired } from '@/utils/silent-relogin';
import './login-gate.scss';

export type TGateStatus = 'loading' | 'locked' | 'unlocked';

// How long to keep showing "Restoring your session" for a saved login before showing the gate.
// Restore covers several round trips (accounts, OTP, socket, balance) plus retries on a slow
// network, so this is generous; a session the server really rejects ends it sooner (see below).
const SESSION_RESTORE_GRACE_MS = 15000;

/**
 * A saved login exists: an account token (current or from an older app version),
 * or a V2 OAuth session (which deliberately removes authToken). The OAuth token's estimated
 * expiry is ignored on purpose — only the server's answer decides whether it still works.
 * A session already found unusable this tab (see silent-relogin) doesn't count.
 */
export const hasStoredSession = (): boolean => {
    try {
        if (isSessionExpired()) return false;
        const token = localStorage.getItem('authToken');
        return (
            (!!token && token !== 'null' && token !== 'undefined') ||
            hasLegacySession() ||
            OAuthTokenExchangeService.hasStoredAccessToken()
        );
    } catch {
        return false;
    }
};

/**
 * True when the visitor is logged in, or has a saved session that is still being restored.
 * A saved session that fails to authorize (expired or revoked token) counts as logged out.
 * Re-checks when another tab logs in or out, when this tab regains focus, and when the client logs in or out.
 */
export const useIsLoggedIn = (): boolean => {
    const { client } = useStore();
    const gate_status = useLoginGate();
    const is_client_logged_in = !!client?.is_logged_in;
    const [has_session, setHasSession] = React.useState(hasStoredSession);

    React.useEffect(() => {
        const recheck = () => setHasSession(hasStoredSession());
        window.addEventListener('storage', recheck);
        window.addEventListener('focus', recheck);
        return () => {
            window.removeEventListener('storage', recheck);
            window.removeEventListener('focus', recheck);
        };
    }, []);

    React.useEffect(() => {
        setHasSession(hasStoredSession());
    }, [is_client_logged_in]);

    if (is_client_logged_in) return true;
    return has_session && gate_status === 'loading';
};

/**
 * Returns whether the app content should be shown.
 * - 'unlocked': user is logged in
 * - 'loading': a stored token exists and is still being authorized
 * - 'locked': no valid session, the login gate must be shown
 */
export const useLoginGate = (): TGateStatus => {
    const { client } = useStore();
    const { isAuthorizing } = useApiBase();
    const [has_stored_token] = React.useState(hasStoredSession);
    const [is_grace_over, setIsGraceOver] = React.useState(!has_stored_token);

    React.useEffect(() => {
        if (is_grace_over) return;
        const timer = setTimeout(() => setIsGraceOver(true), SESSION_RESTORE_GRACE_MS);
        return () => clearTimeout(timer);
    }, [is_grace_over]);

    if (client?.is_logged_in) return 'unlocked';
    // Re-checked every render (useApiBase re-renders on every auth change): a session marked
    // expired mid-restore drops straight to the gate instead of waiting out the grace period.
    const still_restorable = has_stored_token && hasStoredSession();
    if (still_restorable && (isAuthorizing || !is_grace_over)) return 'loading';
    return 'locked';
};

export const LockBadge = () => (
    <svg className='login-gate__lock-badge' width='12' height='12' viewBox='0 0 24 24' aria-label='Locked'>
        <path
            fill='currentColor'
            d='M17 9V7A5 5 0 0 0 7 7v2a3 3 0 0 0-3 3v7a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-7a3 3 0 0 0-3-3ZM9 7a3 3 0 0 1 6 0v2H9Zm4 9.73V18a1 1 0 0 1-2 0v-1.27a2 2 0 1 1 2 0Z'
        />
    </svg>
);

const iconProps = {
    width: 22,
    height: 22,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
};

type TLoginGateProps = {
    status: TGateStatus;
    onLogin: () => void;
};

/** Returns the last failed-login message once, then clears it. */
export const readLoginError = (): string => {
    try {
        const message = sessionStorage.getItem(LOGIN_ERROR_KEY) || '';
        sessionStorage.removeItem(LOGIN_ERROR_KEY);
        return message;
    } catch {
        return '';
    }
};

const LoginGate = observer(({ status, onLogin }: TLoginGateProps) => {
    const [login_error, setLoginError] = React.useState(readLoginError);

    // A session restore that fails after this mounted saves its message later; pick it up once the gate shows
    React.useEffect(() => {
        if (status === 'locked' && !login_error) {
            const message = readLoginError();
            if (message) setLoginError(message);
        }
    }, [status, login_error]);

    if (status === 'loading') return <ChunkLoader message='Restoring your session...' />;

    return (
        <div className='login-gate'>
            <div className='login-gate__card'>
                <div className='login-gate__icon'>
                    <svg {...iconProps} width={30} height={30}>
                        <rect x='4' y='10' width='16' height='11' rx='2' />
                        <path d='M8 10V7a4 4 0 0 1 8 0v3' />
                        <circle cx='12' cy='15.5' r='0.6' fill='currentColor' />
                    </svg>
                </div>
                <span className='login-gate__eyebrow'>Restricted access</span>
                <h2 className='login-gate__title'>Welcome back.</h2>
                <p className='login-gate__subtitle'>Log in to your Deriv account to unlock this trading tool.</p>
                {login_error && (
                    <p className='login-gate__error' role='alert'>
                        Login failed: {login_error}
                    </p>
                )}
                <button type='button' className='login-gate__login' onClick={onLogin}>
                    Log in to continue
                    <svg {...iconProps} width={20} height={20}>
                        <path d='M5 12h14M13 6l6 6-6 6' />
                    </svg>
                </button>
                <p className='login-gate__signup'>
                    Don&apos;t have an account?{' '}
                    <a
                        href='#'
                        onClick={e => {
                            e.preventDefault();
                            redirectToSignUp();
                        }}
                    >
                        Create one now
                    </a>
                </p>
                <div className='login-gate__perks'>
                    <div>
                        <svg {...iconProps}>
                            <path d='M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6z' />
                            <path d='m9 12 2 2 4-4' />
                        </svg>
                        <span>Secure access</span>
                    </div>
                    <div>
                        <svg {...iconProps}>
                            <path d='M13 2 4 14h7l-1 8 9-12h-7z' />
                        </svg>
                        <span>Real-time sync</span>
                    </div>
                    <div>
                        <svg {...iconProps}>
                            <path d='M4 4v16h16M8 14l3-3 3 3 5-5' />
                        </svg>
                        <span>Pro analytics</span>
                    </div>
                </div>
            </div>
        </div>
    );
});

export default LoginGate;
