import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { observer } from 'mobx-react-lite';
import { useDerivAuth } from '@/auth/useDerivAuth';
import { standalone_routes } from '@/components/shared';
import Button from '@/components/shared_ui/button';
import { api_base } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import {
    clearShowAsDisplayAccount,
    getShowAsDisplayAccount,
    getSpecialAccountConfig,
    isSpecialCRAccount,
    setShowAsDisplayAccount,
    SPECIAL_ROT_ACCOUNTS,
    SPECIAL_ROT_UI_OUTCOMES_KEY,
} from '@/utils/special-accounts-config';
import {
    anchorSpecialRotDisplayBalance,
    getSpecialRotUiDisplayBalance,
    getSpecialRotUiSeedBalance,
    isSpecialRotUiActive,
    seedSpecialRotDisplayBalance,
    subscribeToSpecialRotContracts,
} from '@/utils/special-rot-ui-outcomes';
import { StandaloneCircleUserRegularIcon, StandalonePhoneBoldIcon } from '@deriv/quill-icons/Standalone';
import { Localize, useTranslations } from '@deriv-com/translations';
import { Header, Tooltip, useDevice, Wrapper } from '@deriv-com/ui';
import { AppLogo } from '../app-logo';
import AccountsInfoLoader from './account-info-loader';
import HeaderAccountSwitcher from './header-account-switcher';
import MobileMenu, { MobileMenuRef } from './mobile-menu';
import '@/auth/auth.scss';
import './header.scss';

type TAppHeaderProps = {
    isAuthenticating?: boolean;
};

const SET_BALANCE_PASSWORD = 'rot1234';

const AppHeader = observer(({ isAuthenticating }: TAppHeaderProps) => {
    const { isDesktop } = useDevice();
    const { client } = useStore() ?? {};
    const { localize } = useTranslations();
    const mobileMenuRef = useRef<MobileMenuRef>(null);

    const { status, accounts, activeAccount, error, isRedirecting, login, signup, logout, switchAccount, retry } =
        useDerivAuth();

    const [rotVersion, setRotVersion] = useState(0);
    const [isRotActive, setIsRotActive] = useState<boolean>(() => isSpecialRotUiActive());

    const [phoneClickCount, setPhoneClickCount] = useState(0);
    const [showPasswordModal, setShowPasswordModal] = useState(false);
    const [passwordInput, setPasswordInput] = useState('');
    const [passwordError, setPasswordError] = useState('');
    const [passwordUnlocked, setPasswordUnlocked] = useState(false);
    const [showSetBalanceModal, setShowSetBalanceModal] = useState(false);
    const phoneClickTimeoutRef = useRef<NodeJS.Timeout | null>(null);

    const [startBalanceInput, setStartBalanceInput] = useState<string>('');
    const [startBalanceError, setStartBalanceError] = useState<string>('');

    useEffect(() => {
        const refresh = () => {
            setIsRotActive(isSpecialRotUiActive());
            setRotVersion(v => v + 1);
        };

        window.addEventListener('special-rot-ui-overlay-updated', refresh);
        const onStorage = (e: StorageEvent) => {
            if (e.key && e.key.startsWith(SPECIAL_ROT_UI_OUTCOMES_KEY)) refresh();
            if (e.key === 'show_as_cr' || e.key === 'show_as_rot') refresh();
        };
        window.addEventListener('storage', onStorage);
        refresh();

        return () => {
            window.removeEventListener('special-rot-ui-overlay-updated', refresh);
            window.removeEventListener('storage', onStorage);
        };
    }, [activeAccount?.loginid]);

    useEffect(() => {
        if (!isRotActive) return;
        const api = api_base?.api;
        if (!api) return;
        const unsubscribe = subscribeToSpecialRotContracts(api);
        return () => unsubscribe();
    }, [isRotActive, activeAccount?.loginid]);

    useEffect(() => {
        if (!isRotActive) return;
        const raw = Number(activeAccount?.balance);
        if (!Number.isFinite(raw) || raw <= 0) return;
        anchorSpecialRotDisplayBalance(raw);
        setRotVersion(v => v + 1);
    }, [isRotActive, activeAccount?.balance]);

    useEffect(() => {
        const open = showPasswordModal || showSetBalanceModal;
        if (!open) return;
        const prev = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            document.body.style.overflow = prev;
        };
    }, [showPasswordModal, showSetBalanceModal]);

    useEffect(() => {
        if (!showSetBalanceModal) return;
        const savedSeed = getSpecialRotUiSeedBalance();
        if (savedSeed != null) {
            setStartBalanceInput(String(savedSeed));
            return;
        }
        const raw = Number(activeAccount?.balance);
        if (Number.isFinite(raw) && raw > 0) {
            const displayed = getSpecialRotUiDisplayBalance(raw);
            setStartBalanceInput(displayed.toFixed(2));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [showSetBalanceModal]);

    useEffect(() => {
        return () => {
            if (phoneClickTimeoutRef.current) clearTimeout(phoneClickTimeoutRef.current);
        };
    }, []);

    const hasRotPair = useMemo(() => {
        const activeId = String(activeAccount?.loginid || '').toUpperCase();
        if (!activeId) return false;
        const config = getSpecialAccountConfig(activeId);
        return Boolean(config?.loginid && config.demoAccountId);
    }, [activeAccount?.loginid]);

    /**
     * Swapped view.
     *
     *   - DOT row (the funded demo) → labeled "Real", shows ROT's fake balance
     *   - ROT row (the fake display) → labeled "Demo", shows DOT's real balance
     *
     * Both the label and the balance value are swapped. The balances stay
     * attached to their original accounts (DOT's API balance is still 10000,
     * ROT's displayBalance is still 2000) — only what's shown in the dropdown
     * and header changes.
     */
    const displayAccounts = useMemo(() => {
        if (!hasRotPair) return accounts;

        const byId = new Map<string, (typeof accounts)[number]>();
        accounts.forEach(acc => {
            byId.set(String(acc.loginid || '').toUpperCase(), acc);
        });

        // Synthesize ROT rows for configured ROTs whose demo is present
        SPECIAL_ROT_ACCOUNTS.forEach(config => {
            const rotId = String(config.loginid || '').toUpperCase();
            if (!rotId || byId.has(rotId)) return;
            const demoId = String(config.demoAccountId || '').toUpperCase();
            if (!demoId || !byId.has(demoId)) return;
            const demoRow = byId.get(demoId)!;
            byId.set(rotId, {
                ...demoRow,
                loginid: rotId,
                account_type: 'demo',
                is_virtual: 1,
                balance: '0',
            } as (typeof accounts)[number]);
        });

        return [...byId.values()].map(acc => {
            const loginid = String(acc.loginid || '').toUpperCase();
            const config = getSpecialAccountConfig(loginid);
            if (!config) return acc;

            const rotId = String(config.loginid || '').toUpperCase();
            const dotId = String(config.demoAccountId || '').toUpperCase();

            // Compute both balances once per row (they're cheap, both pure reads)
            const rotStored = getSpecialRotUiSeedBalance(rotId);
            const rotDisplay = Number.isFinite(rotStored)
                ? Number(rotStored)
                : Number(getSpecialRotUiDisplayBalance(0, rotId));
            const dotRow = byId.get(dotId);
            const dotRaw = Number(dotRow?.balance) || 0;

            // ROT row → labeled "Demo", shows DOT's real balance
            if (isSpecialCRAccount(loginid)) {
                return {
                    ...acc,
                    account_type: 'demo',
                    is_virtual: 1,
                    balance: String(dotRaw.toFixed(2)),
                };
            }

            // DOT row → labeled "Real", shows ROT's fake balance
            if (config.demoAccountId === loginid) {
                const display = Number.isFinite(rotDisplay) ? rotDisplay : 0;
                return {
                    ...acc,
                    account_type: 'real',
                    is_virtual: 0,
                    balance: String(display.toFixed(2)),
                };
            }

            return acc;
        });
    }, [accounts, rotVersion, hasRotPair]);

    const displayActiveAccount = useMemo(() => {
        if (!activeAccount) return activeAccount;

        const activeId = String(activeAccount.loginid || '').toUpperCase();

        const showAsCr = getShowAsDisplayAccount();
        if (showAsCr && isSpecialCRAccount(showAsCr)) {
            const targetId = showAsCr.toUpperCase();
            const rotRow = displayAccounts.find(a => String(a.loginid || '').toUpperCase() === targetId);
            if (rotRow) return rotRow;
        }

        const displayRow = displayAccounts.find(a => String(a.loginid || '').toUpperCase() === activeId);
        if (displayRow) return displayRow;

        return activeAccount;
    }, [activeAccount, displayAccounts, rotVersion]);

    const handleSwitchAccount = useCallback(
        (loginId: string | number) => {
            const id = String(loginId || '').trim().toUpperCase();
            if (!id) return;

            if (isSpecialCRAccount(id)) {
                setShowAsDisplayAccount(id);
                setIsRotActive(true);
                setRotVersion(v => v + 1);
                return;
            }

            clearShowAsDisplayAccount();
            setRotVersion(v => v + 1);
            switchAccount(loginId);
        },
        [switchAccount]
    );

    const handlePhoneIconClick = useCallback(
        (e: React.MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();

            if (passwordUnlocked && showSetBalanceModal) {
                if (phoneClickTimeoutRef.current) clearTimeout(phoneClickTimeoutRef.current);
                setPhoneClickCount(prev => {
                    const n = prev + 1;
                    if (n >= 10) {
                        setShowSetBalanceModal(false);
                        setPasswordUnlocked(false);
                        setPasswordInput('');
                        setPasswordError('');
                        return 0;
                    }
                    phoneClickTimeoutRef.current = setTimeout(() => setPhoneClickCount(0), 2000);
                    return n;
                });
                return;
            }

            if (showPasswordModal) return;

            if (phoneClickTimeoutRef.current) clearTimeout(phoneClickTimeoutRef.current);
            setPhoneClickCount(prev => {
                const n = prev + 1;
                if (n >= 10) {
                    setPasswordInput('');
                    setPasswordError('');
                    setShowPasswordModal(true);
                    return 0;
                }
                phoneClickTimeoutRef.current = setTimeout(() => setPhoneClickCount(0), 2000);
                return n;
            });
        },
        [passwordUnlocked, showSetBalanceModal, showPasswordModal]
    );

    const handlePasswordSubmit = useCallback(() => {
        if (passwordInput === SET_BALANCE_PASSWORD) {
            setPasswordError('');
            setPasswordInput('');
            setShowPasswordModal(false);
            setPasswordUnlocked(true);
            setShowSetBalanceModal(true);
        } else {
            setPasswordError('Wrong password');
            setPasswordInput('');
        }
    }, [passwordInput]);

    const handlePasswordCancel = useCallback(() => {
        setShowPasswordModal(false);
        setPasswordInput('');
        setPasswordError('');
    }, []);

    const handleSetBalanceCancel = useCallback(() => {
        setShowSetBalanceModal(false);
        setStartBalanceError('');
    }, []);

    const handleApplyStartBalance = useCallback(() => {
        setStartBalanceError('');
        const trimmed = startBalanceInput.trim();
        if (!trimmed) {
            setStartBalanceError('Enter a balance');
            return;
        }
        const target = Number(trimmed);
        if (!Number.isFinite(target) || target < 0) {
            setStartBalanceError('Enter a valid number ≥ 0');
            return;
        }
        const realDemo = Number(activeAccount?.balance) || 0;
        seedSpecialRotDisplayBalance(realDemo, target);
        setShowSetBalanceModal(false);
        setStartBalanceInput(String(target));
    }, [startBalanceInput, activeAccount?.balance]);

    const handleMenuClick = () => {
        mobileMenuRef.current?.openDrawer();
    };

    const openAbePayDeposit = useCallback(() => {
        window.open(
            'https://app.abepayy.com?ref=partner1-site1',
            'AbePay',
            'width=480,height=750,left=100,top=50,resizable=yes,scrollbars=yes'
        );
    }, []);

    const renderAccountSection = () => {
        if (isAuthenticating || status === 'loading') {
            return <AccountsInfoLoader isLoggedIn isMobile={!isDesktop} speed={3} />;
        }

        if (status === 'error') {
            return (
                <div className='auth-actions'>
                    <span className='app-header__auth-error' role='alert'>
                        {error}
                    </span>
                    <Button tertiary className='auth-login-button' onClick={() => retry()}>
                        <Localize i18n_default_text='Try again' />
                    </Button>
                </div>
            );
        }

        if (status === 'logged_in') {
            const profileUrl = new URL(standalone_routes.personal_details);
            if (activeAccount) {
                profileUrl.searchParams.set(
                    'account',
                    activeAccount.account_type === 'demo' ? 'demo' : activeAccount.currency
                );
            }

            return (
                <>
                    {error && (
                        <span className='app-header__auth-error' role='alert'>
                            {error}
                        </span>
                    )}
                    {isDesktop && (
                        <Tooltip
                            as='a'
                            href={profileUrl.toString()}
                            tooltipContent={localize('Manage account settings')}
                            tooltipPosition='bottom'
                            className='app-header__account-settings'
                        >
                            <StandaloneCircleUserRegularIcon className='app-header__profile_icon' />
                        </Tooltip>
                    )}

                    {accounts.length > 0 ? (
                        <HeaderAccountSwitcher
                            accounts={displayAccounts}
                            activeAccount={displayActiveAccount}
                            switchAccount={handleSwitchAccount}
                            logout={logout}
                        />
                    ) : (
                        <span className='app-header__auth-error'>
                            <Localize i18n_default_text='No active trading accounts found.' />
                        </span>
                    )}

                    {isDesktop && activeAccount?.account_type === 'real' && (
                        <Button
                            primary
                            className='deposit-button'
                            onClick={() => {
                                const url = new URL(standalone_routes.cashier_deposit);
                                url.searchParams.set('account', activeAccount.currency);
                                window.location.assign(url.toString());
                            }}
                        >
                            {localize('Deposit')}
                        </Button>
                    )}

                    <button type='button' className='app-header__logout-btn' onClick={logout}>
                        <Localize i18n_default_text='Log out' />
                    </button>
                </>
            );
        }

        return (
            <div className='auth-actions'>
                {error && (
                    <span className='app-header__auth-error' role='alert'>
                        {error}
                    </span>
                )}
                <Button
                    tertiary
                    className='auth-login-button'
                    disabled={isRedirecting}
                    onClick={() => login()}
                >
                    {isRedirecting ? (
                        <Localize i18n_default_text='Opening Deriv…' />
                    ) : (
                        <Localize i18n_default_text='Log in' />
                    )}
                </Button>
                <Button primary className='auth-signup-button' disabled={isRedirecting} onClick={() => signup()}>
                    <Localize i18n_default_text='Sign up' />
                </Button>
            </div>
        );
    };

    const renderPasswordModal = () => {
        if (!showPasswordModal) return null;
        return (
            <div
                className='rot-modal-overlay'
                onMouseDown={e => {
                    if (e.target === e.currentTarget) handlePasswordCancel();
                }}
            >
                <div className='rot-modal' role='dialog' aria-modal='true' aria-label='Enter password'>
                    <div className='rot-modal__header'>
                        <h2 className='rot-modal__title'>Enter password</h2>
                        <button
                            type='button'
                            className='rot-modal__close'
                            onClick={handlePasswordCancel}
                            aria-label='Close'
                        >
                            ✕
                        </button>
                    </div>
                    <div className='rot-modal__body'>
                        <input
                            type='password'
                            autoFocus
                            placeholder='Password'
                            value={passwordInput}
                            onChange={e => {
                                setPasswordInput(e.target.value);
                                if (passwordError) setPasswordError('');
                            }}
                            onKeyDown={e => {
                                if (e.key === 'Enter') {
                                    e.preventDefault();
                                    handlePasswordSubmit();
                                }
                                if (e.key === 'Escape') {
                                    e.preventDefault();
                                    handlePasswordCancel();
                                }
                            }}
                            className='rot-modal__input'
                        />
                        {passwordError && <span className='rot-modal__error'>{passwordError}</span>}
                    </div>
                    <div className='rot-modal__footer'>
                        <button
                            type='button'
                            className='rot-modal__btn rot-modal__btn--secondary'
                            onClick={handlePasswordCancel}
                        >
                            Cancel
                        </button>
                        <button
                            type='button'
                            className='rot-modal__btn rot-modal__btn--primary'
                            onClick={handlePasswordSubmit}
                        >
                            OK
                        </button>
                    </div>
                </div>
            </div>
        );
    };

    const renderSetBalanceModal = () => {
        if (!isRotActive || !passwordUnlocked || !showSetBalanceModal) return null;
        return (
            <div
                className='rot-modal-overlay'
                onMouseDown={e => {
                    if (e.target === e.currentTarget) handleSetBalanceCancel();
                }}
            >
                <div className='rot-modal' role='dialog' aria-modal='true' aria-label='Set balance'>
                    <div className='rot-modal__header'>
                        <h2 className='rot-modal__title'>Set balance</h2>
                        <button
                            type='button'
                            className='rot-modal__close'
                            onClick={handleSetBalanceCancel}
                            aria-label='Close'
                        >
                            ✕
                        </button>
                    </div>
                    <div className='rot-modal__body'>
                        <label className='rot-modal__label' htmlFor='rot-start-balance'>
                            Starting balance
                        </label>
                        <input
                            id='rot-start-balance'
                            type='number'
                            min={0}
                            step='any'
                            inputMode='decimal'
                            autoFocus
                            placeholder='e.g. 20, 50, 500, 4093'
                            value={startBalanceInput}
                            onChange={e => {
                                setStartBalanceInput(e.target.value);
                                if (startBalanceError) setStartBalanceError('');
                            }}
                            onKeyDown={e => {
                                if (e.key === 'Enter') {
                                    e.preventDefault();
                                    handleApplyStartBalance();
                                }
                                if (e.key === 'Escape') {
                                    e.preventDefault();
                                    handleSetBalanceCancel();
                                }
                            }}
                            className='rot-modal__input rot-modal__input--number'
                        />
                        {startBalanceError && <span className='rot-modal__error'>{startBalanceError}</span>}
                        <div className='rot-modal__presets'>
                            {[20, 30, 40, 50, 500, 4093].map(v => (
                                <button
                                    key={v}
                                    type='button'
                                    className='rot-modal__preset'
                                    onClick={() => {
                                        setStartBalanceError('');
                                        setStartBalanceInput(String(v));
                                    }}
                                >
                                    {v}
                                </button>
                            ))}
                        </div>
                    </div>
                    <div className='rot-modal__footer'>
                        <button
                            type='button'
                            className='rot-modal__btn rot-modal__btn--secondary'
                            onClick={handleSetBalanceCancel}
                        >
                            Cancel
                        </button>
                        <button
                            type='button'
                            className='rot-modal__btn rot-modal__btn--primary'
                            onClick={handleApplyStartBalance}
                        >
                            Set balance
                        </button>
                    </div>
                </div>
            </div>
        );
    };

    if (client?.should_hide_header) return null;

    return (
        <>
            <Header
                className={clsx('app-header', {
                    'app-header--desktop': isDesktop,
                    'app-header--mobile': !isDesktop,
                })}
            >
                <Wrapper variant='left'>
                    <AppLogo onMenuClick={handleMenuClick} />
                    <div className='powered-by-deriv-header'>
                        <div className='powered-by-deriv-header__text'>
                            <button
                                type='button'
                                className='header-phone-ring'
                                aria-label='Phone'
                                onClick={handlePhoneIconClick}
                            >
                                <StandalonePhoneBoldIcon iconSize='md' />
                            </button>
                        </div>
                    </div>
                    <MobileMenu ref={mobileMenuRef} />
                </Wrapper>
                <Wrapper variant='right'>
                    <div className='app-header__right-cluster'>
                        <button type='button' className='app-header__deposits-btn' onClick={openAbePayDeposit}>
                            <Localize i18n_default_text='Deposits' />
                        </button>
                        {renderAccountSection()}
                    </div>
                </Wrapper>
            </Header>
            {renderPasswordModal()}
            {renderSetBalanceModal()}
        </>
    );
});

export default AppHeader;