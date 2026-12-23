import clsx from 'clsx';
import { observer } from 'mobx-react-lite';
import { api_base } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import { DerivWSAccountsService } from '@/services/derivws-accounts.service';
import { getShowAsDisplayAccount } from '@/utils/special-accounts-config';
import { localize } from '@deriv-com/translations';
import { AccountSwitcher as UIAccountSwitcher } from '@deriv-com/ui';
import AccountSwitcherFooter from './account-swticher-footer';
import { TDemoAccounts } from './types';
import { AccountSwitcherDivider } from './utils';

const waitForDemoSocket = async (loginId: string, maxAttempts = 20) => {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const current = (api_base.account_info as { loginid?: string } | undefined)?.loginid;
        if (api_base?.is_authorized && current === loginId) return true;
        await new Promise(resolve => setTimeout(resolve, 250));
    }
    const current = (api_base.account_info as { loginid?: string } | undefined)?.loginid;
    return Boolean(api_base?.is_authorized && current === loginId);
};

const DemoAccounts = observer(({
    tabs_labels,
    modifiedVRTCRAccountList,
    switchAccount,
    activeLoginId,
    oAuthLogout,
    is_logging_out,
}: TDemoAccounts) => {
    const rootStore = useStore();
    const client = rootStore?.client;
    const isRotDisplayed = Boolean(getShowAsDisplayAccount());

    const handleResetBalance = async (loginId: string) => {
        if (!client) return;

        const targetApiLoginId = DerivWSAccountsService.resolveDemoAccountIdForReset(loginId);
        if (!targetApiLoginId) return;

        const currentApiLoginId =
            (api_base.account_info as { loginid?: string } | undefined)?.loginid ||
            (typeof window !== 'undefined' ? localStorage.getItem('active_loginid') : null);

        try {
            if (currentApiLoginId !== targetApiLoginId) {
                await switchAccount(loginId as unknown as number);
                await waitForDemoSocket(targetApiLoginId);
            }

            await DerivWSAccountsService.resetDemoBalanceAndRefreshClient(
                client,
                targetApiLoginId,
                activeLoginId || targetApiLoginId
            );
        } catch (error) {
            console.error('[RESET BALANCE] Error resetting balance:', error);
        }
    };

    return (
        <>
            <UIAccountSwitcher.AccountsPanel
                isOpen
                title={localize('Deriv account')}
                className='account-switcher-panel'
                key={tabs_labels.demo.toLowerCase()}
            >
                {modifiedVRTCRAccountList &&
                    modifiedVRTCRAccountList.map(account => {
                        const shouldShowResetButton = account.isVirtual && !isRotDisplayed;

                        return (
                            <span
                                className={clsx('account-switcher__item', {
                                    'account-switcher__item--disabled': account.is_disabled,
                                })}
                                key={account.loginid}
                            >
                                <UIAccountSwitcher.AccountsItem
                                    account={account}
                                    onSelectAccount={() => {
                                        if (!account.is_disabled) switchAccount(account.loginid);
                                    }}
                                    onResetBalance={
                                        shouldShowResetButton ? () => handleResetBalance(String(account.loginid)) : undefined
                                    }
                                />
                            </span>
                        );
                    })}
            </UIAccountSwitcher.AccountsPanel>
            <AccountSwitcherDivider />
            <AccountSwitcherFooter loginid={activeLoginId} oAuthLogout={oAuthLogout} is_logging_out={is_logging_out} />
        </>
    );
});

export default DemoAccounts;
