import { useEffect } from 'react';
import { observer as globalObserver } from '@/external/bot-skeleton/utils/observer';

/**
 * InvalidToken from a V2 OTP session must not restart OAuth — that is the
 * special-ROT refresh loop. Legacy sessions still need a one-shot re-login.
 */
export const useInvalidTokenHandler = (): { unregisterHandler: () => void } => {
    const handleInvalidToken = async () => {
        if (sessionStorage.getItem('auth_mode') === 'v2') return;
        if (sessionStorage.getItem('oauth_retrigger_lock') === '1') return;
        sessionStorage.setItem('oauth_retrigger_lock', '1');

        try {
            const { generateOAuthURL } = await import('@/components/shared');
            const oauthUrl = await generateOAuthURL();
            if (oauthUrl) {
                window.location.replace(oauthUrl);
            }
        } catch {
            sessionStorage.removeItem('oauth_retrigger_lock');
        }
    };

    useEffect(() => {
        globalObserver.register('InvalidToken', handleInvalidToken);

        return () => {
            globalObserver.unregister('InvalidToken', handleInvalidToken);
        };
    }, []);

    return {
        unregisterHandler: () => {
            globalObserver.unregister('InvalidToken', handleInvalidToken);
        },
    };
};

export default useInvalidTokenHandler;
