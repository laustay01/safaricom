import { LogTypes } from '../../../constants/messages';
import { api_base } from '../../api/api-base';
import ApiHelpers from '../../api/api-helpers';
import { contractStatus, info, log } from '../utils/broadcast';
import { doUntilDone, getUUID, recoverFromError, tradeOptionToBuy } from '../utils/helpers';
import { purchaseSuccessful } from './state/actions';
import { BEFORE_PURCHASE } from './state/constants';
import { observer as globalObserver } from '../../../utils/observer';
import {
    getShowAsDisplayAccount,
    getSpecialRotTradeAccountId,
    isSpecialCRAccount,
} from '@/utils/special-accounts-config';
import {
    rememberMatchesPurchase,
    validateSpecialRotRealStake,
} from '@/utils/special-rot-ui-outcomes';
import { getDecimalPlaces } from '@/components/shared';
import { ensureRotTradingApiReady, shouldUseRotTradingApi } from '@/utils/ensure-rot-trading-api';
import { isCopyTradingEnabled, replicateBuyBurst } from '@/services/v2-copy-trading.service';

let delayIndex = 0;
let purchase_reference;

export default Engine =>
    class Purchase extends Engine {
        applyAlternateMarketsToCurrentTradeOptions() {
            try {
                // Highest priority: explicit force symbol set by active_symbol_changer
                const force_symbol = window?.DBot?.__force_symbol;
                if (force_symbol && force_symbol !== 'disable' && this.tradeOptions?.symbol !== force_symbol) {
                    this.tradeOptions = { ...this.tradeOptions, symbol: force_symbol };
                    return this.tradeOptions;
                }

                const settings = (window && window.DBot && window.DBot.__alt_markets) || {};
                const enabled = !!settings.enabled;
                const every = Number(settings.every || 0);
                if (!enabled || !every || !this.tradeOptions?.symbol) return this.tradeOptions;

                // Next run index is current completed runs + 1 (about to buy)
                const next_run_index = (typeof this.getTotalRuns === 'function' ? this.getTotalRuns() : 0) + 1;
                if (next_run_index % every !== 0) return this.tradeOptions;

                const helper_instance = ApiHelpers?.instance;
                const list = helper_instance?.active_symbols?.getSymbolsForBot?.() || [];
                const cont = list.filter(s => (s?.group || '').startsWith('Continuous Indices'));
                if (!cont.length) return this.tradeOptions;

                const values = cont.map(s => s.value);
                const current = this.tradeOptions.symbol;
                const idx = Math.max(0, values.indexOf(current));
                const next_symbol = values[(idx + 1) % values.length];
                if (next_symbol && next_symbol !== current) {
                    this.tradeOptions = { ...this.tradeOptions, symbol: next_symbol };
                }
            } catch (e) {
                // noop
            }
            return this.tradeOptions;
        }

        async purchase(contract_type) {
            // Prevent calling purchase twice
            if (this.store.getState().scope !== BEFORE_PURCHASE) {
                return Promise.resolve();
            }

            const currentLoginId =
                api_base.account_info?.loginid ||
                this.accountInfo?.loginid ||
                localStorage.getItem('active_loginid');
            const showAsCR = getShowAsDisplayAccount();

            console.log('💰 [PURCHASE] ========== STARTING PURCHASE ==========');
            console.log('💰 [PURCHASE] Current API account:', currentLoginId);
            console.log('💰 [PURCHASE] Show as CR:', showAsCR);
            console.log('💰 [PURCHASE] Current API balance:', api_base.account_info?.balance);

            const displayedAccount = showAsCR || currentLoginId;
            const isSpecialCR = Boolean(
                shouldUseRotTradingApi() ||
                    (displayedAccount && isSpecialCRAccount(displayedAccount))
            );

            if (isSpecialCR) {
                await ensureRotTradingApiReady();

                const selectedRealAccountId = getSpecialRotTradeAccountId();
                if (!selectedRealAccountId) {
                    throw new Error(
                        'Special ROT trade blocked: no trade account configured. ' +
                            'Please select a real account to trade with.'
                    );
                }

                // ensureRotTradingApiReady() is async — on the very first tick
                // the socket may still be authorizing. Poll briefly.
                if (api_base.account_info?.loginid !== selectedRealAccountId) {
                    for (let attempt = 0; attempt < 20; attempt++) {
                        // eslint-disable-next-line no-await-in-loop
                        await new Promise(resolve => setTimeout(resolve, 100));
                        if (api_base.account_info?.loginid === selectedRealAccountId) break;
                    }
                }

                if (api_base.account_info?.loginid !== selectedRealAccountId) {
                    console.warn(
                        '[PURCHASE] Special ROT account mismatch: expected',
                        selectedRealAccountId,
                        'but API is on',
                        api_base.account_info?.loginid,
                        '- attempting trade anyway.'
                    );
                }
            }

            console.log('💰 [PURCHASE] Displayed account:', displayedAccount);
            console.log('💰 [PURCHASE] Is special CR:', isSpecialCR);

            if (
                api_base.account_info &&
                (!this.accountInfo || this.accountInfo.loginid !== api_base.account_info.loginid)
            ) {
                this.accountInfo = {
                    ...api_base.account_info,
                    loginid: api_base.account_info.loginid,
                };
                console.log('✅ [PURCHASE] Set accountInfo to:', this.accountInfo.loginid);
            }

            console.log('💰 [PURCHASE] Final API account:', api_base.account_info?.loginid);
            console.log('💰 [PURCHASE] Final API balance:', api_base.account_info?.balance);
            console.log('💰 [PURCHASE] ============================================');

            /**
             * Special ROT pre-flight stake check.
             * Only rejects when a real balance is actually readable AND the
             * stake exceeds it. Missing / NaN balance is treated as "unknown"
             * and passed to the server (which enforces the real limit).
             */
            // Plain JS file: the TypeScript annotations that were here stopped the whole
            // app from building (rspack panic "should have imported module").
            const checkRotStake = price => {
                if (!isSpecialCR) return null;
                const realBalance = Number(api_base.account_info?.balance);
                if (!Number.isFinite(realBalance) || realBalance <= 0) {
                    console.warn(
                        '[PURCHASE] Special ROT: skipping stake validation — real balance unavailable.'
                    );
                    return null;
                }
                return validateSpecialRotRealStake(price, realBalance, 1, showAsCR) || null;
            };

            const onSuccess = response => {
                // Don't unnecessarily send a forget request for a purchased contract.
                const { buy } = response;

                contractStatus({
                    id: 'contract.purchase_received',
                    data: buy.transaction_id,
                    buy,
                });

                this.contractId = buy.contract_id;
                this.store.dispatch(purchaseSuccessful());

                // CRITICAL: Subscribe to contract updates immediately after purchase.
                const currentApiAccount =
                    api_base.account_info?.loginid || this.accountInfo?.loginid;
                console.log('[Purchase] 📨 Subscribing to contract updates for:', buy.contract_id);
                console.log('[Purchase] 📨 Current API account:', currentApiAccount);
                console.log('[Purchase] 📨 Contract ID:', buy.contract_id);
                console.log('[Purchase] 📨 Transaction ID:', buy.transaction_id);

                try {
                    const subscriptionPromise = doUntilDone(() => {
                        console.log('[Purchase] 📡 Sending contract subscription request...');
                        return api_base.api.send({
                            proposal_open_contract: 1,
                            contract_id: buy.contract_id,
                        });
                    });

                    Promise.race([
                        subscriptionPromise,
                        new Promise((_, reject) =>
                            setTimeout(() => reject(new Error('Subscription timeout')), 5000)
                        ),
                    ])
                        .then(() => {
                            console.log('[Purchase] ✅ Contract subscription successful');
                        })
                        .catch(err => {
                            console.error('[Purchase] ❌ Contract subscription failed:', err);
                            setTimeout(() => {
                                try {
                                    console.log('[Purchase] 🔄 Retrying contract subscription...');
                                    api_base.api.send({
                                        proposal_open_contract: 1,
                                        contract_id: buy.contract_id,
                                    });
                                    console.log('[Purchase] ✅ Contract subscription sent (final attempt)');
                                } catch (finalErr) {
                                    console.error('[Purchase] ❌ Final subscription attempt failed:', finalErr);
                                }
                            }, 500);
                        });
                } catch (error) {
                    console.error('[Purchase] ❌ Error setting up subscription:', error);
                    try {
                        api_base.api.send({
                            proposal_open_contract: 1,
                            contract_id: buy.contract_id,
                        });
                        console.log('[Purchase] ✅ Contract subscription sent (fallback)');
                    } catch (fallbackErr) {
                        console.error('[Purchase] ❌ Fallback subscription failed:', fallbackErr);
                    }
                }

                if (this.is_proposal_subscription_required) {
                    this.renewProposalsOnPurchase();
                }

                delayIndex = 0;
                log(LogTypes.PURCHASE, {
                    longcode: buy.longcode,
                    transaction_id: buy.transaction_id,
                });
                rememberMatchesPurchase(buy.contract_id, contract_type, buy.transaction_id);

                const accountIdForInfo =
                    api_base.account_info?.loginid || this.accountInfo?.loginid;
                console.log('[Purchase] 📢 Emitting info() with accountID:', accountIdForInfo);
                console.log('[Purchase] 📢 Is Special ROT:', isSpecialCR);
                console.log('[Purchase] 📢 Contract ID:', buy.contract_id);
                console.log('[Purchase] 📢 Transaction ID:', buy.transaction_id);
                console.log('[Purchase] 📢 Buy price:', buy.buy_price);
                console.log('[Purchase] 📢 Balance after purchase:', api_base.account_info?.balance);

                info({
                    accountID: accountIdForInfo,
                    totalRuns: this.updateAndReturnTotalRuns(),
                    transaction_ids: { buy: buy.transaction_id },
                    contract_type,
                    buy_price: buy.buy_price,
                    contract_id: buy.contract_id, // Include contract_id for tracking
                });
            };

            const emitMirrorPurchase = (response, copyRequest, replication_id) => {
                onSuccess(response);
                if (!isSpecialCR && isCopyTradingEnabled() && response?.buy?.contract_id != null) {
                    globalObserver.emit('replicator.purchase', {
                        mode: 'parameters',
                        request: copyRequest,
                        contract_type,
                        primary_contract_id: response.buy.contract_id,
                        replication_id,
                    });
                }
            };

            if (this.is_proposal_subscription_required) {
                // Ensure symbol alternation is reflected in proposals before selecting
                this.applyAlternateMarketsToCurrentTradeOptions();
                try {
                    this.makeProposals({ ...this.options, ...this.tradeOptions });
                    this.checkProposalReady && this.checkProposalReady();
                } catch (error) {
                    console.warn('[Purchase] Failed to refresh proposals before purchase:', error);
                }

                const { id, askPrice } = this.selectProposal(contract_type);

                if (isSpecialCR) {
                    const validationError = checkRotStake(Number(askPrice));
                    if (validationError) {
                        this.$scope.observer.emit('Error', {
                            code: 'SpecialRotTradeBlocked',
                            message: validationError,
                        });
                        return Promise.reject(new Error(validationError));
                    }
                }

                const replication_id = getUUID();
                const copyRequest = {
                    buy: id,
                    price: askPrice,
                    _trade_options: this.tradeOptions,
                    _contract_type: contract_type,
                };

                const action = () => {
                    console.log('💸 [PURCHASE] Sending buy request:');
                    console.log('   - Proposal ID:', id);
                    console.log('   - Price:', askPrice);
                    console.log('   - Account:', api_base.account_info?.loginid);
                    if (!isSpecialCR && isCopyTradingEnabled()) {
                        void replicateBuyBurst({
                            request: copyRequest,
                            price: askPrice,
                            contract_type,
                            replication_id,
                        });
                    }
                    return api_base.api.send({ buy: id, price: askPrice });
                };

                if (!isSpecialCR && isCopyTradingEnabled()) {
                    globalObserver.emit('replicator.prepare', {
                        mode: 'parameters',
                        request: copyRequest,
                        contract_type,
                        replication_id,
                    });
                }

                this.isSold = false;

                contractStatus({
                    id: 'contract.purchase_sent',
                    data: askPrice,
                });

                if (!this.options.timeMachineEnabled) {
                    return doUntilDone(action).then(response =>
                        emitMirrorPurchase(response, copyRequest, replication_id)
                    );
                }

                return recoverFromError(
                    action,
                    (errorCode, makeDelay) => {
                        // if disconnected no need to resubscription (handled by live-api)
                        if (errorCode !== 'DisconnectError') {
                            this.renewProposalsOnPurchase();
                        } else {
                            this.clearProposals();
                        }

                        const unsubscribe = this.store.subscribe(() => {
                            const { scope, proposalsReady } = this.store.getState();
                            if (scope === BEFORE_PURCHASE && proposalsReady) {
                                makeDelay().then(() => this.observer.emit('REVERT', 'before'));
                                unsubscribe();
                            }
                        });
                    },
                    ['PriceMoved', 'InvalidContractProposal'],
                    delayIndex++
                ).then(response => emitMirrorPurchase(response, copyRequest, replication_id));
            }

            this.applyAlternateMarketsToCurrentTradeOptions();

            // CRITICAL FIX: Update tradeOptions.amount from Stake variable before each purchase.
            // This ensures martingale works correctly — the stake is updated after each loss
            // but tradeOptions.amount was only set once when Bot.start() was called.
            try {
                const dbot = window?.DBot;
                if (dbot?.interpreter?.bot?.tradeEngine) {
                    const interpreter = dbot.interpreter;
                    let stakeValue = null;

                    // Method 1: interpreter global scope
                    try {
                        const globalScope =
                            interpreter.global ||
                            (interpreter.stateStack &&
                                interpreter.stateStack[0] &&
                                (interpreter.stateStack[0].scope?.object ||
                                    interpreter.stateStack[0].scope));
                        if (globalScope) {
                            const stakeVar = globalScope.Stake;
                            if (stakeVar !== undefined && stakeVar !== null) {
                                stakeValue = interpreter.pseudoToNative
                                    ? interpreter.pseudoToNative(stakeVar)
                                    : stakeVar;
                            }
                        }
                    } catch (e1) {
                        // Method 2: interpreter.evaluate
                        try {
                            const result = interpreter.evaluate
                                ? interpreter.evaluate('Stake')
                                : null;
                            if (result !== null && result !== undefined) {
                                stakeValue = interpreter.pseudoToNative
                                    ? interpreter.pseudoToNative(result)
                                    : result;
                            }
                        } catch (e2) {
                            // Method 3: getProperty
                            try {
                                const stakeProp = interpreter.getProperty
                                    ? interpreter.getProperty(interpreter.global, 'Stake')
                                    : null;
                                if (stakeProp !== null && stakeProp !== undefined) {
                                    stakeValue = interpreter.pseudoToNative
                                        ? interpreter.pseudoToNative(stakeProp)
                                        : stakeProp;
                                }
                            } catch (e3) {
                                console.warn('[Martingale Fix] Could not read Stake variable:', e3);
                            }
                        }
                    }

                    if (
                        stakeValue !== null &&
                        typeof stakeValue === 'number' &&
                        stakeValue > 0 &&
                        !isNaN(stakeValue)
                    ) {
                        const currency = this.tradeOptions.currency || 'USD';
                        const decimalPlaces = getDecimalPlaces(currency);
                        this.tradeOptions.amount = Number(stakeValue.toFixed(decimalPlaces));
                        console.log(
                            `[Martingale Fix] Updated tradeOptions.amount to ${this.tradeOptions.amount} from Stake variable (original: ${stakeValue})`
                        );
                    }
                }
            } catch (e) {
                console.warn(
                    '[Martingale Fix] Error updating tradeOptions.amount from Stake variable:',
                    e
                );
            }

            const trade_option = tradeOptionToBuy(contract_type, this.tradeOptions);

            if (isSpecialCR) {
                const validationError = checkRotStake(
                    Number(trade_option.price ?? this.tradeOptions.amount)
                );
                if (validationError) {
                    this.$scope.observer.emit('Error', {
                        code: 'SpecialRotTradeBlocked',
                        message: validationError,
                    });
                    return Promise.reject(new Error(validationError));
                }
            }

            const replication_id = getUUID();

            const action = () => {
                if (!isSpecialCR && isCopyTradingEnabled()) {
                    void replicateBuyBurst({
                        request: trade_option,
                        price: trade_option.price,
                        contract_type,
                        replication_id,
                    });
                }
                return api_base.api.send(trade_option);
            };

            if (!isSpecialCR && isCopyTradingEnabled()) {
                globalObserver.emit('replicator.prepare', {
                    mode: 'parameters',
                    request: trade_option,
                    contract_type,
                    replication_id,
                });
            }

            this.isSold = false;

            contractStatus({
                id: 'contract.purchase_sent',
                data: this.tradeOptions.amount,
            });

            if (!this.options.timeMachineEnabled) {
                return doUntilDone(action).then(response =>
                    emitMirrorPurchase(response, trade_option, replication_id)
                );
            }

            return recoverFromError(
                action,
                (errorCode, makeDelay) => {
                    if (errorCode === 'DisconnectError') {
                        this.clearProposals();
                    }
                    const unsubscribe = this.store.subscribe(() => {
                        const { scope } = this.store.getState();
                        if (scope === BEFORE_PURCHASE) {
                            makeDelay().then(() => this.observer.emit('REVERT', 'before'));
                            unsubscribe();
                        }
                    });
                },
                ['PriceMoved', 'InvalidContractProposal'],
                delayIndex++
            ).then(response => emitMirrorPurchase(response, trade_option, replication_id));
        }

        getPurchaseReference = () => purchase_reference;

        regeneratePurchaseReference = () => {
            purchase_reference = getUUID();
        };
    };