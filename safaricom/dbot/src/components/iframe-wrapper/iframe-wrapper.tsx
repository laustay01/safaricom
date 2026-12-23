import React, { useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import './iframe-wrapper.scss';
import { V2GetActiveToken, V2GetActiveClientId } from '@/external/bot-skeleton/services/api/appId';
import { getAppId } from '@/components/shared/utils/config/config';
import { useStore } from '@/hooks/useStore';
import { contract_stages } from '@/constants/contract-stage';
import { OAuthTokenExchangeService } from '@/services/oauth-token-exchange.service';
import {
    buildAccountChangedPayload,
    buildDTraderEmbedAuthMessage,
    buildDTraderV2PostMessagePayload,
    getDTraderV2EmbedFingerprint,
} from '@/utils/dtrader-v2-embed';

interface IframeWrapperProps {
    src: string;
    title: string;
    className?: string;
}

const IframeWrapper: React.FC<IframeWrapperProps> = observer(({ src, title, className = '' }) => {
    const iframeRef = useRef<HTMLIFrameElement>(null);
    const [hasError, setHasError] = useState(false);
    const [isLoading, setIsLoading] = useState(true);
    const { transactions, run_panel, client } = useStore();

    useEffect(() => {
        const iframe = iframeRef.current;
        if (!iframe) return;
        let did_load = false;

        const iframeOrigin = (() => {
            try {
                return new URL(src).origin;
            } catch {
                return null;
            }
        })();

        // Verify stores are available
        if (!transactions || !run_panel) {
            console.warn(`?? [${title}] Stores not available:`, {
                transactions: !!transactions,
                run_panel: !!run_panel,
                client: !!client,
            });
        } else {
            console.log(`? [${title}] Stores available:`, {
                transactions: !!transactions,
                run_panel: !!run_panel,
                client: !!client,
            });
        }

        const resolveTokenForIframe = () =>
            OAuthTokenExchangeService.getAccessToken() || V2GetActiveToken();

        // Iframe's real origin (from DTRADER_EMBED_READY) — avoids postMessage mismatch vs parsed `src`.
        let iframePostOrigin: string | null = null;
        let authSendTimer: ReturnType<typeof setTimeout> | null = null;
        let dtraderAuthSentForSession = false;

        const scheduleSendAuth = (target_window?: Window | null, target_origin?: string | null) => {
            if (authSendTimer) clearTimeout(authSendTimer);
            authSendTimer = setTimeout(() => {
                authSendTimer = null;
                void sendAuthData(target_window, target_origin);
            }, 150);
        };

        // Function to send auth data to iframe
        const sendAuthData = (target_window?: Window | null, target_origin?: string | null) => {
            const win = target_window || iframe.contentWindow;
            if (!win) return;

            if (title === 'DTrader') {
                try {
                    // Use '*' until we know the iframe origin — never use parsed `src` on about:blank.
                    const postTarget = target_origin || iframePostOrigin || '*';

                    // 1) money8gg-style v2 OAuth handshake (primary)
                    const accountChanged = buildAccountChangedPayload();
                    const embedMsg = buildDTraderEmbedAuthMessage();
                    const legacyPayload = buildDTraderV2PostMessagePayload();
                    const hasEmbedSession =
                        !!accountChanged ||
                        embedMsg.type === 'DTRADER_AUTH' ||
                        (legacyPayload.type === 'V2_AUTH' && !('clear' in legacyPayload && legacyPayload.clear));

                    // Do not post LOGOUT when a real auth payload follows in this same burst.
                    // The embed treats LOGOUT as "wipe and reload", which loops the iframe.
                    if (accountChanged) {
                        win.postMessage(accountChanged, postTarget);
                        console.log(
                            `[${title}] Sent ACCOUNT_CHANGED (loginid: ${accountChanged.newLoginId.substring(0, 4)}..., app_id: ${accountChanged.appId})`
                        );
                    } else if (!hasEmbedSession) {
                        win.postMessage({ type: 'LOGOUT' }, postTarget);
                        console.log(`[${title}] Sent LOGOUT (no OAuth session for iframe)`);
                    }

                    // 2) derivatives-trading-platform embed bridge (secondary)
                    win.postMessage(embedMsg, postTarget);
                    if (embedMsg.type === 'DTRADER_AUTH') {
                        console.log(
                            `[${title}] Sent DTRADER_AUTH (loginid: ${embedMsg.payload.active_loginid.substring(0, 4)}..., app_id: ${embedMsg.payload.app_id})`
                        );
                    }

                    win.postMessage(legacyPayload, postTarget);

                    if (accountChanged || embedMsg.type === 'DTRADER_AUTH') {
                        dtraderAuthSentForSession = true;
                    }
                } catch (error) {
                    console.error('Error sending DTrader embed auth to iframe:', error);
                }
                return;
            }

            const token = resolveTokenForIframe();
            const loginid = V2GetActiveClientId();
            const appId = getAppId(); // Get the current app ID

            const origin = target_origin || iframeOrigin;

            if (token && loginid && win) {
                try {
                    const postMessageTarget = origin || '*';
                    // Send auth token, loginid, and appId to iframe
                    win.postMessage(
                        {
                            type: 'AUTH_TOKEN',
                            token,
                            loginid,
                            appId, // Add appId to the message
                            timestamp: Date.now(),
                        },
                        postMessageTarget
                    );
                    console.log(
                        `?? [${title}] Sent auth token to iframe (loginid: ${loginid?.substring(0, 4)}..., appId: ${appId}, targetOrigin: ${postMessageTarget})`
                    );
                } catch (error) {
                    console.error('Error sending auth data to iframe:', error);
                }
            } else {
                console.warn(
                    `?? [${title}] No auth token available to send (token: ${!!token}, loginid: ${!!loginid}, appId: ${!!appId}, contentWindow: ${!!win})`
                );
            }
        };

        const isMessageFromOurIframe = (event: MessageEvent) =>
            iframe.contentWindow != null && event.source === iframe.contentWindow;

        // Listen for messages from iframe (auth requests and trade events)
        const handleMessage = (event: MessageEvent) => {
            // The embed host does not filter origin (uses '*'). Strict origin match breaks DTrader if the
            // embedded app redirects (e.g. path or www) so reported origin differs from `src` used here.
            if (iframeOrigin && event.origin !== iframeOrigin) {
                if (title !== 'DTrader' || !isMessageFromOurIframe(event)) return;
            }

            // Debug: Log all messages from iframe
            if (event.data && event.data.type) {
                console.log(`?? [${title}] Received message from iframe:`, event.data.type, event.data);
            }

            if (!event.data || !event.data.type) return;

            if (title === 'DTrader' && event.data.type === 'COMPONENTS_READY') {
                setIsLoading(false);
                setHasError(false);
                return;
            }

            // Handle auth requests
            if (
                event.data.type === 'REQUEST_AUTH' ||
                event.data.type === 'DTRADER_REQUEST_AUTH' ||
                event.data.type === 'DTRADER_EMBED_READY' ||
                event.data.type === 'DTRADER_READY'
            ) {
                if (title === 'DTrader' && event.origin) {
                    iframePostOrigin = event.origin;
                }
                console.log(`[${title}] Received ${event.data.type} from iframe, sending auth...`);
                const source_window = (event.source as Window) || iframe.contentWindow;
                if (title === 'DTrader') {
                    if (event.data.type === 'DTRADER_REQUEST_AUTH' || !dtraderAuthSentForSession) {
                        scheduleSendAuth(source_window, event.origin);
                    }
                } else {
                    sendAuthData(source_window, event.origin);
                }
                return;
            }

            // Handle trade events from Hyperbot iframe
            if (event.data.type === 'TRADE_PLACED' || event.data.type === 'CONTRACT_EVENT') {
                const tradeData = event.data;

                console.log(`?? [${title}] Received trade event from iframe:`, tradeData);

                // Initialize run panel on first trade (like other bots do)
                if (run_panel && !run_panel.run_id) {
                    // Generate run_id based on title (e.g., "Hyperbot" -> "hyperbot", "Diffbot" -> "diffbot")
                    const botName = title.toLowerCase().replace(/\s+/g, '');
                    run_panel.run_id = `${botName}-${Date.now()}`;
                    run_panel.setIsRunning(true);
                    run_panel.setContractStage(contract_stages.STARTING);
                    console.log(`?? [${title}] Initialized run panel with run_id:`, run_panel.run_id);
                }

                // Add to transactions panel
                if (transactions?.onBotContractEvent && tradeData.contract_id) {
                    try {
                        const contractData = {
                            contract_id: tradeData.contract_id,
                            transaction_ids: {
                                buy: tradeData.transaction_id || tradeData.buy_transaction_id,
                            },
                            buy_price: tradeData.buy_price || tradeData.price || 0,
                            currency: tradeData.currency || client?.currency || 'USD',
                            contract_type:
                                tradeData.contract_type ||
                                (title.toLowerCase().includes('matches')
                                    ? 'DIGITMATCH'
                                    : title.toLowerCase().includes('diffbot')
                                      ? 'DIGITDIFF'
                                      : title.toLowerCase().includes('speedbot')
                                        ? 'DIGITUNDER'
                                        : 'DIGITUNDER'), // Default based on bot type (SpeedBot can use DIGITUNDER, DIGITOVER, DIGITEVEN, DIGITODD, DIGITMATCH, DIGITDIFF)
                            underlying: tradeData.underlying || tradeData.symbol || '',
                            display_name: tradeData.display_name || tradeData.underlying || tradeData.symbol || '',
                            date_start: tradeData.date_start || Math.floor(Date.now() / 1000),
                            status: tradeData.status || 'open',
                        };

                        console.log(`?? [${title}] Calling onBotContractEvent with:`, contractData);
                        transactions.onBotContractEvent(contractData);
                        console.log(`? [${title}] Added trade to Run Panel:`, contractData.contract_id);

                        // Update run panel state
                        if (run_panel) {
                            run_panel.setHasOpenContract(true);
                            run_panel.setContractStage(contract_stages.PURCHASE_SENT);
                            // Open run panel drawer if not already open
                            if (!run_panel.is_drawer_open) {
                                run_panel.toggleDrawer(true);
                            }
                            // Switch to transactions tab
                            run_panel.setActiveTabIndex(1);
                        }

                        // Verify transaction was added
                        setTimeout(() => {
                            const transactionList = transactions?.transactions || [];
                            console.log(`?? [${title}] Current transactions count:`, transactionList.length);
                            const found = transactionList.find(
                                (t: any) => t.data?.contract_id === contractData.contract_id
                            );
                            if (found) {
                                console.log(`? [${title}] Transaction confirmed in store:`, found);
                            } else {
                                console.warn(`?? [${title}] Transaction not found in store!`);
                            }
                        }, 100);
                    } catch (error) {
                        console.error(`? [${title}] Error adding trade to Run Panel:`, error);
                        console.error(`? [${title}] Error details:`, error instanceof Error ? error.stack : error);
                    }
                } else {
                    console.warn(`?? [${title}] Cannot add trade - missing transactions store or contract_id`);
                    console.warn(
                        `?? [${title}] transactions:`,
                        !!transactions,
                        'onBotContractEvent:',
                        !!transactions?.onBotContractEvent,
                        'contract_id:',
                        tradeData.contract_id
                    );
                }
                return;
            }

            // Handle contract updates (when trades complete)
            if (event.data.type === 'CONTRACT_UPDATE') {
                const updateData = event.data;

                console.log(`?? [${title}] Received contract update from iframe:`, updateData);

                // The transactions store should automatically update when contract completes
                // But we can trigger a refresh if needed
                if (updateData.contract_id && transactions) {
                    // The store will handle updates via contract subscriptions
                    // This is mainly for logging
                }
                return;
            }
        };

        window.addEventListener('message', handleMessage);

        // Send auth data when iframe loads
        const handleLoad = () => {
            console.log('? Iframe loaded successfully:', src);
            did_load = true;
            // Immediately set loading to false so iframe becomes interactive
            setIsLoading(false);
            setHasError(false);
            // Wait a bit for iframe to be ready
            setTimeout(() => {
                if (title !== 'DTrader') {
                    sendAuthData();
                }
                // Ensure loading is false
                setIsLoading(false);
                // Check if iframe has content
                try {
                    if (iframe.contentWindow) {
                        console.log('? Iframe contentWindow accessible');
                        // Check if iframe actually has content (not just blank)
                        try {
                            const iframeDoc = iframe.contentDocument || iframe.contentWindow?.document;
                            if (iframeDoc) {
                                const body = iframeDoc.body;
                                if (body && body.innerHTML.trim() === '') {
                                    console.warn(
                                        '?? Iframe loaded but body is empty - might be blocked or downloading'
                                    );
                                }
                            }
                        } catch (e) {
                            // Cross-origin, can't access - this is normal
                            console.log('?? Cross-origin iframe (cannot check content directly)');
                        }
                    }
                } catch (e) {
                    console.warn('?? Cannot access iframe contentWindow (cross-origin):', e);
                }
            }, 500);
        };

        // Handle iframe errors
        const handleError = () => {
            console.error('? Iframe failed to load:', src);
            console.error('?? This might indicate the site is blocking iframe embedding or serving downloads');
            setIsLoading(false);
            setHasError(true);
        };

        // Check if iframe content is accessible (for X-Frame-Options detection)
        const checkIframeAccess = () => {
            try {
                // Try to access iframe content - if blocked, this will throw
                if (iframe.contentWindow) {
                    // Iframe is accessible (cross-origin is normal)
                    console.log('? Iframe contentWindow exists');
                    // Don't set loading to false here, wait for load event
                }
            } catch (e) {
                // Cross-origin or blocked - this is normal for cross-origin iframes
                const message = e instanceof Error ? e.message : String(e);
                console.log('?? Cross-origin iframe (normal):', message);
                // Still wait for load event
            }
        };

        // Monitor localStorage for auth token changes (login/logout)
        let lastToken = resolveTokenForIframe();
        let lastLoginId = V2GetActiveClientId();
        let lastDtraderFingerprint =
            title === 'DTrader' ? getDTraderV2EmbedFingerprint() : '';

        const checkAuthChanges = () => {
            if (title === 'DTrader') {
                if (!iframePostOrigin) return;
                const fp = getDTraderV2EmbedFingerprint();
                if (fp !== lastDtraderFingerprint) {
                    console.log(`?? [${title}] DTrader auth fingerprint changed, sending...`);
                    lastDtraderFingerprint = fp;
                    dtraderAuthSentForSession = false;
                    scheduleSendAuth();
                }
                return;
            }

            const currentToken = resolveTokenForIframe();
            const currentLoginId = V2GetActiveClientId();

            // If token changed (login or logout), send immediately
            if (currentToken !== lastToken || currentLoginId !== lastLoginId) {
                console.log(`?? [${title}] Auth state changed, sending updated token...`);
                lastToken = currentToken;
                lastLoginId = currentLoginId;
                sendAuthData();
            }
        };

        // Check for auth changes every 1 second
        const authCheckInterval = setInterval(checkAuthChanges, 1000);

        // Periodic auth resend — other iframes only; DTrader must not poll (causes WS reconnect loop).
        const intervalId =
            title === 'DTrader'
                ? null
                : setInterval(() => {
                      sendAuthData();
                  }, 5000);

        // Timeout to detect if iframe never loads
        const loadTimeout = setTimeout(() => {
            if (!did_load) {
                console.warn('?? Iframe load timeout after 10s:', src);
                console.warn('?? Check if the external site allows iframe embedding');
                setIsLoading(false);
                // Don't set error yet, might still be loading
            }
        }, 10000); // 10 second timeout

        // Listen for iframe load
        iframe.addEventListener('load', handleLoad);
        iframe.addEventListener('error', handleError);

        console.log('?? Initializing iframe:', src);

        // Test the URL to check if it's serving HTML or downloads
        fetch(src, { method: 'HEAD', mode: 'no-cors' })
            .then(() => {
                console.log('? URL is accessible');
            })
            .catch(err => {
                console.warn('?? Could not test URL (CORS):', err);
            });

        // Check access after a short delay
        setTimeout(checkIframeAccess, 2000);

        // DTrader: auth is sent when iframe posts DTRADER_EMBED_READY (and on account change).
        if (title !== 'DTrader') {
            setTimeout(() => {
                sendAuthData();
            }, 1000);
        } else {
            setTimeout(() => {
                if (!dtraderAuthSentForSession) {
                    scheduleSendAuth();
                }
            }, 2500);
        }

        // Cleanup
        return () => {
            iframe.removeEventListener('load', handleLoad);
            iframe.removeEventListener('error', handleError);
            window.removeEventListener('message', handleMessage);
            if (intervalId) clearInterval(intervalId);
            clearInterval(authCheckInterval);
            if (authSendTimer) clearTimeout(authSendTimer);
            clearTimeout(loadTimeout);
        };
    }, [src, title]);

    return (
        <div className={`iframe-wrapper ${className}`} style={{ pointerEvents: 'auto', position: 'relative' }}>
            {isLoading && !hasError && (
                <div
                    style={{
                        position: 'absolute',
                        top: '50%',
                        left: '50%',
                        transform: 'translate(-50%, -50%)',
                        color: 'var(--text-prominent)',
                        fontSize: '1.4rem',
                        zIndex: 100,
                        pointerEvents: 'none',
                        userSelect: 'none',
                    }}
                >
                    Loading {title}...
                </div>
            )}
            {hasError && (
                <div
                    style={{
                        position: 'absolute',
                        top: '50%',
                        left: '50%',
                        transform: 'translate(-50%, -50%)',
                        color: 'var(--text-prominent)',
                        fontSize: '1.4rem',
                        textAlign: 'center',
                        padding: '2rem',
                        zIndex: 1000,
                        backgroundColor: 'var(--general-main-1)',
                        borderRadius: '0.8rem',
                        boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
                    }}
                >
                    <p style={{ fontWeight: 'bold', marginBottom: '1rem' }}>Failed to load {title}</p>
                    <p
                        style={{
                            fontSize: '1rem',
                            marginTop: '1rem',
                            color: 'var(--text-less-prominent)',
                            marginBottom: '1.5rem',
                        }}
                    >
                        The external site may be blocking iframe embedding or serving downloads instead of HTML.
                        <br />
                        <br />
                        <strong>Possible causes:</strong>
                        <br />
                        � X-Frame-Options header blocking embedding
                        <br />
                        � Content-Type header causing downloads
                        <br />� CORS policy restrictions
                    </p>
                    <a
                        href={src}
                        target='_blank'
                        rel='noopener noreferrer'
                        style={{
                            display: 'inline-block',
                            padding: '0.8rem 1.6rem',
                            backgroundColor: 'var(--button-primary-default)',
                            color: 'white',
                            textDecoration: 'none',
                            borderRadius: '0.4rem',
                            fontSize: '1.2rem',
                            marginTop: '1rem',
                        }}
                    >
                        Open in New Tab
                    </a>
                </div>
            )}
            <iframe
                ref={iframeRef}
                src={src}
                title={title}
                className='iframe-wrapper__frame'
                frameBorder='0'
                allowFullScreen
                loading='eager'
                allow='accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen; display-capture'
                referrerPolicy='no-referrer-when-downgrade'
                style={{
                    display: 'block',
                    width: '100%',
                    height: '100%',
                    minHeight: '100%',
                    opacity: hasError ? 0 : 1,
                    transition: 'opacity 0.3s',
                    border: 'none',
                    background: 'transparent',
                    visibility: hasError ? 'hidden' : 'visible',
                    pointerEvents: hasError ? 'none' : 'auto',
                    zIndex: 10,
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: 0,
                }}
                onLoad={() => {
                    // Additional load handler to catch any issues
                    console.log('?? Iframe onLoad event fired');
                    setIsLoading(false);
                    // Force set loading to false after a short delay to ensure it's clickable
                    setTimeout(() => {
                        setIsLoading(false);
                        console.log('? Iframe should now be fully interactive');
                    }, 100);
                }}
            />
        </div>
    );
});

export default IframeWrapper;
