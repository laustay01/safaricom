import { getRoundedNumber } from '@/components/shared';
import { applySpecialRotUiOutcome, rememberSpecialRotContractQuote } from '@/utils/special-rot-ui-outcomes';
import { api_base } from '../../api/api-base';
import { contract as broadcastContract, contractStatus } from '../utils/broadcast';
import { openContractReceived, sell } from './state/actions';

export default Engine =>
    class OpenContract extends Engine {
        observeOpenContract() {
            if (!api_base.api) return;
            const subscription = api_base.api.onMessage().subscribe(({ data }) => {
                if (data.msg_type === 'proposal_open_contract') {
                    const contract = data.proposal_open_contract;

                    // Match millern's simple check - only process if contract ID matches
                    if (!contract || !this.expectedContractId(contract?.contract_id)) {
                        return;
                    }

                    this.setContractFlags(contract);

                    rememberSpecialRotContractQuote(contract);
                    const uiContract = applySpecialRotUiOutcome(contract);
                    this.data.contract = uiContract;

                    // For normal accounts: use api_base.account_info.loginid directly (like millern)
                    // For special CR accounts: account_info should already be set to demo account
                    broadcastContract({ accountID: api_base.account_info.loginid, ...uiContract });

                    if (this.isSold) {
                        this.contractId = '';
                        clearTimeout(this.transaction_recovery_timeout);
                        this.updateTotals(uiContract);
                        contractStatus({
                            id: 'contract.sold',
                            data: uiContract.transaction_ids.sell,
                            contract: uiContract,
                        });

                        if (this.afterPromise) {
                            this.afterPromise();
                        }

                        this.store.dispatch(sell());
                    } else if (this.isExpired) {
                        // Handle expired contracts like millern - treat as sold
                        this.contractId = '';
                        clearTimeout(this.transaction_recovery_timeout);
                        this.updateTotals(uiContract);
                        contractStatus({
                            id: 'contract.sold',
                            data: uiContract.transaction_ids?.sell || uiContract.transaction_ids?.buy,
                            contract: uiContract,
                        });

                        if (this.afterPromise) {
                            this.afterPromise();
                        }

                        this.store.dispatch(sell());
                    } else {
                        this.store.dispatch(openContractReceived());
                    }
                }
            });
            api_base.pushSubscription(subscription);
        }

        waitForAfter() {
            return new Promise(resolve => {
                this.afterPromise = resolve;
            });
        }

        setContractFlags(contract) {
            const { is_expired, is_valid_to_sell, is_sold, entry_tick, entry_spot } = contract;

            this.isSold = Boolean(is_sold);
            this.isSellAvailable = !this.isSold && Boolean(is_valid_to_sell);
            this.isExpired = Boolean(is_expired);
            // V2 contract responses use `entry_spot` instead of `entry_tick`. Honor either so
            // sell-eligibility logic that depends on hasEntryTick keeps working in V2 sessions.
            this.hasEntryTick = Boolean(entry_tick ?? entry_spot);
        }

        expectedContractId(contractId) {
            return this.contractId && contractId === this.contractId;
        }

        getSellPrice() {
            const { bid_price: bidPrice, buy_price: buyPrice, currency } = this.data.contract;
            return getRoundedNumber(Number(bidPrice) - Number(buyPrice), currency);
        }
    };
