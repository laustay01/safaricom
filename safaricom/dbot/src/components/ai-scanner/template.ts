import type { TEntryParams, TScanSignal } from './types';

export const normalizeEntryParams = (p: TEntryParams): TEntryParams => ({
    stake: Math.max(0.35, Number.isFinite(p.stake) ? p.stake : 0.5),
    martingale: Math.max(1, Number.isFinite(p.martingale) ? p.martingale : 2),
    numberOfWins: Math.max(1, Math.floor(Number.isFinite(p.numberOfWins) ? p.numberOfWins : 5)),
    stopLoss: Math.max(0, Math.floor(Number.isFinite(p.stopLoss) ? p.stopLoss : 50)),
    useMartingale: !!p.useMartingale,
});

export const applyAiSignalTemplate = (templateXml: string, signal: TScanSignal, params: TEntryParams): string => {
    const parser = new DOMParser();
    const serializer = new XMLSerializer();
    const doc = parser.parseFromString(templateXml, 'text/xml');

    const setFieldText = (fieldName: string, value: string) => {
        Array.from(doc.getElementsByTagName('field')).forEach(el => {
            if ((el as Element).getAttribute('name') !== fieldName) return;
            el.textContent = value;
        });
    };

    // Trade definition fields
    setFieldText('MARKET_LIST', 'synthetic_index');
    setFieldText('SUBMARKET_LIST', 'random_index');
    setFieldText('SYMBOL_LIST', signal.symbol);
    setFieldText('TYPE_LIST', signal.profile.contractType);
    setFieldText('PURCHASE_LIST', signal.profile.contractType);

    const setVariableNumber = (variableName: string, value: number) => {
        const blocks = Array.from(doc.getElementsByTagName('block')).filter(
            el => (el as Element).getAttribute('type') === 'variables_set'
        ) as Element[];

        for (const block of blocks) {
            const varField = Array.from(block.getElementsByTagName('field')).find(
                el => (el as Element).getAttribute('name') === 'VAR'
            ) as Element | undefined;
            const label = varField?.textContent?.trim();
            if (label !== variableName) continue;

            const numField = Array.from(block.getElementsByTagName('field')).find(
                el => (el as Element).getAttribute('name') === 'NUM'
            ) as Element | undefined;
            if (numField) numField.textContent = String(value);
        }
    };

    const setVariableBool = (variableName: string, value: boolean) => {
        const blocks = Array.from(doc.getElementsByTagName('block')).filter(
            el => (el as Element).getAttribute('type') === 'variables_set'
        ) as Element[];

        for (const block of blocks) {
            const varField = Array.from(block.getElementsByTagName('field')).find(
                el => (el as Element).getAttribute('name') === 'VAR'
            ) as Element | undefined;
            const label = varField?.textContent?.trim();
            if (label !== variableName) continue;

            const boolField = Array.from(block.getElementsByTagName('field')).find(
                el => (el as Element).getAttribute('name') === 'BOOL'
            ) as Element | undefined;
            if (boolField) boolField.textContent = value ? 'TRUE' : 'FALSE';
        }
    };

    // Variable sets (these names must match the template XML variable labels)
    setVariableNumber('Initial Prediction', signal.profile.initialPrediction);
    setVariableNumber('Recovery Prediction', signal.profile.recoveryPrediction);
    setVariableNumber('Entry Point Digit', signal.entryPointDigit);
    setVariableNumber('Stake', params.stake);
    setVariableNumber('Martangle', params.martingale);
    setVariableNumber('Number of Wins', params.numberOfWins);
    setVariableNumber('Stop Loss', params.stopLoss);
    setVariableBool('Use Martingale', params.useMartingale);

    return serializer.serializeToString(doc);
};

