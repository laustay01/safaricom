import { observer as globalObserver } from '@/external/bot-skeleton/utils/observer';
import {
    attachPrimaryContractToMirrors,
    getBurstCopyResults,
    getCopierTargets,
    isCopyTradingEnabled,
    prefetchCopierApis,
    prepareReplicationProposals,
    type TReplicationResult,
} from '@/services/v2-copy-trading.service';
import CopyTradingManager from './copy-trading-manager';

export function updateReplicationStatus(
    status: 'disabled' | 'no_clients' | 'success' | 'error' | 'copying',
    message: string
) {
    const statusEl = document.getElementById('replication-status');
    const statusMsgEl = document.getElementById('replication-status-msg');

    if (statusEl) {
        statusEl.textContent =
            status === 'success' ? '✅' : status === 'error' ? '❌' : status === 'copying' ? '📤' : '⚠️';
        statusEl.style.color =
            status === 'success'
                ? '#10b981'
                : status === 'error'
                  ? '#ef4444'
                  : status === 'copying'
                    ? '#3b82f6'
                    : '#f59e0b';
    }

    if (statusMsgEl) {
        statusMsgEl.textContent = message;
        statusMsgEl.style.color =
            status === 'success'
                ? '#10b981'
                : status === 'error'
                  ? '#ef4444'
                  : status === 'copying'
                    ? '#3b82f6'
                    : '#f59e0b';
    }
}

type TradeLog = { id: string; accountId: string; payload: unknown; time: number; error?: string };
const tradeLogs: TradeLog[] = [];
export const getTradeLogs = () => tradeLogs.slice(-50).reverse();

function makeKey(payload: Record<string, unknown>): string {
    const replicationId = payload.replication_id;
    if (typeof replicationId === 'string' && replicationId) return replicationId;

    const request = (payload.request as Record<string, unknown> | undefined) ?? {};
    const params = (request.parameters as Record<string, unknown> | undefined) ?? request;
    const ref =
        (params.passthrough as { purchase_reference?: string } | undefined)?.purchase_reference ??
        (request.passthrough as { purchase_reference?: string } | undefined)?.purchase_reference;
    if (ref) return String(ref);

    const buyRef = request.buy ?? params.buy;
    const price = request.price ?? params.amount ?? params.price;
    const contractType = payload.contract_type ?? request._contract_type ?? params.contract_type ?? '';
    return `${contractType}-${String(buyRef ?? '')}-${String(price ?? '')}-${Date.now()}`;
}

function buildRequestFromPayload(payload: Record<string, unknown>) {
    const request = (payload.request as Record<string, unknown> | undefined) ?? payload;
    if (request.parameters && typeof request.parameters === 'object') {
        return request;
    }

    const tradeOptions = request._trade_options as Record<string, unknown> | undefined;
    const contractType = (payload.contract_type as string | undefined) ?? (request._contract_type as string | undefined);
    if (!tradeOptions || !contractType) return request;

    const isMultiplier = ['MULTUP', 'MULTDOWN'].includes(contractType);
    const isTickHighLow = ['TICKLOW', 'TICKHIGH'].includes(contractType);

    const parameters: Record<string, unknown> = {
        amount: tradeOptions.amount,
        basis: tradeOptions.basis ?? 'stake',
        contract_type: contractType,
        currency: tradeOptions.currency ?? 'USD',
        underlying_symbol: tradeOptions.symbol,
    };

    if (!isMultiplier) {
        parameters.duration = tradeOptions.duration;
        parameters.duration_unit = tradeOptions.duration_unit;
    }
    if (tradeOptions.multiplier !== undefined) parameters.multiplier = tradeOptions.multiplier;

    if (tradeOptions.prediction !== undefined) {
        parameters.selected_tick = tradeOptions.prediction;
    }
    if (!isTickHighLow && tradeOptions.prediction !== undefined) {
        parameters.barrier = tradeOptions.prediction;
    } else if (tradeOptions.barrierOffset !== undefined) {
        parameters.barrier = tradeOptions.barrierOffset;
    }
    if (tradeOptions.secondBarrierOffset !== undefined) parameters.barrier2 = tradeOptions.secondBarrierOffset;
    if (tradeOptions.growth_rate !== undefined) parameters.growth_rate = tradeOptions.growth_rate;
    if (tradeOptions.limit_order !== undefined) parameters.limit_order = tradeOptions.limit_order;

    return {
        buy: '1',
        price: tradeOptions.amount,
        parameters,
    };
}

function reportReplicationResults(results: TReplicationResult[], request: Record<string, unknown>) {
    const successCount = results.filter(result => result.contractId).length;
    const totalTargets = getCopierTargets().length;

    if (successCount > 0) {
        const matchNote =
            successCount === totalTargets
                ? ' (same-tick sync)'
                : ` — ${totalTargets - successCount} missed (would land on different tick)`;
        updateReplicationStatus('success', `Copied to ${successCount}/${results.length} account(s)${matchNote}`);
        tradeLogs.push({ id: 'all', accountId: 'multiple', payload: request, time: Date.now() });
    } else if (results.length) {
        const detail = results.map(r => r.target).join(', ');
        updateReplicationStatus('error', `Could not copy trade to follower accounts (${detail})`);
        tradeLogs.push({
            id: 'all',
            accountId: 'multiple',
            payload: request,
            time: Date.now(),
            error: 'No follower contracts opened',
        });
    }
}

export function initReplicator(manager: CopyTradingManager) {
    const prepareSub = (payload: Record<string, unknown>) => {
        try {
            if (!isCopyTradingEnabled()) return;

            const replicationId = makeKey(payload);
            const settings = manager.getSettings?.() ?? { stakeCap: null, stakeMultiplier: 1 };
            const request = buildRequestFromPayload(payload);

            prepareReplicationProposals(
                { request },
                {
                    stakeMultiplier: settings.stakeMultiplier,
                    stakeCap: settings.stakeCap,
                    replicationId,
                }
            );

            updateReplicationStatus('copying', `Syncing ${getCopierTargets().length} follower(s) with master...`);
        } catch {
            /* prepare is best-effort */
        }
    };

    const sub = async (payload: Record<string, unknown>) => {
        try {
            const replicationId = makeKey(payload);
            const primaryContractId = payload.primary_contract_id as string | null | undefined;
            const burstPromise = getBurstCopyResults(replicationId);
            const request = buildRequestFromPayload(payload);

            let results: TReplicationResult[] = [];
            if (burstPromise) {
                results = await burstPromise;
            }

            if (primaryContractId && results.length) {
                attachPrimaryContractToMirrors(String(primaryContractId), results);
            }

            reportReplicationResults(results, request);
        } catch (error) {
            updateReplicationStatus('error', `Error: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
    };

    globalObserver.register('replicator.prepare', prepareSub);
    globalObserver.register('replicator.purchase', sub);
    prefetchCopierApis();

    return () => {
        try {
            globalObserver.unregister('replicator.prepare', prepareSub);
            globalObserver.unregister('replicator.purchase', sub);
        } catch {
            /* ignore */
        }
    };
}
