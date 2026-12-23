import React, { useEffect, useState, useCallback, useRef } from 'react';
import { TextInput } from '@deriv-com/ui';
import { observer } from 'mobx-react-lite';
import { useStore } from '@/hooks/useStore';
import { useTranslations } from '@deriv-com/translations';
import { Text, useDevice, Button } from '@deriv-com/ui';
import type { CompetitionParticipant } from '@/stores/competition-store';
import './competition.scss';

const Competition = observer(() => {
    const { localize } = useTranslations();
    const { isDesktop } = useDevice();
    const store = useStore();
    const { competition, client } = store ?? {};
    
    const [refreshInterval, setRefreshInterval] = useState<NodeJS.Timeout | null>(null);
    const [rankAnnouncementInterval, setRankAnnouncementInterval] = useState<NodeJS.Timeout | null>(null);
    const lastAnnouncedRankRef = useRef<number | null>(null);

    /**
     * Text-to-speech function (memoized to prevent recreation)
     */
    const speak = useCallback((text: string): void => {
        if ('speechSynthesis' in window) {
            try {
                // Cancel any ongoing speech
                window.speechSynthesis.cancel();
                
                const utterance = new SpeechSynthesisUtterance(text);
                utterance.rate = 0.9; // Slightly slower for clarity
                utterance.pitch = 1;
                utterance.volume = 1;
                
                // Try to use a more natural voice if available
                const voices = window.speechSynthesis.getVoices();
                const preferredVoice = voices.find(voice => 
                    voice.lang.includes('en') && (voice.name.includes('Female') || voice.name.includes('Zira') || voice.name.includes('Samantha'))
                ) || voices.find(voice => voice.lang.includes('en'));
                
                if (preferredVoice) {
                    utterance.voice = preferredVoice;
                }
                
                window.speechSynthesis.speak(utterance);
                console.log('[Competition] 🔊 Voice announcement:', text);
            } catch (error) {
                console.warn('[Competition] ⚠️ Speech synthesis error:', error);
            }
        } else {
            console.warn('[Competition] ⚠️ Speech synthesis not supported in this browser');
        }
    }, []);

    /**
     * Announce rank (memoized)
     */
    const announceRank = useCallback((rank: number): void => {
        if (rank > 0) {
            const rankText = rank === 1 
                ? 'You are now ranked number one'
                : `You are now ranked number ${rank}`;
            speak(rankText);
        }
    }, [speak]);

    /**
     * Announce welcome message when entering competition (memoized)
     */
    const announceWelcome = useCallback((): void => {
        const welcomeMessage = 'Welcome to the competition. Just be honest, do not deposit any money once you begin trading, or else you will be disqualified.';
        speak(welcomeMessage);
    }, [speak]);

    // Load participants and sync balance periodically
    useEffect(() => {
        if (competition && client?.loginid) {
            const loginid = client.loginid;
            const checkIsAdmin = () => competition.isSpecialCR(loginid);

            // Load initial participants and settings
            void competition.loadParticipants();
            void competition.loadSettings(); // Load settings for all users

            // Initial sync with current balance
            if (competition.hasStartedCompetition(loginid)) {
                void competition.syncBalance(loginid);
            }

            // Set up periodic sync every 3 seconds
            const interval = setInterval(() => {
                if (competition.hasStartedCompetition(loginid)) {
                    void competition.syncBalance(loginid);
                }
                // Refresh leaderboard and settings to check for winners
                void competition.loadParticipants();
                void competition.loadSettings(); // Always reload settings to check if competition stopped and get required growth percentage
            }, 3000); // Check every 3 seconds

            setRefreshInterval(interval);

            return () => {
                if (interval) clearInterval(interval);
            };
        }
    }, [competition, client?.loginid]);

    if (!competition) {
        return (
            <div className='competition-container'>
                <div className='competition-error'>
                    <Text size='lg'>{localize('Competition feature is not available')}</Text>
                </div>
            </div>
        );
    }

    const currentLoginId = client?.loginid;
    const hasStarted = currentLoginId ? competition.hasStartedCompetition(currentLoginId) : false;
    const currentParticipant = currentLoginId ? competition.getParticipant(currentLoginId) : undefined;
    const currentRank = currentLoginId ? competition.getRank(currentLoginId) : 0;
    const sortedParticipants = competition.sortedByBalance;
    const isSpecialCR = currentLoginId ? competition.isSpecialCR(currentLoginId) : false;
    const requiredGrowthPercentage = competition.getRequiredGrowthPercentage();
    const showBalances = competition.getShowBalances();
    const [requiredGrowthInput, setRequiredGrowthInput] = useState<string>('');
    const [showBalancesToggle, setShowBalancesToggle] = useState<boolean>(true);
    const [announcedWinner, setAnnouncedWinner] = useState<string | null>(null);
    
    // Helper function to calculate growth percentage
    // Formula: ((current_balance - initial_balance) / initial_balance) * 100
    // Example: $50 initial, $100 current = ((100-50)/50)*100 = 100% growth
    const getGrowthPercentage = useCallback((participant: CompetitionParticipant | typeof currentParticipant) => {
        if (!participant || participant.initial_balance <= 0) {
            return 0;
        }
        
        const initial = Number(participant.initial_balance);
        const current = Number(participant.current_balance);
        
        if (isNaN(initial) || isNaN(current)) {
            console.warn('[Competition] ⚠️ Invalid balance values for growth calculation:', { initial, current, participant });
            return 0;
        }
        
        // Calculate growth: ((current - initial) / initial) * 100
        // Example: $50 initial, $100 current = ((100-50)/50)*100 = 100% growth
        const growth = ((current - initial) / initial) * 100;
        
        return growth;
    }, []);

    // Debug logging for balance visibility
    useEffect(() => {
        console.log('[Competition Debug] 🔍 showBalancesToggle:', showBalancesToggle);
        console.log('[Competition Debug] 🔍 showBalances (from store):', showBalances);
        console.log('[Competition Debug] 🔍 isSpecialCR:', isSpecialCR);
    }, [showBalancesToggle, showBalances, isSpecialCR]);

    const handleUpdateRequiredGrowth = async () => {
        const growth = parseFloat(requiredGrowthInput);
        if (isNaN(growth) || growth < 0 || growth > 300) {
            alert(localize('Please enter a valid growth percentage (0 to 300, 0 to disable)'));
            return;
        }
        
        console.log('[Competition] 📝 Updating required growth percentage to:', growth);
        const result = await competition.updateRequiredGrowthPercentage(growth);
        if (result.success) {
            setRequiredGrowthInput(growth > 0 ? growth.toString() : '');
            // Force reload settings to get the updated value
            await competition.loadSettings();
            const newValue = competition.getRequiredGrowthPercentage();
            console.log('[Competition] ✅ Required growth percentage updated. New value:', newValue);
            alert(localize('Required growth percentage updated successfully'));
        } else {
            alert(result.error || localize('Failed to update required growth percentage'));
        }
    };

    useEffect(() => {
        if (requiredGrowthPercentage !== undefined && requiredGrowthPercentage > 0) {
            setRequiredGrowthInput(requiredGrowthPercentage.toString());
        } else {
            setRequiredGrowthInput('');
        }
    }, [requiredGrowthPercentage]);

    // Use ref to track last admin set value (to prevent store overrides for admin)
    const adminToggleRef = useRef<boolean | null>(null);
    const lastStoreValueRef = useRef<boolean>(showBalances);

    useEffect(() => {
        // For admin: don't sync from store if they've manually set the toggle
        if (isSpecialCR && adminToggleRef.current !== null) {
            console.log('[Competition] Admin has manual toggle set, not syncing from store');
            return;
        }
        
        // For non-admin: only sync if the store value actually changed
        if (lastStoreValueRef.current !== showBalances) {
            console.log('[Competition] Store value changed from', lastStoreValueRef.current, 'to', showBalances, '- syncing');
            setShowBalancesToggle(showBalances);
            lastStoreValueRef.current = showBalances;
        }
    }, [showBalances, isSpecialCR]);

    // Initialize admin ref on first load
    useEffect(() => {
        if (isSpecialCR) {
            adminToggleRef.current = showBalances;
            setShowBalancesToggle(showBalances);
        }
    }, [isSpecialCR]);

    const handleToggleShowBalances = async () => {
        const newValue = !showBalancesToggle;
        
        console.log('[Competition] 🔄 Toggle clicked. Current:', showBalancesToggle, '→ New:', newValue);
        
        // For admin: mark that they've manually set the toggle
        if (isSpecialCR) {
            adminToggleRef.current = newValue;
            console.log('[Competition] 👑 Admin toggle ref set to:', newValue);
        }
        
        setShowBalancesToggle(newValue); // Update UI immediately
        
        const result = await competition.updateShowBalances(newValue);
        
        if (!result.success) {
            // Revert on error
            console.error('[Competition] ❌ Toggle update failed:', result.error);
            setShowBalancesToggle(!newValue);
            if (isSpecialCR) {
                adminToggleRef.current = !newValue;
            }
            alert(result.error || localize('Failed to update balance visibility setting'));
        } else {
            // Update the last store value ref to prevent re-sync
            lastStoreValueRef.current = newValue;
            console.log('[Competition] ✅ Toggle successfully updated. showBalancesToggle is now:', newValue);
            console.log('[Competition] 👁️ Balances should be:', newValue ? 'VISIBLE' : 'HIDDEN');
        }
    };

    // Rank announcement effect - announces rank every 2 minutes (moved after variable definitions)
    useEffect(() => {
        if (hasStarted && currentRank > 0 && currentLoginId) {
            // Load voices (needed for some browsers)
            if ('speechSynthesis' in window) {
                window.speechSynthesis.getVoices(); // Trigger voice loading
                
                // Some browsers need this to load voices
                const loadVoices = () => {
                    window.speechSynthesis.getVoices();
                };
                window.speechSynthesis.onvoiceschanged = loadVoices;
            }

            // Announce rank immediately if it changed
            if (lastAnnouncedRankRef.current !== currentRank) {
                setTimeout(() => {
                    announceRank(currentRank);
                    lastAnnouncedRankRef.current = currentRank;
                }, 1000); // Small delay after page load
            }

            // Set up rank announcement every 2 minutes (120000 ms)
            const rankInterval = setInterval(() => {
                if (!currentLoginId || !competition) return;
                const updatedRank = competition.getRank(currentLoginId);
                if (updatedRank > 0 && lastAnnouncedRankRef.current !== updatedRank) {
                    announceRank(updatedRank);
                    lastAnnouncedRankRef.current = updatedRank;
                }
            }, 120000); // 2 minutes

            setRankAnnouncementInterval(rankInterval);

            return () => {
                if (rankInterval) clearInterval(rankInterval);
            };
        } else {
            // Clear interval if user is not in competition
            if (rankAnnouncementInterval) {
                clearInterval(rankAnnouncementInterval);
                setRankAnnouncementInterval(null);
            }
            lastAnnouncedRankRef.current = null;
        }
    }, [hasStarted, currentRank, competition, currentLoginId, announceRank]);

    // Check for winner when target is set and reached - and stop competition
    useEffect(() => {
        const isActive = competition.isCompetitionActive();
        
        // If competition is already stopped, don't check for new winners
        if (!isActive) {
            return;
        }

        if (!requiredGrowthPercentage || requiredGrowthPercentage <= 0) {
            setAnnouncedWinner(null);
            return;
        }

        console.log('[Competition] 🔍 Checking for winners. Target:', requiredGrowthPercentage + '%', 'Participants:', sortedParticipants.length, 'isActive:', isActive);
        
        // Debug: Log current settings
        if (competition.competition_settings) {
            console.log('[Competition] 📋 Current settings:', {
                required_growth: competition.competition_settings.required_growth_percentage,
                is_active: competition.competition_settings.is_active,
            });
        }
        
        // Debug: Log each participant's growth
        sortedParticipants.forEach((p, idx) => {
            const growth = getGrowthPercentage(p);
            console.log(`[Competition] 📊 Participant ${idx + 1}: ${p.username || p.loginid}, Growth: ${growth.toFixed(2)}%`);
        });

        // Check if anyone has reached the target
        const winner = sortedParticipants.find(p => {
            const growth = getGrowthPercentage(p);
            const reached = growth >= requiredGrowthPercentage;
            console.log('[Competition] 🔍 Participant:', p.username || p.loginid, 'Growth:', growth.toFixed(2) + '%', 'Target:', requiredGrowthPercentage + '%', 'Reached:', reached);
            return reached;
        });

        if (winner) {
            const winnerGrowth = getGrowthPercentage(winner);
            console.log('[Competition] 🎯 WINNER FOUND!', winner.username || winner.loginid, 'Growth:', winnerGrowth.toFixed(2) + '%', 'Target:', requiredGrowthPercentage + '%');
            
            // Only stop if we haven't already announced this winner
            if (announcedWinner !== winner.loginid) {
                // First person reached target - stop competition and announce winners
                console.log('[Competition] 🏆 First winner reached target! Stopping competition...');
                
                // Stop the competition immediately (participants are preserved for top 3 display)
                competition.stopCompetition().then((result) => {
                    if (result.success) {
                        console.log('[Competition] ✅ Competition stopped successfully');
                        
                        // Reload participants and settings to get top 3 winners
                        void competition.loadParticipants();
                        void competition.loadSettings();
                        
                        // Get top 3 winners (with CR numbers)
                        const topThree = competition.getTopThreeWinners();
                        console.log('[Competition] 🏆 Top 3 winners:', topThree.map(w => ({ 
                            name: w.username, 
                            loginid: w.loginid,
                            growth: getGrowthPercentage(w) 
                        })));
                        
                        // Announce winners with CR numbers
                        let winnersMessage = 'Competition Stopped! ';
                        if (topThree.length >= 1) {
                            winnersMessage += `First Place: ${topThree[0].username || topThree[0].loginid} (CR: ${topThree[0].loginid}) with ${getGrowthPercentage(topThree[0]).toFixed(2)}% growth. `;
                        }
                        if (topThree.length >= 2) {
                            winnersMessage += `Second Place: ${topThree[1].username || topThree[1].loginid} (CR: ${topThree[1].loginid}) with ${getGrowthPercentage(topThree[1]).toFixed(2)}% growth. `;
                        }
                        if (topThree.length >= 3) {
                            winnersMessage += `Third Place: ${topThree[2].username || topThree[2].loginid} (CR: ${topThree[2].loginid}) with ${getGrowthPercentage(topThree[2]).toFixed(2)}% growth.`;
                        }
                        
                        console.log('[Competition] 🔊 Announcing:', winnersMessage);
                        speak(winnersMessage);
                        setAnnouncedWinner(winner.loginid);
                    } else {
                        console.error('[Competition] ❌ Failed to stop competition:', result.error);
                        alert('Failed to stop competition: ' + (result.error || 'Unknown error'));
                    }
                }).catch((error) => {
                    console.error('[Competition] ❌ Error stopping competition:', error);
                });
            } else {
                console.log('[Competition] ℹ️ Winner already announced:', winner.loginid);
            }
        } else {
            console.log('[Competition] ⏳ No winner found yet. Checking', sortedParticipants.length, 'participants. Target:', requiredGrowthPercentage + '%');
        }
    }, [sortedParticipants, requiredGrowthPercentage, announcedWinner, competition, getGrowthPercentage]);

    // Also call Supabase function to check for winners (runs every 2 seconds)
    useEffect(() => {
        const isActive = competition.isCompetitionActive();
        if (!isActive || !requiredGrowthPercentage || requiredGrowthPercentage <= 0) {
            return;
        }

        const checkInterval = setInterval(async () => {
            try {
                // Call Supabase function to check for winners
                const { checkCompetitionWinner } = await import('@/utils/supabase-competition');
                const domain = window.location.hostname || 'localhost';
                const result = await checkCompetitionWinner(domain);
                
                if (result.winner_found && result.competition_stopped) {
                    console.log('[Competition] 🎯 Supabase detected winner!', result.winner_username, 'Growth:', result.winner_growth + '%');
                    // Reload settings to get updated is_active status
                    void competition.loadSettings();
                    // Reload participants to get latest data
                    void competition.loadParticipants();
                }
            } catch (error) {
                console.error('[Competition] ❌ Error checking winner via Supabase:', error);
            }
        }, 2000); // Check every 2 seconds

        return () => clearInterval(checkInterval);
    }, [requiredGrowthPercentage, competition]);

    // Also call Supabase function to check for winners (runs every 2 seconds)
    useEffect(() => {
        const isActive = competition.isCompetitionActive();
        if (!isActive || !requiredGrowthPercentage || requiredGrowthPercentage <= 0) {
            return;
        }

        const checkInterval = setInterval(async () => {
            // Call Supabase function to check for winners
            const { checkCompetitionWinner } = await import('@/utils/supabase-competition');
            const result = await checkCompetitionWinner();
            
            if (result.winner_found && result.competition_stopped) {
                console.log('[Competition] 🎯 Supabase detected winner!', result.winner_username, 'Growth:', result.winner_growth + '%');
                // Reload settings to get updated is_active status
                void competition.loadSettings();
                // Reload participants to get latest data
                void competition.loadParticipants();
            }
        }, 2000); // Check every 2 seconds

        return () => clearInterval(checkInterval);
    }, [requiredGrowthPercentage, competition]);

    const handleStartCompetition = async () => {
        if (!currentLoginId) return;
        
        console.log('[Competition] 🚀 Starting competition for:', currentLoginId);
        const result = await competition.startCompetition(currentLoginId);
        if (result.success) {
            // Reload participants to show updated leaderboard
            await competition.loadParticipants();
            console.log('[Competition] ✅ Competition started successfully');
            
            // Announce welcome message
            setTimeout(() => {
                announceWelcome();
            }, 500); // Small delay to ensure page is ready
        } else {
            console.error('[Competition] ❌ Failed to start competition:', result.error);
            alert(result.error || 'Failed to start competition. Check console for details.');
        }
    };

    const handleGiveUpCompetition = async () => {
        if (!currentLoginId) return;
        
        const confirmGiveUp = window.confirm(
            localize('Are you sure you want to give up the competition? Your record will be deleted and you will need to start again.')
        );
        
        if (!confirmGiveUp) return;
        
        console.log('[Competition] 🚪 Giving up competition for:', currentLoginId);
        const result = await competition.giveUpCompetition(currentLoginId);
        if (result.success) {
            // Reload participants to update leaderboard (user should no longer appear)
            await competition.loadParticipants();
            console.log('[Competition] ✅ Competition given up successfully - record permanently deleted');
            alert(localize('You have given up the competition. Your record has been permanently deleted. When you join again, you will start completely fresh.'));
        } else {
            console.error('[Competition] ❌ Failed to give up competition:', result.error);
            alert(result.error || 'Failed to give up competition. Your record may still exist. Please try again or contact support.');
        }
    };

    const formatBalance = (balance: number, currency: string = 'USD') => {
        return new Intl.NumberFormat('en-US', {
            style: 'currency',
            currency: currency,
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
        }).format(balance);
    };

    const formatDate = (timestamp: number) => {
        return new Date(timestamp).toLocaleString();
    };

    /**
     * Get emoji based on rank
     */
    const getRankEmoji = (rank: number): string => {
        if (rank === 1) return '😂'; // Happy/laughing for #1
        if (rank === 2) return '😊'; // Smiling for #2
        if (rank === 3) return '😐'; // Normal for #3
        return '😢'; // Sad for #4 and below
    };

    /**
     * Get emoji animation class based on rank
     */
    const getEmojiAnimationClass = (rank: number): string => {
        if (rank === 1) return 'emoji-laughing';
        if (rank === 2) return 'emoji-smiling';
        if (rank === 3) return 'emoji-normal';
        return 'emoji-sad';
    };


    return (
        <div className='competition-container'>
            <div className='competition-header'>
                <div className='header-content'>
                    <div>
                        <Text size='xl' weight='bold' className='competition-title'>
                            {localize('Trading Competition')}
                        </Text>
                        <Text size='sm' className='competition-subtitle'>
                            {localize('Percentage Growth Competition')}
                        </Text>
                    </div>
                </div>
            </div>

            {/* Special CR Top 3 Winners Display (when competition stopped) */}
            {isSpecialCR && !competition.isCompetitionActive() && competition.top_three_winners.length > 0 && (
                <div className='competition-settings-panel' style={{ border: '2px solid #FFD700', background: 'rgba(255, 215, 0, 0.05)' }}>
                    <Text size='lg' weight='bold' className='settings-title'>
                        🏆 {localize('Top 3 Winners - Admin View')}
                    </Text>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', marginTop: '1rem' }}>
                        {competition.top_three_winners.map((winner, index) => {
                            const position = index + 1;
                            const growth = getGrowthPercentage(winner);
                            const medal = position === 1 ? '🥇' : position === 2 ? '🥈' : '🥉';
                            return (
                                <div
                                    key={winner.loginid}
                                    style={{
                                        padding: '1rem',
                                        background: position === 1 ? 'rgba(255, 215, 0, 0.2)' : 'rgba(255, 255, 255, 0.05)',
                                        border: position === 1 ? '2px solid #FFD700' : '1px solid rgba(255, 215, 0, 0.2)',
                                        borderRadius: '0.5rem',
                                        display: 'grid',
                                        gridTemplateColumns: '60px 1fr auto',
                                        gap: '1rem',
                                        alignItems: 'center',
                                    }}
                                >
                                    <div style={{ fontSize: '2.5rem', textAlign: 'center' }}>{medal}</div>
                                    <div>
                                        <Text size='md' weight='bold' style={{ color: position === 1 ? '#FFD700' : '#fff' }}>
                                            #{position} {winner.username || winner.loginid}
                                        </Text>
                                        <Text size='sm' style={{ color: 'rgba(255, 255, 255, 0.7)', marginTop: '0.25rem' }}>
                                            CR Account: {winner.loginid}
                                        </Text>
                                        <Text size='sm' style={{ color: 'rgba(255, 255, 255, 0.6)', marginTop: '0.25rem' }}>
                                            Initial: ${winner.initial_balance.toFixed(2)} → Final: ${winner.current_balance.toFixed(2)}
                                        </Text>
                                    </div>
                                    <div style={{ textAlign: 'right' }}>
                                        <Text size='xl' weight='bold' style={{ color: growth >= 0 ? '#00ff00' : '#ff6b6b' }}>
                                            {growth >= 0 ? '+' : ''}{growth.toFixed(2)}%
                                        </Text>
                                    </div>
                                </div>
                            );
                        })}
                        <Text size='xs' style={{ color: 'rgba(255, 255, 255, 0.5)', marginTop: '0.5rem', textAlign: 'center' }}>
                            {localize('These records will be deleted when you restart the competition')}
                        </Text>
                    </div>
                </div>
            )}

            {/* Special CR Settings Panel */}
            {isSpecialCR && (
                <div className='competition-settings-panel'>
                    <Text size='lg' weight='bold' className='settings-title'>
                        {localize('Competition Settings (Admin Only)')}
                    </Text>
                    <div className='settings-form'>
                        <div className='setting-item'>
                            <Text size='sm' className='setting-label'>
                                {localize('Required Growth Percentage')}
                            </Text>
                            <Text size='xs' className='setting-hint' style={{ color: 'rgba(255, 255, 255, 0.7)', marginBottom: '0.5rem' }}>
                                {localize('Set the growth percentage participants must reach to be rewarded (supports up to 300%). Set to 0 to disable.')}
                            </Text>
                            <div style={{ display: 'flex', gap: '0.8rem', alignItems: 'center' }}>
                                <input
                                    type='number'
                                    value={requiredGrowthInput}
                                    onChange={(e) => setRequiredGrowthInput(e.target.value)}
                                    placeholder={localize('Enter growth % (e.g., 40 for 40%, up to 300)')}
                                    className='deposit-input'
                                    min='0'
                                    max='300'
                                    step='0.1'
                                    style={{
                                        flex: 1,
                                        padding: '0.8rem',
                                        border: '1px solid rgba(255, 215, 0, 0.3)',
                                        borderRadius: '0.4rem',
                                        fontSize: '1rem',
                                        background: 'rgba(0, 0, 0, 0.3)',
                                        color: '#fff',
                                    }}
                                />
                                <Button
                                    onClick={handleUpdateRequiredGrowth}
                                    size='md'
                                >
                                    {localize('Update')}
                                </Button>
                            </div>
                            {requiredGrowthPercentage !== undefined && requiredGrowthPercentage > 0 && (
                                <Text size='xs' style={{ color: 'var(--status-success)', marginTop: '0.5rem' }}>
                                    {localize('Current required growth')}: {requiredGrowthPercentage.toFixed(1)}%
                                </Text>
                            )}
                        </div>
                        <div className='setting-item' style={{ marginTop: '1.5rem', paddingTop: '1.5rem', borderTop: '1px solid rgba(255, 215, 0, 0.2)' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <div style={{ flex: 1 }}>
                                    <Text size='sm' className='setting-label'>
                                        {localize('Show All Balances')}
                                    </Text>
                                    <Text size='xs' className='setting-hint' style={{ color: 'rgba(255, 255, 255, 0.7)', marginTop: '0.25rem' }}>
                                        {localize('When ON: Everyone sees all balances. When OFF: Users only see their own balance.')}
                                    </Text>
                                </div>
                                <label style={{ 
                                    position: 'relative', 
                                    display: 'inline-block', 
                                    width: '50px', 
                                    height: '26px',
                                    cursor: 'pointer',
                                    marginLeft: '1rem'
                                }}>
                                    <input
                                        type='checkbox'
                                        checked={showBalancesToggle}
                                        onChange={handleToggleShowBalances}
                                        style={{
                                            opacity: 0,
                                            width: 0,
                                            height: 0,
                                        }}
                                    />
                                    <span style={{
                                        position: 'absolute',
                                        top: 0,
                                        left: 0,
                                        right: 0,
                                        bottom: 0,
                                        backgroundColor: showBalancesToggle ? '#FFD700' : '#666',
                                        borderRadius: '26px',
                                        transition: '0.3s',
                                        boxShadow: showBalancesToggle ? '0 0 10px rgba(255, 215, 0, 0.5)' : 'none',
                                    }}>
                                        <span style={{
                                            position: 'absolute',
                                            content: '""',
                                            height: '20px',
                                            width: '20px',
                                            left: showBalancesToggle ? '26px' : '3px',
                                            bottom: '3px',
                                            backgroundColor: 'white',
                                            borderRadius: '50%',
                                            transition: '0.3s',
                                            boxShadow: '0 2px 4px rgba(0,0,0,0.2)',
                                        }} />
                                    </span>
                                </label>
                            </div>
                        </div>
                        
                        {/* Restart Competition Button - Only show when competition is stopped */}
                        {!competition.isCompetitionActive() && (
                            <div className='setting-item' style={{ marginTop: '1.5rem', paddingTop: '1.5rem', borderTop: '1px solid rgba(255, 215, 0, 0.2)' }}>
                                <Text size='sm' className='setting-label' style={{ marginBottom: '0.5rem' }}>
                                    {localize('Competition Management')}
                                </Text>
                                <Text size='xs' className='setting-hint' style={{ color: 'rgba(255, 255, 255, 0.7)', marginBottom: '1rem' }}>
                                    {localize('The competition has ended. Click below to restart it for a new round.')}
                                </Text>
                                <Button
                                    onClick={async () => {
                                        if (confirm(localize('Are you sure you want to restart the competition? This will reset all participants - their current balance will become their new starting balance, and progress will be tracked from this point.'))) {
                                            const result = await competition.restartCompetition();
                                            if (result.success) {
                                                alert(localize('Competition restarted successfully! All participants have been reset with their current balance as the new starting point.'));
                                                setAnnouncedWinner(null); // Clear winner announcement
                                                // Reload participants and settings (with reset balances)
                                                await competition.loadParticipants();
                                                await competition.loadSettings();
                                            } else {
                                                const errorMsg = result.error || 'Unknown error';
                                                alert(localize('Failed to restart competition: ') + errorMsg);
                                            }
                                        }
                                    }}
                                    size='md'
                                    style={{
                                        background: 'linear-gradient(135deg, #FFD700 0%, #FFA500 100%)',
                                        color: '#000',
                                        fontWeight: 'bold',
                                        width: '100%',
                                        padding: '1rem',
                                        fontSize: '1rem',
                                        boxShadow: '0 4px 15px rgba(255, 215, 0, 0.4)',
                                    }}
                                >
                                    {localize('🔄 Restart Competition')}
                                </Button>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {!competition.isCompetitionActive() ? (
                <div className='competition-stopped-section'>
                    <div style={{ 
                        textAlign: 'center', 
                        padding: '3rem 2rem',
                        background: 'rgba(255, 215, 0, 0.1)',
                        border: '2px solid rgba(255, 215, 0, 0.5)',
                        borderRadius: '1rem',
                        marginBottom: '2rem'
                    }}>
                        <Text size='xl' weight='bold' style={{ color: '#FFD700', marginBottom: '1rem', textTransform: 'uppercase' }}>
                            🏆 {localize('Competition Stopped')} 🏆
                        </Text>
                        <Text size='md' style={{ color: 'rgba(255, 255, 255, 0.9)', marginBottom: '2rem' }}>
                            {localize('The competition has ended! Here are the top 3 winners:')}
                        </Text>
                        
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', alignItems: 'center' }}>
                            {competition.getTopThreeWinners().map((winner, index) => {
                                const position = index + 1;
                                const growth = getGrowthPercentage(winner);
                                const medal = position === 1 ? '🥇' : position === 2 ? '🥈' : '🥉';
                                return (
                                    <div 
                                        key={winner.loginid}
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '1rem',
                                            padding: '1rem 2rem',
                                            background: position === 1 ? 'rgba(255, 215, 0, 0.2)' : 'rgba(255, 255, 255, 0.1)',
                                            border: position === 1 ? '2px solid #FFD700' : '1px solid rgba(255, 215, 0, 0.3)',
                                            borderRadius: '0.5rem',
                                            minWidth: '300px',
                                            justifyContent: 'space-between'
                                        }}
                                    >
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                                <Text size='xl'>{medal}</Text>
                                                <Text size='lg' weight='bold' style={{ color: position === 1 ? '#FFD700' : '#fff' }}>
                                                    #{position} {winner.username || winner.loginid}
                                                </Text>
                                            </div>
                                            {/* Only show CR number to special CR admins */}
                                            {isSpecialCR && (
                                                <Text size='sm' style={{ color: 'rgba(255, 255, 255, 0.7)', marginLeft: '2rem' }}>
                                                    CR: {winner.loginid}
                                                </Text>
                                            )}
                                        </div>
                                        <Text size='md' weight='bold' style={{ color: growth >= 0 ? '#00ff00' : '#ff6b6b' }}>
                                            {growth >= 0 ? '+' : ''}{growth.toFixed(2)}%
                                        </Text>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                </div>
            ) : !hasStarted ? (
                <div className='competition-start-section'>
                    {requiredGrowthPercentage !== undefined && requiredGrowthPercentage > 0 && (
                        <Text size='md' className='start-section-text' style={{ marginBottom: '1rem', color: 'var(--status-warning)', fontWeight: 'bold' }}>
                            {localize('Target Growth')}: {requiredGrowthPercentage.toFixed(1)}%
                        </Text>
                    )}
                    {/* Check if current account is virtual */}
                    {currentLoginId && client?.accounts?.[currentLoginId]?.is_virtual ? (
                        <div style={{ textAlign: 'center', padding: '2rem', background: 'rgba(255, 107, 107, 0.1)', border: '2px solid rgba(255, 107, 107, 0.5)', borderRadius: '1rem' }}>
                            <Text size='lg' weight='bold' style={{ color: '#ff6b6b', marginBottom: '1rem' }}>
                                ⚠️ {localize('Virtual Account Detected')}
                            </Text>
                            <Text size='md' style={{ color: 'rgba(255, 255, 255, 0.9)', marginBottom: '1.5rem' }}>
                                {localize('Only real accounts can participate in the competition.')}
                            </Text>
                            <Text size='md' style={{ color: 'rgba(255, 255, 255, 0.8)' }}>
                                {localize('Please switch to a real account first to join the competition.')}
                            </Text>
                        </div>
                    ) : (
                        <>
                            <Button
                                onClick={handleStartCompetition}
                                className='start-competition-button'
                                size='lg'
                            >
                                {localize('Start Competition')}
                            </Button>
                            {currentLoginId && (
                                <Text size='sm' className='current-balance-text'>
                                    {localize('Starting Balance')}: {formatBalance(Number(client?.balance || 0), client?.currency || 'USD')}
                                </Text>
                            )}
                        </>
                    )}
                </div>
            ) : (
                <div className='competition-active-section'>
                    {currentParticipant && (
                        <div className='your-stats-card'>
                            <div className='stats-header'>
                                <Text size='lg' weight='bold' className='stats-title'>
                                    {localize('Your Stats')}
                                </Text>
                                <Button
                                    onClick={handleGiveUpCompetition}
                                    className='give-up-button'
                                    size='sm'
                                >
                                    {localize('Give Up')}
                                </Button>
                            </div>
                            <div className='stats-grid'>
                                <div className='stat-item rank-stat'>
                                    <Text size='sm' className='stat-label'>{localize('Rank')}</Text>
                                    <div className='rank-display'>
                                        <span className={`rank-emoji-large ${getEmojiAnimationClass(currentRank)}`}>
                                            {getRankEmoji(currentRank)}
                                        </span>
                                        <Text size='xl' weight='bold' className='stat-value'>
                                            #{currentRank || '-'}
                                        </Text>
                                    </div>
                                </div>
                                <div className='stat-item'>
                                    <Text size='sm' className='stat-label'>{localize('Current Balance')}</Text>
                                    <Text size='xl' weight='bold' className='stat-value'>
                                        {formatBalance(currentParticipant.current_balance, currentParticipant.currency)}
                                    </Text>
                                </div>
                                <div className='stat-item'>
                                    <Text size='sm' className='stat-label'>{localize('Initial Balance')}</Text>
                                    <Text size='md' className='stat-value'>
                                        {formatBalance(currentParticipant.initial_balance, currentParticipant.currency)}
                                    </Text>
                                </div>
                                <div className='stat-item'>
                                    <Text size='sm' className='stat-label'>{localize('Growth %')}</Text>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                        <Text 
                                            size='xl' 
                                            weight='bold'
                                            className='stat-value'
                                            style={{ 
                                                color: getGrowthPercentage(currentParticipant) >= 0 
                                                    ? 'var(--status-success)' 
                                                    : 'var(--status-danger)' 
                                            }}
                                        >
                                            {getGrowthPercentage(currentParticipant).toFixed(2)}%
                                        </Text>
                                        {requiredGrowthPercentage !== undefined && requiredGrowthPercentage > 0 && (
                                            <Text size='xs' style={{ 
                                                color: getGrowthPercentage(currentParticipant) >= requiredGrowthPercentage 
                                                    ? 'var(--status-success)' 
                                                    : 'rgba(255, 255, 255, 0.6)',
                                                fontWeight: 'bold'
                                            }}>
                                                {getGrowthPercentage(currentParticipant) >= requiredGrowthPercentage ? '✓ Target Reached' : `Target: ${requiredGrowthPercentage.toFixed(1)}%`}
                                            </Text>
                                        )}
                                    </div>
                                </div>
                                <div className='stat-item'>
                                    <Text size='sm' className='stat-label'>{localize('Profit/Loss')}</Text>
                                    <Text 
                                        size='md' 
                                        className='stat-value'
                                        style={{ 
                                            color: currentParticipant.current_balance >= currentParticipant.initial_balance 
                                                ? 'var(--status-success)' 
                                                : 'var(--status-danger)' 
                                        }}
                                    >
                                        {formatBalance(
                                            currentParticipant.current_balance - currentParticipant.initial_balance,
                                            currentParticipant.currency
                                        )}
                                    </Text>
                                </div>
                            </div>
                        </div>
                    )}

                    <div className='leaderboard-section'>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
                            <Text size='lg' weight='bold' className='leaderboard-title'>
                                {localize('Leaderboard')}
                            </Text>
                            {requiredGrowthPercentage !== undefined && requiredGrowthPercentage > 0 && (
                                <div style={{ 
                                    display: 'flex', 
                                    alignItems: 'center', 
                                    gap: '0.5rem',
                                    background: 'rgba(255, 215, 0, 0.1)',
                                    padding: '0.5rem 1rem',
                                    borderRadius: '0.5rem',
                                    border: '1px solid rgba(255, 215, 0, 0.3)',
                                }}>
                                    <Text size='xs' style={{ color: 'rgba(255, 255, 255, 0.7)' }}>
                                        {localize('Target:')}
                                    </Text>
                                    <Text size='md' weight='bold' style={{ color: '#FFD700' }}>
                                        {requiredGrowthPercentage.toFixed(1)}%
                                    </Text>
                                </div>
                            )}
                        </div>
                        {competition.isLoading ? (
                            <Text size='md'>{localize('Loading...')}</Text>
                        ) : sortedParticipants.length === 0 ? (
                            <Text size='md'>{localize('No participants yet')}</Text>
                        ) : (
                            <div className='leaderboard-table-wrapper'>
                                <div className='leaderboard-header'>
                                    <div className='rank-col'>{localize('Rank')}</div>
                                    <div className='name-col'>{localize('Name')}</div>
                                    <div className='balance-col'>{localize('Growth %')}</div>
                                </div>
                                <div className='leaderboard-table'>
                                    {sortedParticipants.map((participant, index) => {
                                        const rank = index + 1;
                                        const isCurrentUser = participant.loginid === currentLoginId;
                                        const emoji = getRankEmoji(rank);
                                        const emojiClass = getEmojiAnimationClass(rank);
                                        return (
                                            <div
                                                key={participant.loginid}
                                                className={`leaderboard-row ${isCurrentUser ? 'current-user' : ''} rank-${rank}`}
                                                style={{
                                                    border: announcedWinner === participant.loginid ? '2px solid #FFD700' : undefined,
                                                    background: announcedWinner === participant.loginid ? 'rgba(255, 215, 0, 0.15)' : undefined,
                                                    boxShadow: announcedWinner === participant.loginid ? '0 0 20px rgba(255, 215, 0, 0.4)' : undefined,
                                                }}
                                            >
                                                <div className='rank-col'>
                                                    <div className='rank-badge'>
                                                        <span className={`rank-emoji ${emojiClass}`}>{emoji}</span>
                                                        <Text size='md' weight={isCurrentUser || announcedWinner === participant.loginid ? 'bold' : 'normal'} className='rank-number'>
                                                            #{rank}
                                                        </Text>
                                                        {announcedWinner === participant.loginid && (
                                                            <span style={{ fontSize: '1.2rem', marginLeft: '0.3rem' }}>🏆</span>
                                                        )}
                                                    </div>
                                                </div>
                                                <div className='name-col'>
                                                    <Text size='md' weight={isCurrentUser || announcedWinner === participant.loginid ? 'bold' : 'normal'}>
                                                        {participant.username || participant.loginid}
                                                        {isCurrentUser && <span className='you-badge'> (You)</span>}
                                                        {announcedWinner === participant.loginid && <span style={{ marginLeft: '0.5rem' }}>👑</span>}
                                                    </Text>
                                                </div>
                                                <div className='balance-col'>
                                                    <Text size='md' weight={isCurrentUser || announcedWinner === participant.loginid ? 'bold' : 'normal'} className='balance-amount' style={{ 
                                                        color: getGrowthPercentage(participant) >= 0 ? '#00ff00' : '#ff6b6b',
                                                        fontWeight: 'bold'
                                                    }}>
                                                        {getGrowthPercentage(participant).toFixed(2)}%
                                                    </Text>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
});

export default Competition;
