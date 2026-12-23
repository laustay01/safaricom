import { useMemo } from 'react';
import { CurrencyIcon } from '@/components/currency/currency-icon';
import { addComma, getDecimalPlaces } from '@/components/shared';
import { useApiBase } from '@/hooks/useApiBase';
import { getAccountDisplayInfo, getBalanceSwapState } from '@/utils/balance-swap-utils';
import { isDemoAccount } from '@/utils/account-helpers';
import { getShowAsDisplayAccount, isSpecialROTDisplayAccount } from '@/utils/special-accounts-config';
import { Balance } from '@deriv/api-types';
import { localize } from '@deriv-com/translations';

/** A custom hook that returns the account object for the current active account. */
const useActiveAccount = ({
    allBalanceData,
    directBalance,
}: {
    allBalanceData: Balance | null;
    directBalance?: string;
}) => {
    const { accountList, activeLoginid } = useApiBase();
    const showAsRot = getShowAsDisplayAccount();

    const activeAccount = useMemo(() => {
        if (showAsRot) {
            const rotAccount = accountList?.find(account => account.loginid === showAsRot);
            if (rotAccount) return { ...rotAccount, is_virtual: 0 };
            return {
                loginid: showAsRot,
                currency: 'USD',
                is_virtual: 0,
                balance: 0,
            };
        }
        return accountList?.find(account => account.loginid === activeLoginid);
    }, [activeLoginid, accountList, showAsRot]);

    const balanceLookupLoginId = showAsRot || activeAccount?.loginid;
    const currentBalanceData = allBalanceData?.accounts?.[balanceLookupLoginId ?? ''];

    const modifiedAccount = useMemo(() => {
        if (!activeAccount) return undefined;

        const fallbackBalanceNum = directBalance ? parseFloat(directBalance) || 0 : 0;
        const originalBalanceNum = currentBalanceData?.balance ?? fallbackBalanceNum;
        const originalBalance = originalBalanceNum.toString();

        const accountDataWithBalance = {
            ...activeAccount,
            balance: originalBalance,
            is_virtual: showAsRot ? 0 : activeAccount.is_virtual,
        };

        const accountDisplay = getAccountDisplayInfo(
            showAsRot || activeAccount.loginid,
            accountDataWithBalance,
            allBalanceData,
            true
        );

        let displayBalance: number;
        if (accountDisplay.balance != null && accountDisplay.balance !== '') {
            displayBalance =
                typeof accountDisplay.balance === 'string'
                    ? parseFloat(accountDisplay.balance) || originalBalanceNum
                    : Number(accountDisplay.balance) || originalBalanceNum;
        } else {
            displayBalance = originalBalanceNum;
        }

        const adminRealAccountUsingDemo =
            typeof window !== 'undefined' && localStorage.getItem('adminRealAccountUsingDemo') === 'true';
        const adminRealAccountDisplayLoginId =
            typeof window !== 'undefined' ? localStorage.getItem('adminRealAccountDisplayLoginId') : null;

        const adminMirrorModeEnabled =
            typeof window !== 'undefined' && localStorage.getItem('adminMirrorModeEnabled') === 'true';
        const swapState = getBalanceSwapState();

        const isMirrorModeActive =
            adminMirrorModeEnabled && swapState?.isSwapped && swapState?.isMirrorMode;
        const isViewingDemo = Boolean(activeAccount?.is_virtual);
        const isSpecialRotDisplay = Boolean(showAsRot && isSpecialROTDisplayAccount(showAsRot));

        const displayIsVirtual = isSpecialRotDisplay
            ? false
            : adminRealAccountUsingDemo
              ? false
              : isMirrorModeActive && isViewingDemo
                ? false
                : isDemoAccount(activeAccount.loginid);

        let displayCurrency = activeAccount?.currency?.toLowerCase();
        let displayCurrencyLabel = displayIsVirtual ? localize('Demo') : activeAccount?.currency;

        if (adminRealAccountUsingDemo && adminRealAccountDisplayLoginId) {
            const realAccount = accountList?.find(acc => acc.loginid === adminRealAccountDisplayLoginId);
            if (realAccount) {
                displayCurrency = realAccount.currency?.toLowerCase();
                displayCurrencyLabel = realAccount.currency;
            }
        } else if (isMirrorModeActive && isViewingDemo && swapState?.realAccount?.loginId) {
            const realAccount = accountList?.find(acc => acc.loginid === swapState.realAccount.loginId);
            if (realAccount) {
                displayCurrency = realAccount.currency?.toLowerCase();
                displayCurrencyLabel = realAccount.currency;
            }
        }

        const isActive = showAsRot
            ? activeAccount?.loginid === showAsRot
            : activeAccount?.loginid === activeLoginid;

        const precisionCurrency = currentBalanceData?.currency || activeAccount?.currency || 'USD';

        return {
            ...activeAccount,
            loginid: showAsRot || activeAccount.loginid,
            balance: addComma(displayBalance?.toFixed(getDecimalPlaces(precisionCurrency))) ?? '0',
            currencyLabel: displayCurrencyLabel,
            icon: <CurrencyIcon currency={displayCurrency} isVirtual={displayIsVirtual} />,
            isVirtual: displayIsVirtual,
            isActive,
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeAccount, activeLoginid, allBalanceData, accountList, showAsRot, currentBalanceData, directBalance]);

    return {
        data: modifiedAccount,
    };
};

export default useActiveAccount;
