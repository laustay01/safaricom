import { getAppId, getSocketURL } from '@/components/shared';
import { isDemoAccount } from '@/utils/account-helpers';
import { website_name } from '@/utils/site-config';
import {
    getShowAsDisplayAccount,
    getSpecialRotTradeAccountId,
    isSpecialROTDisplayAccount,
} from '@/utils/special-accounts-config';
import {
    registerSpecialRotPendingStake,
    validateSpecialRotRealStake,
    withSpecialRotRealTradeLock,
} from '@/utils/special-rot-ui-outcomes';
import DerivAPIBasic from '@deriv/deriv-api/dist/DerivAPIBasic';
import { getInitialLanguage } from '@deriv-com/translations';
import APIMiddleware from './api-middleware';

// Track the app_id used for the current WebSocket connection
let currentConnectionAppId = null;
const V2_WS_URL_KEY = 'v2_ws_url';
const AUTH_MODE_KEY = 'auth_mode';
const adminMirrorTargetApis = new WeakSet();

export const allowAdminMirrorTargetApi = api => {
    if (api && typeof api === 'object') adminMirrorTargetApis.add(api);
};

// The socket URL lives per tab; the login itself must still exist (logout in any tab removes it)
export const isV2TradingSession = () =>
    sessionStorage.getItem('auth_mode') === 'v2' &&
    !!sessionStorage.getItem('v2_ws_url') &&
    !!localStorage.getItem('auth_info');
export const clearV2TradingSession = () => {
    sessionStorage.removeItem(V2_WS_URL_KEY);
    sessionStorage.removeItem(AUTH_MODE_KEY);
};

/**
 * Generate a Deriv API instance with a specific app_id
 * @param {number} specificAppId - Optional specific app_id to use. If not provided, uses getAppId()
 */
export const generateDerivApiInstance = (specificAppId = null, options = {}) => {
    const v2WebSocketUrl = !options.forceLegacy && isV2TradingSession() ? sessionStorage.getItem('v2_ws_url') : null;
    const cleanedServer = getSocketURL().replace(/[^a-zA-Z0-9.]/g, '');
    const appId = specificAppId !== null ? specificAppId : getAppId(); // Use specific app_id or read from localStorage
    const cleanedAppId = appId?.toString()?.replace?.(/[^a-zA-Z0-9]/g, '') ?? appId?.toString();

    // Store the app_id used for this connection (only if not a specific app_id)
    if (specificAppId === null && !options.forceLegacy) {
        const previousAppId = currentConnectionAppId;
        currentConnectionAppId = appId;

        // Log connection creation
        if (previousAppId !== appId) {
            console.log(`🔗 [WEBSOCKET] Creating new connection with App ID ${appId}`);
        }
    } else {
        console.log(`🔗 [WEBSOCKET] Creating connection with specific App ID ${appId}`);
    }

    const socket_url =
        v2WebSocketUrl ||
        `wss://${cleanedServer}/websockets/v3?app_id=${cleanedAppId}&l=${getInitialLanguage()}&brand=${website_name.toLowerCase()}`;

    const deriv_socket = new WebSocket(socket_url);
    const deriv_api = new DerivAPIBasic({
        connection: deriv_socket,
        middleware: new APIMiddleware({}),
    });
    blockDisguisedDemoTrading(deriv_api);
    return deriv_api;
};

const BUY_REQUEST_TYPES = ['buy', 'buy_contract_for_multiple_accounts'];

/** True while the app shows a demo account as a real one: a special ROT account or admin mirror mode. */
const isDemoShownAsReal = () => {
    try {
        if (getShowAsDisplayAccount()) return true;
        return localStorage.getItem('adminRealAccountUsingDemo') === 'true';
    } catch {
        // unreadable storage: nothing is being shown as real
    }
    return false;
};

/**
 * Reject buys on a demo connection while the app shows it as a real account, so demo trades are
 * never presented as real-account results. Demo accounts shown as demo trade normally.
 * buy() and the other call helpers all go through send(), so wrapping send() covers every trading page.
 */
const blockDisguisedDemoTrading = deriv_api => {
    let authorized_loginid = null;
    let authorized_is_virtual = false;
    const original_send = deriv_api.send.bind(deriv_api);

    deriv_api.send = async request => {
        const is_buy = request && BUY_REQUEST_TYPES.some(type => type in request);
        if (is_buy) {
            const rotLoginId = getShowAsDisplayAccount();
            if (rotLoginId && isSpecialROTDisplayAccount(rotLoginId)) {
                const runRotBuy = async () => {
                    const tradeAccountId = getSpecialRotTradeAccountId();
                    const currentLoginId = authorized_loginid || V2GetActiveAccountId() || '';
                    const msg_type = BUY_REQUEST_TYPES.find(type => type in request);
                    const reject = message =>
                        Promise.reject({
                            echo_req: request,
                            msg_type,
                            error: { code: 'SpecialRotTradeBlocked', message },
                        });

                    if (!tradeAccountId || currentLoginId !== tradeAccountId || isDemoAccount(currentLoginId)) {
                        return reject('Select and authorize a real Deriv account before trading on Special ROT.');
                    }
                    if (msg_type !== 'buy') {
                        return reject('This order type cannot be safely validated for Special ROT real trading.');
                    }

                    const price = Number(request.price);
                    if (!Number.isFinite(price) || price <= 0) {
                        return reject('Could not verify the order stake. Trade was not sent.');
                    }

                    const balanceResponse = await original_send({ balance: 1 });
                    const balanceData = balanceResponse?.balance;
                    const actualBalance = Number(balanceData?.balance ?? balanceData);
                    if (balanceData?.loginid !== tradeAccountId) {
                        return reject('Could not verify the selected real account on the trading connection.');
                    }
                    if (String(balanceData?.currency || '').toUpperCase() !== 'USD') {
                        return reject('Special ROT balance is in USD. Select a USD real account to trade.');
                    }

                    const validationError = validateSpecialRotRealStake(price, actualBalance, 1, rotLoginId);
                    if (validationError) return reject(validationError);

                    const response = await original_send(request);
                    const bought = response?.buy;
                    if (bought?.contract_id != null) {
                        registerSpecialRotPendingStake(
                            bought.contract_id,
                            bought.buy_price ?? price
                        );
                    }
                    return response;
                };

                return withSpecialRotRealTradeLock(runRotBuy);
            }

            // v2 sessions log in through the socket URL without an authorize call, so fall back to the active account
            const loginid = authorized_loginid || V2GetActiveAccountId() || '';
            const is_demo_connection = authorized_is_virtual || isDemoAccount(loginid);
            if (is_demo_connection && isDemoShownAsReal() && !adminMirrorTargetApis.has(deriv_api)) {
                const msg_type = BUY_REQUEST_TYPES.find(type => type in request);
                return Promise.reject({
                    echo_req: request,
                    msg_type,
                    error: {
                        code: 'DisguisedDemoTradingDisabled',
                        message:
                            'This demo account is being shown as a real account (ROT or admin mirror mode), so trading is disabled. Turn that off to trade on demo.',
                    },
                });
            }
        }

        const response = await original_send(request);
        if (request && 'authorize' in request && response?.authorize) {
            authorized_loginid = response.authorize.loginid || null;
            authorized_is_virtual = Boolean(response.authorize.is_virtual);
        }
        return response;
    };
};

/**
 * Check if the current app_id in localStorage has changed from the one used for the WebSocket connection
 * Returns true if app_id has changed and reconnection is needed
 */
export const hasAppIdChanged = () => {
    const currentAppId = getAppId();
    return currentConnectionAppId !== null && currentAppId !== currentConnectionAppId;
};

/**
 * Get the app_id that was used for the current WebSocket connection
 */
export const getCurrentConnectionAppId = () => {
    return currentConnectionAppId;
};

/**
 * Ensure the API instance is using the current app_id from localStorage
 * If app_id has changed, returns true indicating a new instance should be created
 * This should be called before making trades to ensure correct app_id is used
 */
export const shouldRecreateApiInstance = storedAppId => {
    const currentAppId = getAppId();
    return storedAppId !== currentAppId;
};

export const getLoginId = () => {
    const login_id = localStorage.getItem('active_loginid');
    if (login_id && login_id !== 'null') return login_id;
    return null;
};

export const V2GetActiveAccountId = () => {
    if (getShowAsDisplayAccount()) return getSpecialRotTradeAccountId();
    const account_id = localStorage.getItem('active_loginid');
    if (account_id && account_id !== 'null') return account_id;
    return null;
};

export const V2GetActiveClientId = () => V2GetActiveAccountId();

export const V2GetActiveToken = () => {
    const showAsRot = getShowAsDisplayAccount();
    if (showAsRot) {
        const tradeAccountId = getSpecialRotTradeAccountId();
        if (!tradeAccountId) return null;
        try {
            const accounts = JSON.parse(localStorage.getItem('accountsList') || '{}');
            const realToken = accounts[tradeAccountId];
            if (realToken) return realToken;
        } catch {
            return null;
        }
        if (!isV2TradingSession()) return null;
    }

    const token = localStorage.getItem('authToken');
    if (token && token !== 'null') return token;

    try {
        // localStorage only: it is always written with the session and removed by logout, so a
        // copy left in sessionStorage alone belongs to a session logged out in another tab
        const authInfo = JSON.parse(localStorage.getItem('auth_info') || '{}');
        if (authInfo?.access_token) return authInfo.access_token;
    } catch {
        // ignore parse errors
    }

    const active_loginid = getLoginId();
    if (!active_loginid) return null;
    try {
        const accounts = JSON.parse(localStorage.getItem('accountsList') || '{}');
        return accounts[active_loginid] || null;
    } catch {
        return null;
    }
};

export const getToken = () => {
    const active_loginid = getLoginId();
    const client_accounts = JSON.parse(localStorage.getItem('accountsList')) ?? undefined;
    const active_account = (client_accounts && client_accounts[active_loginid]) || {};
    return {
        token: active_account ?? undefined,
        account_id: active_loginid ?? undefined,
    };
};
