import React, { lazy, Suspense, useEffect } from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import { useLocation, useNavigate } from 'react-router-dom';
import ChunkLoader from '@/components/loader/chunk-loader';
import LoginGate, { LockBadge, useLoginGate } from '@/components/login-gate/login-gate';
import DesktopWrapper from '@/components/shared_ui/desktop-wrapper';
import Dialog from '@/components/shared_ui/dialog';
import MobileWrapper from '@/components/shared_ui/mobile-wrapper';
import Tabs from '@/components/shared_ui/tabs/tabs';
import TradingViewModal from '@/components/trading-view-chart/trading-view-modal';
import { TOOLS_REQUIRE_LOGIN } from '@/constants/access';
import { DBOT_TABS, TAB_IDS } from '@/constants/bot-contents';
import { api_base, updateWorkspaceName } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { isDbotRTL } from '@/external/bot-skeleton/utils/workspace';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { startDerivLogin } from '@/utils/start-deriv-login';
import {
    AnalysisToolTabIcon,
    AutoTraderTabIcon,
    AviatorTabIcon,
    BotBuilderTabIcon,
    BulkTraderTabIcon,
    ChartsTabIcon,
    CopyTradingTabIcon,
    DashboardTabIcon,
    DtraderTabIcon,
    DualEdgeTabIcon,
    HybridBotsTabIcon,
    MatchesTabIcon,
    ProScannerTabIcon,
    SignalsScannerTabIcon,
    TradingBotsTabIcon,
    TradingViewTabIcon,
} from '@/components/tab-icons/tab-icons';
import { Localize, localize } from '@deriv-com/translations';
import { useDevice } from '@deriv-com/ui';
import RunPanel from '../../components/run-panel';
import SpeedBotFloatingStop from '../../components/speedbot-floating-stop';
import AiScannerButton from '../../components/ai-scanner/ai-scanner';
import ChartModal from '../chart/chart-modal';
import Dashboard from '../dashboard';
import RunStrategy from '../dashboard/run-strategy';
import YouTubeOverlay from '@/components/youtube-overlay';
import { IS_EMBEDDED } from '../../embed/embedded';
import './main.scss';

const ChartWrapper = lazy(() => import('../chart/chart-wrapper'));

const TradingView = lazy(() => import('../tradingview'));
const Matches = lazy(() => import('../matches'));
// const Competition = lazy(() => import('../competition'));
// const LiveStream = lazy(() => import('../live-stream'));
// Analysis tool entry now lives at src/pages/analysis-tool/analysis-tool.tsx
const AnalysisTools = lazy(() => import('../analysis-tool'));
const CopyTrading = lazy(() => import('../copy-trading'));
const ProTool = lazy(() => import('../pro-tool'));
const Dtrader = lazy(() => import(/* webpackPrefetch: true */ '../dtrader'));
const BulkTrader = lazy(() => import('../bulk-trader'));
const Aviator = lazy(() => import('../aviator/aviator'));
const DualEdge = lazy(() => import('../dual-edge/dual-edge'));
const AutoTrader = lazy(() => import('../auto-trader'));
const SignalsScanner = lazy(() => import('../signals-scanner'));
const ProScanner = lazy(() => import('../pro-scanner'));
// Import TradingBots directly instead of lazy loading for faster access
import TradingBots from '../free-bots/trading-bots';
import HybridBots from '../hybrid-bots';

const AppWrapper = observer(() => {
    const { connectionStatus } = useApiBase();
    const { dashboard, load_modal, run_panel, quick_strategy, summary_card } = useStore();
    const {
        active_tab,
        active_tour,
        is_chart_modal_visible,
        is_trading_view_modal_visible,
        setActiveTab,
        setWebSocketState,
        setActiveTour,
        setTourDialogVisibility,
    } = dashboard;
    const { dashboard_strategies } = load_modal;
    const {
        is_dialog_open,
        is_drawer_open,
        dialog_options,
        onCancelButtonClick,
        onCloseDialog,
        onOkButtonClick,
        stopBot,
    } = run_panel;
    const { is_open } = quick_strategy;
    const { cancel_button_text, ok_button_text, title, message, dismissable, is_closed_on_cancel } = dialog_options as {
        [key: string]: string;
    };
    const { clear } = summary_card;
    const { DASHBOARD, BOT_BUILDER, TRADING_BOTS } = DBOT_TABS;
    const init_render = React.useRef(true);
    const hash = [
        'dashboard',
        'bot_builder',
        'trading_bots',
        'dtrader',
        'signals_scanner',
        'pro_scanner',
        'dual_edge',
        'auto_trader',
        'matches',
        'chart',
        'bulk_trader',
        'aviator',
        'analysis_tool',
        'copy_trading',
        'tradingview',
        'hybrid_bots',
        'competition',
        'live_stream',
    ];
    const { isDesktop } = useDevice();
    const location = useLocation();
    const navigate = useNavigate();
    const gate_status = useLoginGate();
    // Tabs open for everyone unless TOOLS_REQUIRE_LOGIN puts them behind the login gate
    const is_unlocked = !TOOLS_REQUIRE_LOGIN || gate_status === 'unlocked';
    const is_active_tab_open = is_unlocked;
    // Removed tab shadow states to fix mobile edge fading issue

    let tab_value: number | string = active_tab;
    const GetHashedValue = (tab: number) => {
        tab_value = location.hash?.split('#')[1];
        if (!tab_value) return tab;
        return Number(hash.indexOf(String(tab_value)));
    };
    const active_hash_tab = GetHashedValue(active_tab);

    // Removed intersection observer for tab shadows to fix mobile edge fading

    React.useEffect(() => {
        if (connectionStatus !== CONNECTION_STATUS.OPENED) {
            const is_bot_running = document.getElementById('db-animation__stop-button') !== null;
            if (is_bot_running) {
                clear();
                stopBot();
                api_base.setIsRunning(false);
                setWebSocketState(false);
            }
        }
    }, [clear, connectionStatus, setWebSocketState, stopBot]);

    // Removed updateTabShadowsHeight function to fix mobile edge fading

    React.useEffect(() => {
        // Removed updateTabShadowsHeight call to fix mobile edge fading

        if (is_open) {
            setTourDialogVisibility(false);
        }

        // Tour guides belong to Dashboard / Bot Builder; don't let them cover other tabs
        if (active_tab !== DBOT_TABS.DASHBOARD && active_tab !== DBOT_TABS.BOT_BUILDER) {
            setTourDialogVisibility(false);
        }

        if (init_render.current) {
            // Open the tab named in the link (e.g. #dual_edge), otherwise start on Bot Builder.
            const hash_index = hash.indexOf(location.hash.replace('#', ''));
            // Competition / Live Stream tabs are disabled, so only accept tabs that are rendered
            // Embedded in elitetrader this page is only the bot builder.
            const tabToSet = IS_EMBEDDED
                ? DBOT_TABS.BOT_BUILDER
                : hash_index >= 0 && hash_index <= DBOT_TABS.HYBRID_BOTS
                  ? hash_index
                  : DBOT_TABS.BOT_BUILDER;
            setActiveTab(tabToSet);
            if (!isDesktop) handleTabChange(tabToSet);
            navigate(`#${hash[tabToSet] || hash[DBOT_TABS.BOT_BUILDER]}`);
            init_render.current = false;
        } else {
            navigate(`#${hash[active_tab] || hash[DBOT_TABS.BOT_BUILDER]}`);
        }
        if (active_tour !== '') {
            setActiveTour('');
        }

        // Prevent scrolling when tutorial tab is active (only on mobile)
        const mainElement = document.querySelector('.main__container');
        if (active_tab === DBOT_TABS.TUTORIAL && !isDesktop) {
            document.body.style.overflow = 'hidden';
            if (mainElement instanceof HTMLElement) {
                mainElement.classList.add('no-scroll');
            }
        } else {
            document.body.style.overflow = '';
            if (mainElement instanceof HTMLElement) {
                mainElement.classList.remove('no-scroll');
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [active_tab]);

    React.useEffect(() => {
        const trashcan_init_id = setTimeout(() => {
            if (active_tab === BOT_BUILDER && Blockly?.derivWorkspace?.trashcan) {
                const trashcanY = window.innerHeight - 250;
                let trashcanX;
                if (is_drawer_open) {
                    trashcanX = isDbotRTL() ? 380 : window.innerWidth - 460;
                } else {
                    trashcanX = isDbotRTL() ? 20 : window.innerWidth - 100;
                }
                Blockly?.derivWorkspace?.trashcan?.setTrashcanPosition(trashcanX, trashcanY);
            }
        }, 100);

        return () => {
            clearTimeout(trashcan_init_id); // Clear the timeout on unmount
        };
        //eslint-disable-next-line react-hooks/exhaustive-deps
    }, [active_tab, is_drawer_open]);

    useEffect(() => {
        let timer: ReturnType<typeof setTimeout>;
        if (dashboard_strategies.length > 0) {
            // Needed to pass this to the Callback Queue as on tab changes
            // document title getting override by 'Bot | Deriv' only
            timer = setTimeout(() => {
                updateWorkspaceName();
            });
        }
        return () => {
            if (timer) clearTimeout(timer);
        };
    }, [dashboard_strategies, active_tab]);

    const handleTabChange = React.useCallback(
        (tab_index: number) => {
            setActiveTab(tab_index);
            const el_id = TAB_IDS[tab_index];
            if (el_id) {
                const el_tab = document.getElementById(el_id);
                setTimeout(() => {
                    // Scroll only the tab strip sideways; scrollIntoView would also scroll the page
                    // vertically and make the tabs jump up or down
                    const tab_list = el_tab?.closest('.dc-tabs__list') as HTMLElement | null;
                    if (!el_tab || !tab_list) return;
                    const tab_rect = el_tab.getBoundingClientRect();
                    const list_rect = tab_list.getBoundingClientRect();
                    const offset = tab_rect.left - list_rect.left - (list_rect.width - tab_rect.width) / 2;
                    tab_list.scrollBy({ left: offset, behavior: 'smooth' });
                }, 10);
            }
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [active_tab]
    );

    // Same login as the header button: straight to Deriv's sign-in page
    const handleLoginGeneration = () => startDerivLogin();

    // With TOOLS_REQUIRE_LOGIN on, every tab shows the login gate until logged in.
    // On the /callback return from Deriv the session is still being set up (the page then reloads to /),
    // so show the session loader there instead of flashing the login card.
    const gate_view_status = location.pathname === '/callback' && gate_status === 'locked' ? 'loading' : gate_status;
    const renderGated = (content: React.ReactNode) =>
        is_unlocked ? content : <LoginGate status={gate_view_status} onLogin={handleLoginGeneration} />;
    const lock_badge = is_unlocked ? null : <LockBadge />;

    return (
        <React.Fragment>
            <div className={classNames('main', { 'main--embedded': IS_EMBEDDED })}>
                <div
                    className={classNames('main__container', {
                        'main__container--active': active_tour && active_tab === DASHBOARD && !isDesktop,
                    })}
                >
                    <div>
                        <Tabs active_index={active_tab} className='main__tabs' onTabItemClick={handleTabChange} top>
                            <div
                                label={
                                    <>
                                        <DashboardTabIcon />
                                        <Localize i18n_default_text='Dashboard' />
                                        {lock_badge}
                                    </>
                                }
                                id='id-dbot-dashboard'
                            >
                                {renderGated(<Dashboard handleTabChange={handleTabChange} />)}
                            </div>
                            <div
                                label={
                                    <>
                                        <BotBuilderTabIcon />
                                        <Localize i18n_default_text='Bot Builder' />
                                        {lock_badge}
                                    </>
                                }
                                id='id-bot-builder'
                            >
                                {/* The Blockly workspace is rendered outside the tabs and hidden while locked */}
                                {renderGated(null)}
                            </div>
                            <div
                                label={
                                    <>
                                        <TradingBotsTabIcon />
                                        <Localize i18n_default_text='Trading Bots' />
                                        {lock_badge}
                                    </>
                                }
                                id='id-trading-bots'
                            >
                                {renderGated(<TradingBots />)}
                            </div>
                            <div
                                label={
                                    <>
                                        <DtraderTabIcon />
                                        <Localize i18n_default_text='dtrader' />
                                        {lock_badge}
                                    </>
                                }
                                id='id-dtrader'
                            >
                                <Suspense
                                    fallback={<ChunkLoader message={localize('Please wait, loading dtrader...')} />}
                                >
                                    {renderGated(<Dtrader />)}
                                </Suspense>
                            </div>
                            <div
                                label={
                                    <>
                                        <SignalsScannerTabIcon />
                                        <Localize i18n_default_text='Signals Scanner' />
                                        {lock_badge}
                                    </>
                                }
                                id='id-signals-scanner'
                            >
                                <Suspense
                                    fallback={
                                        <ChunkLoader message={localize('Please wait, loading Signals Scanner...')} />
                                    }
                                >
                                    {renderGated(<SignalsScanner />)}
                                </Suspense>
                            </div>
                            <div
                                label={
                                    <>
                                        <ProScannerTabIcon />
                                        <Localize i18n_default_text='Pro Scanner' />
                                        {lock_badge}
                                    </>
                                }
                                id='id-pro-scanner'
                            >
                                <Suspense
                                    fallback={<ChunkLoader message={localize('Please wait, loading Pro Scanner...')} />}
                                >
                                    {renderGated(<ProScanner />)}
                                </Suspense>
                            </div>
                            <div
                                label={
                                    <>
                                        <DualEdgeTabIcon />
                                        <Localize i18n_default_text='Dual Edge' />
                                        {lock_badge}
                                    </>
                                }
                                id='id-dual-edge'
                            >
                                <Suspense
                                    fallback={<ChunkLoader message={localize('Please wait, loading Dual Edge...')} />}
                                >
                                    {renderGated(<DualEdge />)}
                                </Suspense>
                            </div>
                            <div
                                label={
                                    <>
                                        <AutoTraderTabIcon />
                                        <Localize i18n_default_text='Auto Trader' />
                                        {lock_badge}
                                    </>
                                }
                                id='id-auto-trader'
                            >
                                <Suspense
                                    fallback={<ChunkLoader message={localize('Please wait, loading Auto Trader...')} />}
                                >
                                    {renderGated(<AutoTrader />)}
                                </Suspense>
                            </div>
                            <div
                                label={
                                    <>
                                        <MatchesTabIcon />
                                        <Localize i18n_default_text='Matches' />
                                        {lock_badge}
                                    </>
                                }
                                id='id-matches'
                            >
                                <Suspense
                                    fallback={<ChunkLoader message={localize('Please wait, loading Matches...')} />}
                                >
                                    {renderGated(<Matches />)}
                                </Suspense>
                            </div>
                            <div
                                label={
                                    <>
                                        <ChartsTabIcon />
                                        <Localize i18n_default_text='Charts' />
                                        {lock_badge}
                                    </>
                                }
                                id={
                                    is_chart_modal_visible || is_trading_view_modal_visible
                                        ? 'id-charts--disabled'
                                        : 'id-charts'
                                }
                            >
                                <Suspense
                                    fallback={<ChunkLoader message={localize('Please wait, loading chart...')} />}
                                >
                                    {renderGated(<ChartWrapper show_digits_stats={false} />)}
                                </Suspense>
                            </div>
                            <div
                                label={
                                    <>
                                        <BulkTraderTabIcon />
                                        <Localize i18n_default_text='Bulk Trader' />
                                        {lock_badge}
                                    </>
                                }
                                id='id-bulk-trader'
                            >
                                <Suspense
                                    fallback={<ChunkLoader message={localize('Please wait, loading Bulk Trader...')} />}
                                >
                                    {renderGated(<BulkTrader />)}
                                </Suspense>
                            </div>
                            <div
                                label={
                                    <>
                                        <AviatorTabIcon />
                                        <Localize i18n_default_text='Aviator' />
                                        {lock_badge}
                                    </>
                                }
                                id='id-aviator'
                            >
                                <Suspense
                                    fallback={<ChunkLoader message={localize('Please wait, loading Aviator...')} />}
                                >
                                    {renderGated(<Aviator onLogin={handleLoginGeneration} />)}
                                </Suspense>
                            </div>
                            <div
                                label={
                                    <>
                                        <AnalysisToolTabIcon />
                                        <Localize i18n_default_text='Analysis Tool' />
                                        {lock_badge}
                                    </>
                                }
                                id='id-analysis-tool'
                            >
                                <Suspense
                                    fallback={
                                        <ChunkLoader message={localize('Please wait, loading Analysis Tool...')} />
                                    }
                                >
                                    {renderGated(<AnalysisTools />)}
                                </Suspense>
                            </div>
                            <div
                                label={
                                    <>
                                        <CopyTradingTabIcon />
                                        <Localize i18n_default_text='Copy Trading' />
                                        {lock_badge}
                                    </>
                                }
                                id='id-copy-trading'
                            >
                                <Suspense
                                    fallback={
                                        <ChunkLoader message={localize('Please wait, loading Copy Trading...')} />
                                    }
                                >
                                    {renderGated(<CopyTrading />)}
                                </Suspense>
                            </div>
                            <div
                                label={
                                    <>
                                        <TradingViewTabIcon />
                                        <Localize i18n_default_text='TradingView' />
                                        {lock_badge}
                                    </>
                                }
                                id='id-tradingview'
                            >
                                <Suspense
                                    fallback={<ChunkLoader message={localize('Please wait, loading TradingView...')} />}
                                >
                                    {renderGated(<TradingView />)}
                                </Suspense>
                            </div>
                            <div
                                label={
                                    <>
                                        <HybridBotsTabIcon />
                                        <Localize i18n_default_text='Hybrid Bots' />
                                        {lock_badge}
                                    </>
                                }
                                id='id-hybrid-bots'
                            >
                                {renderGated(<HybridBots />)}
                            </div>
                            {/* Competition tab temporarily disabled
                            <div
                                label={
                                    <>
                                        <LabelPairedObjectsColumnCaptionRegularIcon height='16px' width='16px' fill='var(--text-general)' />
                                        <Localize i18n_default_text='Competition' />
                                        {lock_badge}
                                    </>
                                }
                                id='id-competition'
                            >
                                <Suspense
                                    fallback={<ChunkLoader message={localize('Please wait, loading Competition...')} />}
                                >
                                    <Competition />
                                </Suspense>
                            </div>
                            */}
                            {/* Live Stream tab temporarily disabled
                            <div
                                label={
                                    <>
                                        <svg width='16' height='16' viewBox='0 0 16 16' fill='none' xmlns='http://www.w3.org/2000/svg' style={{ marginRight: '4px', display: 'inline-block', verticalAlign: 'middle', flexShrink: 0 }}>
                                            <rect x='2' y='2' width='12' height='12' rx='1.5' stroke='currentColor' strokeWidth='1.2' fill='none' />
                                            <path d='M6.5 5L11 8L6.5 11V5Z' fill='currentColor' stroke='none' />
                                        </svg>
                                        <Localize i18n_default_text='TikTok YouTube Live' />
                                        {lock_badge}
                                    </>
                                }
                                id='id-live-stream'
                            >
                                <Suspense
                                    fallback={<ChunkLoader message={localize('Please wait, loading Live Stream...')} />}
                                >
                                    <LiveStream />
                                </Suspense>
                            </div>
                            */}
                        </Tabs>
                    </div>
                </div>
            </div>
            <DesktopWrapper>
                {/* Hide RunStrategy and RunPanel on DTrader, Competition, and LiveStream tabs - manual trading only */}
                {is_active_tab_open &&
                    active_tab !== DBOT_TABS.DTRADER &&
                    active_tab !== DBOT_TABS.DUAL_EDGE &&
                    active_tab !== DBOT_TABS.SIGNALS_SCANNER &&
                    active_tab !== DBOT_TABS.PRO_SCANNER &&
                    active_tab !== DBOT_TABS.COMPETITION &&
                    active_tab !== DBOT_TABS.LIVE_STREAM && (
                        <div className='main__run-strategy-wrapper'>
                            {active_tab !== DBOT_TABS.TRADING_BOTS &&
                                active_tab !== DBOT_TABS.BULK_TRADER &&
                                active_tab !== DBOT_TABS.AVIATOR &&
                                active_tab !== DBOT_TABS.HYBRID_BOTS &&
                                active_tab !== DBOT_TABS.AUTO_TRADER && <RunStrategy />}
                            <RunPanel />
                        </div>
                    )}
                <ChartModal />
                <TradingViewModal />
            </DesktopWrapper>
            <MobileWrapper>
                {is_active_tab_open &&
                    !is_open &&
                    active_tab !== DBOT_TABS.DTRADER &&
                    active_tab !== DBOT_TABS.DUAL_EDGE &&
                    active_tab !== DBOT_TABS.SIGNALS_SCANNER &&
                    active_tab !== DBOT_TABS.PRO_SCANNER &&
                    active_tab !== DBOT_TABS.COMPETITION &&
                    active_tab !== DBOT_TABS.LIVE_STREAM && <RunPanel />}
            </MobileWrapper>
            {is_active_tab_open && <SpeedBotFloatingStop />}
            {is_unlocked && !IS_EMBEDDED && <AiScannerButton />}
            {/* Global YouTube Overlay - persists across all tabs */}
            {!IS_EMBEDDED && <YouTubeOverlay />}
            <Dialog
                cancel_button_text={cancel_button_text || localize('Cancel')}
                className='dc-dialog__wrapper--fixed'
                confirm_button_text={ok_button_text || localize('Ok')}
                has_close_icon
                is_mobile_full_width={false}
                is_visible={is_dialog_open}
                onCancel={onCancelButtonClick}
                onClose={onCloseDialog}
                onConfirm={onOkButtonClick || onCloseDialog}
                portal_element_id='modal_root'
                title={title}
                login={handleLoginGeneration}
                dismissable={dismissable} // Prevents closing on outside clicks
                is_closed_on_cancel={is_closed_on_cancel}
            >
                {message}
            </Dialog>
        </React.Fragment>
    );
});

export default AppWrapper;
