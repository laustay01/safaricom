import React, { useState } from 'react';
import FreeBots from './free-bots';
import RiskCalculator from './risk-calculator-pro';
import AutomatedBots from './automated-bots/automated-bots';
import { Localize } from '@deriv-com/translations';
import { LabelPairedPuzzlePieceTwoCaptionBoldIcon } from '@deriv/quill-icons/LabelPaired';
import './trading-bots.scss';

type TradingBotSubTab = 'free-bots' | 'automated-bots' | 'calculator';

const TABS: { id: TradingBotSubTab; label: string }[] = [
    { id: 'free-bots', label: 'Free Bots' },
    { id: 'automated-bots', label: 'Automated Bots' },
    { id: 'calculator', label: 'Calculator' },
];

const TradingBots: React.FC = () => {
    const [active_tool, setActiveTool] = useState<TradingBotSubTab>('free-bots');

    const renderContent = () => {
        switch (active_tool) {
            case 'free-bots':
                return <FreeBots />;
            case 'automated-bots':
                return <AutomatedBots />;
            case 'calculator':
                return <RiskCalculator />;
            default:
                return null;
        }
    };

    return (
        <div className='trading-bots'>
            <div className='trading-bots__cards-container'>
                {TABS.map(tab => (
                    <div
                        key={tab.id}
                        className={`trading-bots__card trading-bots__card--light ${active_tool === tab.id ? 'trading-bots__card--active' : ''}`}
                        onClick={() => setActiveTool(tab.id)}
                    >
                        <div className='trading-bots__card-content'>
                            <LabelPairedPuzzlePieceTwoCaptionBoldIcon
                                height='16px'
                                width='16px'
                                fill={active_tool === tab.id ? '#3b82f6' : '#1e3a8a'}
                            />
                            <span className='trading-bots__card-label'>
                                <Localize i18n_default_text={tab.label} />
                            </span>
                        </div>
                    </div>
                ))}
            </div>
            {active_tool && <div className='trading-bots__content'>{renderContent()}</div>}
        </div>
    );
};

export default TradingBots;