import { api_base } from '@/external/bot-skeleton';
import { DerivWSAccountsService } from '@/services/derivws-accounts.service';
import { isDemoAccount } from '@/utils/account-helpers';
import { OAuthTokenExchangeService } from '@/services/oauth-token-exchange.service';
import {
    getShowAsDisplayAccount,
    getSpecialRotTradeAccountId,
    isSpecialROTDisplayAccount,
    setSpecialRotTradeAccountId,
} from '@/utils/special-accounts-config';

const isV2AuthMode = (): boolean =>
    sessionStorage.getItem('auth_mode') === 'v2' || localStorage.getItem('auth_mode') === 'v2';

const waitForApiAuthorized = async (accountId: string, maxAttempts = 15): Promise<boolean> => {
    let attempts = 0;
    while (attempts < maxAttempts) {
        const authorizedLoginId = String(
            (api_base.account_info as { loginid?: string } | undefined)?.loginid || ''
        ).toUpperCase();
        if (api_base?.is_authorized && authorizedLoginId === accountId.toUpperCase()) return true;
        await new Promise(resolve => setTimeout(resolve, 200));
        attempts += 1;
    }
    return false;
};

export const shouldUseRotTradingApi = (): boolean => {
    const showAsRot = getShowAsDisplayAccount();
    return Boolean(showAsRot && isSpecialROTDisplayAccount(showAsRot));
};

/**
 * Ensures Special ROT trades use the explicitly selected real Deriv account.
 */
export const ensureRotTradingApiReady = async (): Promise<void> => {
    if (!shouldUseRotTradingApi()) return;
    let realAccountId = getSpecialRotTradeAccountId();
    const activeRealAccountId = String(
        localStorage.getItem('active_loginid') ||
            (api_base.account_info as { loginid?: string } | undefined)?.loginid ||
            ''
    ).trim().toUpperCase();
    if (
        activeRealAccountId &&
        !isDemoAccount(activeRealAccountId) &&
        !isSpecialROTDisplayAccount(activeRealAccountId) &&
        activeRealAccountId !== realAccountId
    ) {
        setSpecialRotTradeAccountId(activeRealAccountId);
        realAccountId = getSpecialRotTradeAccountId();
    }
    if (!realAccountId) {
        throw new Error('Select a real Deriv account before trading on Special ROT.');
    }
    if (!api_base?.api) throw new Error('Trading connection is not ready.');

    const currentLoginId = String(
        (api_base.account_info as { loginid?: string } | undefined)?.loginid || ''
    ).toUpperCase();
    if (api_base.is_authorized && currentLoginId === realAccountId) {
        return;
    }

    if (isV2AuthMode()) {
        const authInfo = OAuthTokenExchangeService.getAuthInfo();
        if (!authInfo?.access_token) {
            throw new Error('OAuth session expired. Please log in again.');
        }

        const v2WsUrl = await DerivWSAccountsService.fetchOTPWebSocketURL(authInfo.access_token, realAccountId);
        sessionStorage.setItem('auth_mode', 'v2');
        localStorage.setItem('auth_mode', 'v2');
        sessionStorage.setItem('v2_ws_url', v2WsUrl);
        sessionStorage.setItem('v2_otp_account_id', realAccountId);
        localStorage.setItem('active_loginid', realAccountId);
        await api_base.init(true);

        if (!(await waitForApiAuthorized(realAccountId))) {
            throw new Error('Failed to connect the trading API to the selected real account.');
        }
        return;
    }

    let realToken: string | null = null;
    try {
        const accounts = JSON.parse(localStorage.getItem('accountsList') || '{}') as Record<string, string>;
        realToken = accounts[realAccountId] || null;
    } catch {
        realToken = null;
    }

    if (!realToken) {
        throw new Error('Real account token not found. Please log in again.');
    }

    localStorage.setItem('active_loginid', realAccountId);
    const { authorize, error: authError } = await api_base.api.authorize(realToken);
    if (authError) {
        const message =
            (authError as { message?: string; code?: string }).message ||
            (authError as { message?: string; code?: string }).code || 'Real account authorization failed';
        throw new Error(message);
    }
    if (authorize?.loginid !== realAccountId) {
        throw new Error('Trading API did not authorize the selected real account.');
    }
    api_base.account_info = authorize;
    api_base.account_id = realAccountId;
    api_base.token = realToken;
};
