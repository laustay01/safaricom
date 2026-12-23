type AuthDebugMeta = Record<string, unknown> | undefined;

const isEnabled = () => {
    if (typeof window === 'undefined') return false;
    try {
        const byStorage = localStorage.getItem('debug_auth_flow') === '1';
        const byQuery = new URLSearchParams(window.location.search).get('debug_auth') === '1';
        return byStorage || byQuery;
    } catch {
        return false;
    }
};

const getSnapshot = () => {
    if (typeof window === 'undefined') return {};
    let accountsListCount = 0;
    try {
        const parsed = JSON.parse(localStorage.getItem('accountsList') || '{}');
        accountsListCount = parsed && typeof parsed === 'object' ? Object.keys(parsed).length : 0;
    } catch {
        accountsListCount = 0;
    }

    const cookie = typeof document !== 'undefined' ? document.cookie : '';
    return {
        auth_mode: sessionStorage.getItem('auth_mode'),
        has_auth_info: !!sessionStorage.getItem('auth_info'),
        has_v2_ws_url: !!sessionStorage.getItem('v2_ws_url'),
        active_loginid: localStorage.getItem('active_loginid'),
        has_authToken: !!localStorage.getItem('authToken'),
        accountsList_count: accountsListCount,
        logged_state: cookie.includes('logged_state=true')
            ? 'true'
            : cookie.includes('logged_state=false')
              ? 'false'
              : 'unknown',
    };
};

export const authDebugLog = (event: string, meta?: AuthDebugMeta) => {
    if (!isEnabled()) return;
    try {
        // eslint-disable-next-line no-console
        console.log(`[AUTH DEBUG] ${event}`, {
            ...getSnapshot(),
            ...(meta || {}),
        });
    } catch {
        // never break app flow for debug logs
    }
};

