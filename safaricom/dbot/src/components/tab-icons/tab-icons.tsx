import React from 'react';

// Solid (fill-only) icons for the main tabs. The tab styles force `fill` and `stroke: none`
// on every svg element, so these must not rely on strokes.

type TTabIconProps = {
    size?: string;
    fill?: string;
};

const TabIcon = ({ size = '20px', fill = 'var(--text-general)', children }: React.PropsWithChildren<TTabIconProps>) => (
    <svg width={size} height={size} viewBox='0 0 24 24' fill={fill} xmlns='http://www.w3.org/2000/svg' aria-hidden>
        {children}
    </svg>
);

export const DashboardTabIcon = (props: TTabIconProps) => (
    <TabIcon {...props}>
        <path d='M4 3h6a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z' />
        <path d='M14 3h6a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z' />
        <path d='M14 11h6a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1z' />
        <path d='M4 15h6a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1z' />
    </TabIcon>
);

export const BotBuilderTabIcon = (props: TTabIconProps) => (
    <TabIcon {...props}>
        <circle cx='12' cy='2.75' r='1.75' />
        <path d='M11.25 4h1.5v3h-1.5z' />
        <path
            fillRule='evenodd'
            d='M6 6.5h12a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8.5a2 2 0 0 1 2-2zM9 10a1.75 1.75 0 1 0 0 3.5A1.75 1.75 0 0 0 9 10zm6 0a1.75 1.75 0 1 0 0 3.5 1.75 1.75 0 0 0 0-3.5zm-6 5.5V17h6v-1.5z'
        />
        <path d='M1 10.5h2v5H1zM21 10.5h2v5h-2z' />
    </TabIcon>
);

export const MatchesTabIcon = (props: TTabIconProps) => (
    <TabIcon {...props}>
        <path
            fillRule='evenodd'
            d='M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm0 2a8 8 0 1 0 0 16 8 8 0 0 0 0-16z'
        />
        <path d='M7.5 9h9v2h-9zM7.5 13h9v2h-9z' />
    </TabIcon>
);

export const ChartsTabIcon =(props: TTabIconProps) => (
    <TabIcon {...props}>
        <path d='M5.25 5h1.5v14h-1.5z' />
        <path d='M4 8h4v8H4z' />
        <path d='M11.25 2h1.5v15h-1.5z' />
        <path d='M10 5h4v8h-4z' />
        <path d='M17.25 7h1.5v15h-1.5z' />
        <path d='M16 10h4v8h-4z' />
    </TabIcon>
);

export const TradingBotsTabIcon = (props: TTabIconProps) => (
    <TabIcon {...props}>
        <path d='M13.5 1.5L4 13.5h6.5L9.5 22.5 20 10h-6.75z' />
    </TabIcon>
);

export const DtraderTabIcon = (props: TTabIconProps) => (
    <TabIcon {...props}>
        <path d='M7 2l5.5 6.5H9V17H5V8.5H1.5z' />
        <path d='M17 22l-5.5-6.5H15V7h4v8.5h3.5z' />
    </TabIcon>
);

export const BulkTraderTabIcon = (props: TTabIconProps) => (
    <TabIcon {...props}>
        <path d='M12 2l10 5-10 5L2 7z' />
        <path d='M4.2 10.4L12 14.3l7.8-3.9 2.2 1.1-10 5-10-5z' />
        <path d='M4.2 15.4L12 19.3l7.8-3.9 2.2 1.1-10 5-10-5z' />
    </TabIcon>
);

export const AviatorTabIcon = (props: TTabIconProps) => (
    <TabIcon {...props}>
        <path d='M21.5 3.2c.8.8.6 2-.4 3l-3.6 3.6 2.2 9.3-1.8 1.8-4.3-7.3-3.4 3.4.4 3.1-1.4 1.4-2-3.9-3.9-2 1.4-1.4 3.1.4 3.4-3.4-7.3-4.3 1.8-1.8 9.3 2.2 3.6-3.6c1-1 2.2-1.2 3-.4z' />
    </TabIcon>
);

export const AnalysisToolTabIcon =(props: TTabIconProps) => (
    <TabIcon {...props}>
        <path
            fillRule='evenodd'
            d='M10.5 2.5a8 8 0 0 1 6.32 12.9l5.39 5.39-1.42 1.42-5.39-5.39A8 8 0 1 1 10.5 2.5zm0 2a6 6 0 1 0 0 12 6 6 0 0 0 0-12z'
        />
        <path d='M7 10.5h1.75v3.5H7zM9.625 7.5h1.75V14h-1.75zM12.25 9h1.75v5h-1.75z' />
    </TabIcon>
);

export const CopyTradingTabIcon = (props: TTabIconProps) => (
    <TabIcon {...props}>
        <circle cx='9' cy='7' r='4' />
        <path d='M1 20c0-3.9 3.6-6 8-6s8 2.1 8 6v1H1z' />
        <circle cx='17.5' cy='7.5' r='3' />
        <path d='M17.6 13.6c3 .4 5.4 2.2 5.4 5.9V21h-4.5v-1c0-2.5-.9-4.6-2.6-5.9.5-.3 1.1-.5 1.7-.5z' />
    </TabIcon>
);

export const TradingViewTabIcon = (props: TTabIconProps) => (
    <TabIcon {...props}>
        <path
            fillRule='evenodd'
            d='M3 3h18a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zm1 2v10h16V5z'
        />
        <path d='M5 12.6l4-4 3 3 5.3-5.3 1.4 1.4-6.7 6.7-3-3-2.6 2.6z' />
        <path d='M11 17h2v2h-2zM7.5 19h9v2h-9z' />
    </TabIcon>
);

export const DualEdgeTabIcon = (props: TTabIconProps) => (
    <TabIcon {...props}>
        <path d='M8 3L2 8.5 8 14v-3.75h8v-3.5H8z' />
        <path d='M16 10l6 5.5-6 5.5v-3.75H8v-3.5h8z' />
    </TabIcon>
);

export const HybridBotsTabIcon = (props: TTabIconProps) => (
    <TabIcon {...props}>
        <path
            fillRule='evenodd'
            d='M7 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zm2 4v6h6V9z'
        />
        <path d='M10.5 10.5h3v3h-3z' />
        <path d='M8 1.5h1.5V5H8zM11.25 1.5h1.5V5h-1.5zM14.5 1.5H16V5h-1.5z' />
        <path d='M8 19h1.5v3.5H8zM11.25 19h1.5v3.5h-1.5zM14.5 19H16v3.5h-1.5z' />
        <path d='M1.5 8H5v1.5H1.5zM1.5 11.25H5v1.5H1.5zM1.5 14.5H5V16H1.5z' />
        <path d='M19 8h3.5v1.5H19zM19 11.25h3.5v1.5H19zM19 14.5h3.5V16H19z' />
    </TabIcon>
);

export const SignalsScannerTabIcon = (props: TTabIconProps) => (
    <TabIcon {...props}>
        <path d='M10.5 10.5h3v3h-3z' />
        <path d='M7.05 5.64l1.42 1.42a5 5 0 0 0 0 9.88l-1.42 1.42a7 7 0 0 1 0-12.72zM16.95 5.64a7 7 0 0 1 0 12.72l-1.42-1.42a5 5 0 0 0 0-9.88z' />
        <path d='M4.22 2.81l1.42 1.42a11 11 0 0 0 0 15.54l-1.42 1.42a13 13 0 0 1 0-18.38zM19.78 2.81a13 13 0 0 1 0 18.38l-1.42-1.42a11 11 0 0 0 0-15.54z' />
    </TabIcon>
);

export const ProScannerTabIcon = (props: TTabIconProps) => (
    <TabIcon {...props}>
        <path
            fillRule='evenodd'
            d='M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm0 2a8 8 0 1 0 0 16 8 8 0 0 0 0-16z'
        />
        <path fillRule='evenodd' d='M12 7a5 5 0 1 1 0 10 5 5 0 0 1 0-10zm0 2a3 3 0 1 0 0 6 3 3 0 0 0 0-6z' />
        <path d='M12 12l6.36-6.36 1.06 1.06L13.06 13.06z' />
        <circle cx='12' cy='12' r='1.5' />
    </TabIcon>
);

export const AutoTraderTabIcon =(props: TTabIconProps) => (
    <TabIcon {...props}>
        <path fillRule='evenodd' d='M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm0 2a8 8 0 1 0 0 16 8 8 0 0 0 0-16z' />
        <path d='M9.75 7.5L16.5 12l-6.75 4.5z' />
    </TabIcon>
);
