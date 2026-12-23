import React, { useEffect, useRef } from 'react';
import AnalysisTools, { OpenTrade } from '../analysis-tool/analysis-tools';

const SIGNALS_SCANNER_URL = '/signal-analyzer/index.html';
const TRADE_MESSAGE = 'signal-analyzer:trade';

// The scanner page posts its pick here, which opens Trading Configuration filled in with it
const ScannerFrame: React.FC<{ onTrade: OpenTrade }> = ({ onTrade }) => {
    const frameRef = useRef<HTMLIFrameElement>(null);
    const onTradeRef = useRef(onTrade);
    onTradeRef.current = onTrade;

    useEffect(() => {
        const onMessage = (e: MessageEvent) => {
            if (e.origin !== window.location.origin || e.source !== frameRef.current?.contentWindow) return;
            const d = e.data;
            if (!d || d.type !== TRADE_MESSAGE || !d.preset) return;
            const p = d.preset;
            onTradeRef.current({
                symbol: String(p.symbol),
                tradeType: String(p.tradeType),
                contract: String(p.contract),
                prediction: Number(p.prediction) || 0,
                stake: String(p.stake),
                duration: String(p.duration),
            });
        };
        window.addEventListener('message', onMessage);
        return () => window.removeEventListener('message', onMessage);
    }, []);

    return (
        <div style={{ position: 'relative', width: '100%', minHeight: 'calc(100vh - 12rem)' }}>
            <iframe
                ref={frameRef}
                title='Signals Scanner'
                src={SIGNALS_SCANNER_URL}
                allow='clipboard-read; clipboard-write; fullscreen'
                style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', border: 0, display: 'block' }}
            />
        </div>
    );
};

const SignalsScanner: React.FC = () => <AnalysisTools embed={onTrade => <ScannerFrame onTrade={onTrade} />} />;

export default SignalsScanner;
