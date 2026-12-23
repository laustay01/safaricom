import React from 'react';
import ReactDOM from 'react-dom';
import { observer } from 'mobx-react-lite';
import { observer as globalObserver } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import { localize } from '@deriv-com/translations';
import './bot-result-modal.scss';

const BotResultModal = observer(() => {
    const { run_panel } = useStore();
    const { session_result, setSessionResult, onBotAlert } = run_panel;

    // Receives the bots' text_print (alert) messages, e.g. "Profit threshold triggered. Total Profit: 5"
    React.useEffect(() => {
        globalObserver.register('bot.alert', onBotAlert, false, undefined, true);
        return () => globalObserver.unregisterAll('bot.alert');
    }, [onBotAlert]);

    const onClose = () => setSessionResult(null);

    React.useEffect(() => {
        if (!session_result) return undefined;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' || e.key === 'Enter') onClose();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [session_result]);

    if (!session_result) return null;

    const { type, total_profit, currency, message } = session_result;
    const has_amount = typeof total_profit === 'number';
    const sign = has_amount && total_profit > 0 ? '+' : has_amount && total_profit < 0 ? '-' : '';
    const amount = has_amount ? `${sign}${Math.abs(total_profit).toFixed(2)} ${currency ?? ''}`.trim() : '';

    let icon = 'ℹ️';
    let title = localize('Bot message');
    let subtitle = message ?? '';
    let amount_label = localize('Total profit/loss');

    if (type === 'profit') {
        icon = '🎉';
        title = localize('Congratulations!');
        subtitle = message || localize('Target profit reached');
        amount_label = localize('Total profit');
    } else if (type === 'loss') {
        icon = '🛑';
        title = localize('Stop loss hit');
        subtitle = message || localize('Loss threshold triggered');
        amount_label = localize('Total loss');
    }

    return ReactDOM.createPortal(
        <div className='bot-result-modal__overlay' onClick={onClose} role='presentation'>
            <div
                className={`bot-result-modal bot-result-modal--${type}`}
                role='dialog'
                aria-modal='true'
                aria-labelledby='bot-result-modal-title'
                onClick={e => e.stopPropagation()}
            >
                <div className='bot-result-modal__icon' aria-hidden='true'>
                    {icon}
                </div>
                <h2 id='bot-result-modal-title' className='bot-result-modal__title'>
                    {title}
                </h2>
                {subtitle && <p className='bot-result-modal__subtitle'>{subtitle}</p>}
                {has_amount && (
                    <div className='bot-result-modal__amount-box'>
                        <span className='bot-result-modal__amount-label'>{amount_label}</span>
                        <span className='bot-result-modal__amount'>{amount}</span>
                    </div>
                )}
                <button type='button' className='bot-result-modal__button' onClick={onClose} autoFocus>
                    {localize('OK')}
                </button>
            </div>
        </div>,
        document.body
    );
});

export default BotResultModal;
