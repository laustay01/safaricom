import React from 'react';
import classNames from 'classnames';
import './course-reader.scss';

type TFigure = { src: string; caption: string };

type TChapter = {
    label: string;
    title: string;
    intro: string;
    points: string[];
    takeaway: string;
    /** Banner image shown above the chapter. */
    image?: string;
    /** Charts and tables shown after the key points. */
    figures?: TFigure[];
};

// Chapter summaries of "7 Trading Themes for 2026 – A Special Report for Deriv Traders" by Vince Stanzione.
// These are short summaries written for this course, not the original text.
const TRADING_THEMES_CHAPTERS: TChapter[] = [
    {
        label: 'Introduction',
        title: 'Spotting patterns in an ever-changing market',
        intro: 'After 40 years of trading, the author looks for repeating market patterns early and positions for them. The report sets out seven themes he expects to shape 2026.',
        points: [
            'History does not repeat exactly, but it often rhymes — experience helps you recognise the early signs.',
            '2026 is expected to bring both risks and opportunities, with US politics a major driver.',
            'You can trade rising (long), falling (short) and sideways markets — range-bound conditions are often overlooked.',
            'Treat these themes as ideas to research, not instructions to copy.',
        ],
        takeaway: 'Do your own research — disagreement between buyers and sellers is what makes a market.',
    },
    {
        label: 'Theme 1',
        title: 'US interest rates head toward zero — but not for long',
        intro: 'The author expects the US administration to push for much lower rates to support growth and to ease the cost of servicing over $36 trillion of federal debt.',
        points: [
            'A new Federal Reserve chair after May 2026 could cut rates sharply, possibly to zero, while inflation stays around 3–4%.',
            'Falling yields would favour long-dated Treasuries; bond ETFs such as TLT, IEF and IEI give exposure to that move.',
            'The low-rate period is expected to be short: inflation and reluctant foreign buyers could force rates back to 4–5% by 2027.',
            'Trend rules: stay long while price holds above the 50-day average and the 50-day stays above the 200-day; reduce on a break of the 50-day and exit below the 200-day.',
            'Keep leverage modest and plan your exit before the trend turns.',
        ],
        takeaway: 'A cyclical trade — enter with discipline and have a clear exit before rates turn back up.',
    },
    {
        label: 'Theme 2',
        title: 'Gold and silver — the momentum continues',
        intro: 'After a very strong 2025 for precious metals, the author expects them to outperform most major assets again in 2026, though with sharp pullbacks along the way.',
        points: [
            'Forecast: gold up around 20–25% and silver 25–30%, ahead of the S&P 500.',
            'Drivers: central bank gold buying, low real rates, and silver’s industrial demand from solar and EVs.',
            'Gold miners (for example the GDX ETF and Newmont) offer leveraged exposure to metal prices.',
            'Example allocation: 50% gold, 20% silver, 20% miners, 10% short-term long/short trades around the positions.',
            'Risks: a strong US dollar rebound or weaker Chinese demand could limit gains.',
        ],
        takeaway: 'The trend is up, but expect large pullbacks — size positions so you can sit through them.',
    },
    {
        label: 'Theme 3',
        title: 'Oil and energy — bearish on oil',
        intro: 'Being bullish on gold does not mean being bullish on oil. In 2025 the two moved in opposite directions, and the author expects that to continue.',
        points: [
            'Supply is rising from OPEC+ and non-OPEC producers while demand growth is slow — a large surplus could build by mid-2026.',
            'US policy favours cheap fuel ahead of the November 2026 midterms.',
            'WTI could fall toward $40, but low prices tend to cut production, so a base and rebound may follow.',
            'Ways to express the view: short WTI or Brent via CFDs; a long-gold / short-oil pair.',
            'Cheap energy plus high gold prices is a good mix for mining companies.',
        ],
        takeaway: 'Lean bearish on crude, but watch for sharp snap-back rallies near the lows.',
    },
    {
        label: 'Theme 4',
        title: 'US stocks — leaders, but beware a change at the top',
        intro: 'US stocks have led for years, but the S&P 500 is now heavily concentrated in a handful of mega-cap tech names, which the author sees as a warning sign.',
        points: [
            'The “Magnificent Seven” make up around 35% of the index, and valuations are above their 10-year average.',
            'Narrow leadership has historically ended in sharp reversals and long sideways periods.',
            'Policy support could lift markets into early 2026, with a harder correction later in the year.',
            'Ideas: reduce mega-cap tech exposure, consider equal-weight funds, and favour defensive and dividend-paying stocks.',
        ],
        takeaway: 'Stay alert to rotation — traders who move early can benefit in a year of transition.',
    },
    {
        label: 'Theme 5',
        title: 'Global stocks — look beyond the US',
        intro: 'Most investors stick to their home market, but the author finds better value abroad, much of it reachable through US-listed ETFs or CFDs.',
        points: [
            'China: internet and tech stocks trade at far lower valuations than US tech (for example the KWEB ETF).',
            'Brazil (EWZ): heavy in financials, mining and energy — a counterweight to tech-heavy US indices.',
            'Poland (EPOL): one of Europe’s fastest-growing economies.',
            'Mexico (EWW): low valuation, nearshoring investment and a more business-friendly stance on mining.',
            'Use a trend filter such as the 200-day moving average for entries and exits; pairs trades (e.g. long KWEB, short QQQ) are another option.',
        ],
        takeaway: 'Widen your search — mispriced opportunities are easier to find outside crowded markets.',
    },
    {
        label: 'Theme 6',
        title: 'Crypto in 2026 — a year for traders, not holders',
        intro: 'After a disappointing 2025, the author expects a rocky road for crypto through 2026–2028, which suits active traders more than buy-and-hold investors.',
        points: [
            'Base case: a large drawdown in Bitcoin and Ethereum before the next halving in 2028 — 60–80% falls have happened before.',
            'Stick to major coins; most meme coins and small altcoins have little long-term value.',
            'Measured against gold, Bitcoin has moved sideways since its 2021 peak.',
            'Ethereum has no supply cap, which the author sees as a long-term weakness.',
            'Keep position sizes small, use wider stops, and be ready to switch between long and short.',
        ],
        takeaway: 'Trade the swings with small sizes — or stay out until the volatility settles.',
    },
    {
        label: 'Theme 7',
        title: 'The US dollar is likely to strengthen',
        intro: 'Every major currency is losing value against gold, but currency trading is relative — the question is which falls slowest. The author expects the dollar to win that race in 2026.',
        points: [
            'Since 1971 the dollar has lost about 99% of its value measured in gold, and no unbacked currency has lasted forever.',
            'Even so, the dollar remains the main safe haven and the currency used to settle oil and gold.',
            'The Dollar Index is about 58% euro, so euro weakness lifts it.',
            'Ideas: long the dollar index (UUP), short EUR/USD toward 1.05, short GBP/USD.',
            'Currency moves are usually small in percentage terms, so leverage must be used with care.',
        ],
        takeaway: 'All paper money is weakening — trade which currency weakens fastest.',
    },
];

// Images taken from the "7 Trading Themes for 2026" ebook, served from public/courses/
const THEMES_IMG = '/courses/trading-themes-2026';
const TRADING_THEMES_MEDIA: Record<string, Pick<TChapter, 'image' | 'figures'>> = {
    Introduction: {
        image: `${THEMES_IMG}/intro-2026.jpg`,
        figures: [{ src: `${THEMES_IMG}/author.jpg`, caption: 'Vince Stanzione, author of the report' }],
    },
    'Theme 1': {
        image: `${THEMES_IMG}/theme1-rates.jpg`,
        figures: [
            { src: `${THEMES_IMG}/theme1-tlt.jpg`, caption: 'TLT (20+ year US Treasury bond ETF), monthly chart' },
            { src: `${THEMES_IMG}/theme1-fedwatch.jpg`, caption: 'Market-implied Fed target rate probabilities for January 2027' },
        ],
    },
    'Theme 2': {
        image: `${THEMES_IMG}/theme2-metals.jpg`,
        figures: [
            { src: `${THEMES_IMG}/theme2-newmont.jpg`, caption: 'Newmont (NEM), monthly chart' },
            { src: `${THEMES_IMG}/theme2-miners-holdings.jpg`, caption: 'Top 10 holdings of a gold miners ETF' },
        ],
    },
    'Theme 3': {
        image: `${THEMES_IMG}/theme3-oil.jpg`,
        figures: [{ src: `${THEMES_IMG}/theme3-asset-returns.jpg`, caption: '2025 returns by asset — gold up, oil down' }],
    },
    'Theme 4': {
        image: `${THEMES_IMG}/theme4-us-stocks.jpg`,
        figures: [{ src: `${THEMES_IMG}/theme4-sp500.jpg`, caption: 'S&P 500 E-mini futures, long-term chart' }],
    },
    'Theme 5': {
        image: `${THEMES_IMG}/theme5-global.jpg`,
        figures: [
            { src: `${THEMES_IMG}/theme5-china-vs-nasdaq.jpg`, caption: 'China internet ETF (KWEB) against the Nasdaq 100 (QQQ)' },
            { src: `${THEMES_IMG}/theme5-china-holdings.jpg`, caption: 'Top 10 holdings of a China internet ETF' },
            { src: `${THEMES_IMG}/theme5-poland-holdings.jpg`, caption: 'Top 10 holdings of a Poland ETF' },
            { src: `${THEMES_IMG}/theme5-mexico-holdings.jpg`, caption: 'Top 10 holdings of a Mexico ETF' },
        ],
    },
    'Theme 6': {
        image: `${THEMES_IMG}/theme6-crypto.jpg`,
        figures: [
            { src: `${THEMES_IMG}/theme6-bitcoin-drawdown.jpg`, caption: 'Bitcoin price and drawdowns from its highs' },
            { src: `${THEMES_IMG}/theme6-ethereum.jpg`, caption: 'Ethereum, weekly chart' },
            { src: `${THEMES_IMG}/theme6-xrp.jpg`, caption: 'XRP, weekly chart' },
        ],
    },
    'Theme 7': {
        image: `${THEMES_IMG}/theme7-dollar.jpg`,
        figures: [
            { src: `${THEMES_IMG}/theme7-dxy.jpg`, caption: 'US Dollar Index (DXY), long-term chart' },
            { src: `${THEMES_IMG}/theme7-gold-by-currency.jpg`, caption: 'Gold’s yearly change in major currencies' },
            { src: `${THEMES_IMG}/theme7-euro-gold.jpg`, caption: 'The euro measured in gold since 1999' },
            { src: `${THEMES_IMG}/theme7-roman-coins.jpg`, caption: 'Debasement of Roman silver coins' },
        ],
    },
};

// The books below are original elitetrader.site course notes on each ebook's topic, not summaries of the ebooks.
const FOREX_CHAPTERS: TChapter[] = [
    {
        label: 'Chapter 1',
        title: 'How the forex market works',
        intro: 'Forex is the trading of one currency against another. It is the largest financial market in the world and runs 24 hours a day, five days a week.',
        points: [
            'Currencies trade in pairs, such as EUR/USD: the first is the base currency, the second is the quote currency.',
            'If EUR/USD is 1.0800, one euro costs 1.08 US dollars. Buying the pair means you expect the euro to rise against the dollar.',
            'Majors pair the US dollar with another big currency (EUR, GBP, JPY, CHF, CAD, AUD, NZD); minors and exotics are usually less liquid and have wider spreads.',
            'Trading follows the sun through the Sydney, Tokyo, London and New York sessions; the London–New York overlap is usually the busiest.',
        ],
        takeaway: 'Every forex trade is a view on one currency relative to another, never on a currency alone.',
    },
    {
        label: 'Chapter 2',
        title: 'Pips, lots and leverage',
        intro: 'Before placing a trade you need to know how price moves are measured and how much each move is worth to you.',
        points: [
            'A pip is the standard unit of movement — 0.0001 for most pairs and 0.01 for pairs quoted in yen.',
            'Position size decides what each pip is worth; a standard lot is 100,000 units of the base currency.',
            'Leverage lets you control a large position with a small deposit, which magnifies losses exactly as much as gains.',
            'The spread — the gap between buy and sell prices — is a cost you pay on every trade.',
        ],
        takeaway: 'Work out what a pip is worth on your position before you enter, not after.',
    },
    {
        label: 'Chapter 3',
        title: 'What moves currencies',
        intro: 'Currencies respond to the economic health and interest rates of the countries behind them.',
        points: [
            'Interest rate decisions by central banks are the biggest single driver; higher expected rates tend to support a currency.',
            'Inflation, jobs data (such as US non-farm payrolls) and GDP releases can move prices sharply within seconds.',
            'In times of fear, money often flows into safe havens such as the US dollar, Japanese yen and Swiss franc.',
            'Check an economic calendar each day so news does not catch an open position by surprise.',
        ],
        takeaway: 'Know which releases are due today and how your pair usually reacts to them.',
    },
    {
        label: 'Chapter 4',
        title: 'Managing risk in forex',
        intro: 'Because leverage is so easy to access in forex, risk control matters more than finding the perfect entry.',
        points: [
            'Risk a small, fixed share of your account on each trade — many traders use 1–2%.',
            'Place a stop loss at a level that proves your idea wrong, then size the position to fit that stop.',
            'Avoid holding several pairs that move together (for example EUR/USD and GBP/USD) as if they were separate bets.',
            'Practise on a demo account until your results are consistent before risking real money.',
        ],
        takeaway: 'Survive first: small, controlled losses keep you in the game long enough to win.',
    },
];

const CHART_PATTERNS_CHAPTERS: TChapter[] = [
    {
        label: 'Chapter 1',
        title: 'Reading patterns the right way',
        intro: 'Chart patterns are recurring shapes that reflect the balance between buyers and sellers. They suggest probabilities, not certainties.',
        points: [
            'A pattern is only confirmed when price breaks out of it; acting early often means trading a pattern that never completes.',
            'Breakouts on rising volume are generally more reliable than quiet ones.',
            'Patterns on higher timeframes (daily, weekly) tend to matter more than those on one-minute charts.',
            'Always decide where you are wrong — usually the other side of the pattern — before entering.',
        ],
        takeaway: 'Wait for confirmation and plan the exit before the entry.',
    },
    {
        label: 'Patterns 1–3',
        title: 'Reversal tops and bottoms',
        intro: 'These patterns warn that an existing trend may be ending.',
        points: [
            'Head and shoulders: three peaks with the middle one highest. A break below the "neckline" signals a possible downtrend.',
            'Inverse head and shoulders: the same shape upside down, signalling a possible move up.',
            'Double top and double bottom: price fails twice at the same level, forming an "M" or "W" shape.',
            'A common target is the height of the pattern measured from the breakout point.',
        ],
        takeaway: 'Reversal patterns need a clear prior trend to reverse.',
    },
    {
        label: 'Patterns 4–6',
        title: 'Triangles',
        intro: 'Triangles form as price swings get smaller and pressure builds before a breakout.',
        points: [
            'Ascending triangle: flat resistance with rising lows — buyers are getting more aggressive, often breaking upward.',
            'Descending triangle: flat support with falling highs — sellers are in control, often breaking downward.',
            'Symmetrical triangle: highs falling and lows rising — the breakout can go either way, so wait for it.',
            'Breakouts that quickly fall back inside the triangle are a warning sign of a false move.',
        ],
        takeaway: 'Let the breakout tell you the direction instead of guessing it.',
    },
    {
        label: 'Patterns 7–10',
        title: 'Continuation patterns',
        intro: 'These patterns are pauses inside a strong trend, after which the trend often resumes.',
        points: [
            'Flags: a short, tight channel sloping against a sharp move (the "flagpole").',
            'Pennants: like flags, but the pause forms a small symmetrical triangle.',
            'Wedges: converging lines that slope up or down; a rising wedge often breaks down, a falling wedge often breaks up.',
            'Cup and handle: a rounded "U" base followed by a small pullback, often before a move to new highs.',
        ],
        takeaway: 'In a strong trend, a pause is more often a rest than a reversal.',
    },
];

const SYNTHETIC_INDICES_CHAPTERS: TChapter[] = [
    {
        label: 'Chapter 1',
        title: 'What synthetic indices are',
        intro: 'Synthetic indices are Deriv markets that simulate real price behaviour using a random number generator, rather than tracking a real asset.',
        points: [
            'They trade 24/7, including weekends and holidays, because they do not depend on any exchange.',
            'Prices are not affected by news, economic data or company results.',
            'Each index has a fixed, known level of volatility, so you can choose how much movement you want.',
            'Because they are random by design, no indicator can predict the next tick with certainty.',
        ],
        takeaway: 'You are trading designed volatility, not the news — plan risk around that.',
    },
    {
        label: 'Chapter 2',
        title: 'The main index families',
        intro: 'Deriv offers several types of synthetic index, each with its own behaviour.',
        points: [
            'Volatility indices (such as Volatility 10, 25, 50, 75 and 100) move with constant volatility; the number is the volatility level, and some versions tick every second.',
            'Crash and Boom indices drift in one direction with occasional sudden spikes the other way.',
            'Jump indices behave like volatility indices but with occasional large jumps in either direction.',
            'Step indices move up or down by a fixed step on every tick.',
        ],
        takeaway: 'Learn how one index behaves on a demo account before trying another.',
    },
    {
        label: 'Chapter 3',
        title: 'Choosing contracts and timeframes',
        intro: 'Synthetic indices can be traded with many contract types, which suits both bots and manual trading.',
        points: [
            'Digit contracts (matches/differs, even/odd, over/under) settle on the last digit of a tick price.',
            'Rise/fall and higher/lower contracts settle on price direction over a set number of ticks or minutes.',
            'Short tick contracts are fast and frequent, which makes losing streaks just as fast — keep stakes small.',
            'Bots can run strategies consistently, but they only follow your rules; they do not remove risk.',
        ],
        takeaway: 'Faster contracts need smaller stakes and stricter limits.',
    },
    {
        label: 'Chapter 4',
        title: 'Staying in control',
        intro: 'Round-the-clock markets make it easy to overtrade. Rules matter more here than anywhere.',
        points: [
            'Set a daily loss limit and a profit target, and stop for the day when either is reached.',
            'Be careful with martingale strategies that double stakes after losses — a long streak can empty an account.',
            'Use the stop loss and take profit settings in your bot for every run.',
            'Keep a record of each session so you can see which approach really works over time.',
        ],
        takeaway: 'Your limits protect you from the one session that goes badly wrong.',
    },
];

const CRYPTO_CHAPTERS: TChapter[] = [
    {
        label: 'Chapter 1',
        title: 'Crypto as a trading market',
        intro: 'Cryptocurrencies such as Bitcoin and Ethereum trade around the clock and are known for large, fast price swings.',
        points: [
            'With CFDs and other derivatives you trade the price without owning or storing any coins.',
            'That means you can go long if you expect a rise or short if you expect a fall.',
            'Crypto markets never close, so prices can move a lot overnight and over weekends.',
            'Bitcoin is the largest coin and often leads the direction of the wider market.',
        ],
        takeaway: 'Trading crypto prices is about direction and timing, not about holding coins.',
    },
    {
        label: 'Chapter 2',
        title: 'What drives crypto prices',
        intro: 'Crypto has no earnings or interest rates of its own, so sentiment plays a big role.',
        points: [
            'Regulation news, exchange problems and large institutional flows can all move prices sharply.',
            'Bitcoin’s supply is capped at 21 million coins, and its "halving" roughly every four years cuts the rate of new supply.',
            'Crypto increasingly reacts to the same risk-on/risk-off mood as technology stocks.',
            'Social media hype can push prices far from any fair value — in both directions.',
        ],
        takeaway: 'Expect sentiment-driven moves that can overshoot in both directions.',
    },
    {
        label: 'Chapter 3',
        title: 'Strategies that suit crypto',
        intro: 'Crypto’s volatility rewards clear plans and punishes improvisation.',
        points: [
            'Trend following: trade in the direction of the main trend, using moving averages to define it.',
            'Range trading: when price is stuck between clear support and resistance, trade the edges with tight stops.',
            'Breakout trading: enter when price leaves a range on strong volume, accepting that some breakouts fail.',
            'Use smaller positions than you would on forex, because daily moves of 5% or more are common.',
        ],
        takeaway: 'Pick one approach, size it for crypto’s volatility, and stick to it.',
    },
    {
        label: 'Chapter 4',
        title: 'Risk management for crypto',
        intro: 'The same volatility that creates opportunity can wipe out an over-leveraged account quickly.',
        points: [
            'Use low leverage — crypto already moves more than most markets.',
            'Always set a stop loss; weekend gaps can be large.',
            'Never risk money you need for living costs.',
            'Watch out for scams promising guaranteed returns — no genuine trading strategy can guarantee profit.',
        ],
        takeaway: 'Low leverage plus a stop loss on every trade is your best protection.',
    },
];

const ACCUMULATORS_CHAPTERS: TChapter[] = [
    {
        label: 'Chapter 1',
        title: 'How accumulator options work',
        intro: 'Accumulators let your payout grow at a fixed rate for every tick that price stays inside a range.',
        points: [
            'You choose a stake and a growth rate (for example from 1% to 5% per tick).',
            'Each tick, a barrier range is set around the current price; if the next tick stays inside it, your payout grows.',
            'If price touches or breaks the barrier, the contract ends and you lose your stake.',
            'You can close the contract at any time to collect what has accumulated so far.',
        ],
        takeaway: 'You profit from calm markets and lose the stake on one sharp move.',
    },
    {
        label: 'Chapter 2',
        title: 'Choosing the growth rate',
        intro: 'The growth rate is a trade-off between how fast you earn and how likely you are to be knocked out.',
        points: [
            'A higher growth rate means a narrower barrier range, so the contract is knocked out more easily.',
            'A lower growth rate gives a wider range and longer contracts, with slower growth.',
            'Calmer indices suit accumulators better than highly volatile ones.',
            'Test different rates on a demo account to see how long contracts typically last.',
        ],
        takeaway: 'Higher growth means higher risk of losing the stake — there is no free lunch.',
    },
    {
        label: 'Chapter 3',
        title: 'Using take profit',
        intro: 'Because a single tick can end the contract, knowing when to leave is everything.',
        points: [
            'Set a take profit so the contract closes automatically when your target is reached.',
            'Small, regular targets are usually more realistic than waiting for a huge payout.',
            'Payouts and the number of ticks per contract are capped, so check the limits before trading.',
            'Watch out for chasing: after a knock-out, do not raise your stake to win it back.',
        ],
        takeaway: 'Decide your exit before you buy, and let take profit enforce it.',
    },
    {
        label: 'Chapter 4',
        title: 'Accumulators in a trading plan',
        intro: 'Accumulators are simple to use but need discipline to use well.',
        points: [
            'Keep each stake small relative to your balance, as each contract can be lost in a single tick.',
            'Track how often contracts hit take profit versus get knocked out to judge your settings.',
            'Avoid trading them during sharp, spiky conditions where barriers are breached quickly.',
            'Treat any strategy that never seems to lose with suspicion — knock-outs always come eventually.',
        ],
        takeaway: 'Consistent small wins only work if knock-out losses stay small too.',
    },
];

// Chapter summaries of "7 traits of successful financial traders" by Vince Stanzione.
// These are short summaries written for this course, not the original text.
const SEVEN_TRAITS_CHAPTERS: TChapter[] = [
    {
        label: 'Introduction',
        title: 'Standing on the shoulders of successful traders',
        intro: 'The author has traded for over 37 years across forex, bonds, commodities, options, stocks, crypto and synthetic products, and has also worked for banks and as a broker watching clients trade.',
        points: [
            'The guide is about making you a better trader, not about the author’s own success.',
            'Every trader makes mistakes — learning from experienced traders helps you avoid many of them.',
            'Markets are full of rumours and myths; the seven traits cut through them with practical experience.',
        ],
        takeaway: 'Learn from those who have already made the mistakes, so you make fewer of your own.',
    },
    {
        label: 'Trait 1',
        title: 'They cut their losses and let winning trades run',
        intro: 'Most losing traders do the opposite: they grab small profits quickly but hold losing trades, hoping they will recover.',
        points: [
            'Losses get harder to recover the deeper they go — a 50% loss needs a 100% gain just to break even.',
            'A system can be wrong 7 times out of 10 and still profit: lose $100 seven times, win $500 three times, and you are $800 up.',
            'An automated, rules-based approach helps take emotion out of closing losing trades.',
            'Hoping is not a strategy — a small loss now hurts less than a large one later.',
        ],
        takeaway: 'Keep losses small and give winners room — you can lose more often than you win and still make money.',
    },
    {
        label: 'Trait 2',
        title: 'They plan their exit strategy',
        intro: 'Traders focus on when to enter, but deciding when to exit is just as important and often harder.',
        points: [
            'Set your profit and loss exits before you enter — once you are in a trade, bias and emotion cloud judgement.',
            'A Donchian (price) channel tracks recent highs and lows and works like a safety net that rises with the price; it can be set to days, hours or minutes.',
            'Trailing stops lock in profit — once a trade is in profit, moving the stop to your entry makes the worst case break-even.',
            'Support and resistance levels, or a moving average such as the 20-day, can mark a sensible exit point.',
        ],
        takeaway: 'Decide how you will get out before you get in.',
    },
    {
        label: 'Trait 3',
        title: 'They diversify',
        intro: 'Good traders do not bet on one direction or one market — they can profit when prices rise, fall or move sideways.',
        points: [
            'Avoid fixed habits such as only ever going long, or always hunting for bad news to go short.',
            'Be flexible like a tree: firm roots, bending branches — small losses are like small branches breaking, not fatal.',
            'Trade a basket of markets (for example gold, an index, Bitcoin and a currency pair) rather than a single pair.',
            'Ranging markets bounce between support and resistance; some digital options pay if the price stays within a range.',
        ],
        takeaway: 'Think in terms of a basket of trades, ready to trade any market in either direction.',
    },
    {
        label: 'Trait 4',
        title: 'They let trends be their friends',
        intro: 'When the author reviewed his own trades, most of his profits came from following trends.',
        points: [
            'Trends can last weeks, months or even years — the big gains come from riding them.',
            'Trade what you see, not what you think: if prices keep rising, the market is going up, whatever the news says.',
            'Trying to pick tops and bottoms is risky — markets can stay irrational longer than you can stay solvent.',
            'Being busy is not the same as making money; a healthy trend is often best left to run.',
        ],
        takeaway: 'Follow the price and stick to a system instead of guessing turning points.',
    },
    {
        label: 'Trait 5',
        title: 'They are masters of their emotions',
        intro: 'Many traders do well on a demo account and then struggle with real money — the difference is emotion, not a rigged account.',
        points: [
            'New traders often overtrade, use too much leverage and then panic.',
            'Leverage magnifies losses as well as gains — you do not have to drive at the maximum speed limit.',
            'Do not keep changing your system after a few losses; the next trade could start a new trend.',
            'After a poor patch, step back, reduce your trade size and rebuild — and watch for outside stress affecting your judgement.',
        ],
        takeaway: 'A trading system helps keep emotional reactions under control.',
    },
    {
        label: 'Trait 6',
        title: 'They KISS (Keep It Simple Stupid)',
        intro: 'You do not need fancy software, many screens or expensive tools to trade well.',
        points: [
            'Simple systems such as moving average crossovers can work; adding more rules and indicators often makes results worse.',
            'Do not abandon a winning system just because you are bored with it.',
            'Deriv’s platforms, Deriv MT5 and Deriv Bot are available at no extra charge — Deriv Bot lets you automate simple rules without coding.',
            'Information overload makes you a worse trader; price is the most important factor.',
        ],
        takeaway: 'The more complicated your system, the less likely it is to work — or that you will follow it.',
    },
    {
        label: 'Trait 7',
        title: 'They know what they can control',
        intro: 'Markets are full of unknowns, so focus your effort on the factors you can actually control.',
        points: [
            'Risk per trade: start small, add to winning trades, and never add to losers — averaging down and martingale are a recipe for disaster.',
            'Risk a fixed share of your balance, e.g. 5% of $2,000 is $100; avoid “Hail Mary” trades that bet the account.',
            'Choose a sound, regulated counterparty — a good broker makes withdrawals easy.',
            'Have backup internet and power, choose leverage carefully, and hedge with a basket of trades; fixed-risk digital options can lower risk further.',
        ],
        takeaway: 'Control your risk per trade, your broker, your setup and your leverage.',
    },
    {
        label: 'Final note',
        title: 'Putting the seven traits to work',
        intro: 'The author hopes you will come back to these traits as you develop as a trader.',
        points: [
            'Cut losses, plan exits, diversify, follow trends, control emotions, keep it simple and manage what you can control.',
            'Practise the ideas on a demo account before risking real money.',
            'His companion ebooks on trading synthetic indices and the forex market go deeper into these ideas.',
        ],
        takeaway: 'Good habits, repeated consistently, matter more than any single trade.',
    },
];

// Images taken from the "7 traits of successful financial traders" ebook, served from public/courses/
const TRAITS_IMG = '/courses/seven-traits';
const SEVEN_TRAITS_MEDIA: Record<string, Pick<TChapter, 'image' | 'figures'>> = {
    Introduction: {
        image: `${TRAITS_IMG}/intro-coins.jpg`,
        figures: [{ src: `${TRAITS_IMG}/author.jpg`, caption: 'Vince Stanzione, author of the ebook' }],
    },
    'Trait 1': {
        image: `${TRAITS_IMG}/trait1-banner.jpg`,
        figures: [
            { src: `${TRAITS_IMG}/trait1-breakeven-table.jpg`, caption: 'Returns needed to break even after a loss' },
            { src: `${TRAITS_IMG}/trait1-platform.jpg`, caption: 'Trading a synthetic index on a Deriv platform' },
        ],
    },
    'Trait 2': {
        image: `${TRAITS_IMG}/trait2-banner.jpg`,
        figures: [
            { src: `${TRAITS_IMG}/trait2-donchian.jpg`, caption: 'A 20-day Donchian channel' },
            { src: `${TRAITS_IMG}/trait2-moving-average.jpg`, caption: 'AUD/USD with a 20-day moving average' },
        ],
    },
    'Trait 3': {
        image: `${TRAITS_IMG}/trait3-banner.jpg`,
        figures: [
            { src: `${TRAITS_IMG}/trait3-market-types.jpg`, caption: 'Up, down, sideways and volatile markets — you can profit from all of them' },
            { src: `${TRAITS_IMG}/trait3-ends-between.jpg`, caption: 'Profiting from a ranging market with an “Ends Between” contract' },
        ],
    },
    'Trait 4': { image: `${TRAITS_IMG}/trait4-banner.jpg` },
    'Trait 5': {
        image: `${TRAITS_IMG}/trait5-banner.jpg`,
        figures: [{ src: `${TRAITS_IMG}/trait5-jekyll-hyde.jpg`, caption: 'Dr Jekyll and Mr Hyde — the demo trader and the real-money trader' }],
    },
    'Trait 6': {
        image: `${TRAITS_IMG}/trait6-banner.jpg`,
        figures: [{ src: `${TRAITS_IMG}/trait6-platforms.jpg`, caption: 'Deriv MT5, Deriv Bot and mobile trading' }],
    },
    'Trait 7': { image: `${TRAITS_IMG}/trait7-banner.jpg` },
    'Final note': { image: `${TRAITS_IMG}/cover.jpg` },
};

const COMMODITIES_CHAPTERS: TChapter[] = [
    {
        label: 'Chapter 1',
        title: 'What commodities are',
        intro: 'Commodities are raw materials such as metals, energy and farm products. Traders speculate on their prices without taking delivery.',
        points: [
            'Metals include gold, silver, platinum, palladium and copper.',
            'Energy includes crude oil (such as WTI and Brent) and natural gas.',
            'Soft commodities include coffee, sugar, cocoa and wheat.',
            'With CFDs you can go long or short and never handle the physical product.',
        ],
        takeaway: 'Each commodity group responds to different forces — learn one group at a time.',
    },
    {
        label: 'Chapter 2',
        title: 'What moves commodity prices',
        intro: 'Commodity prices are driven by supply and demand in the physical world.',
        points: [
            'Oil reacts to OPEC+ production decisions, weekly inventory reports and global growth.',
            'Gold often rises when real interest rates fall, during uncertainty, and when the US dollar weakens.',
            'Weather, harvests and disease can move farm products sharply.',
            'Most commodities are priced in US dollars, so dollar moves affect them all.',
        ],
        takeaway: 'Follow the supply and demand story behind the commodity you trade.',
    },
    {
        label: 'Chapter 3',
        title: 'Strategies for commodities',
        intro: 'Commodities often trend for long periods, which suits patient trading styles.',
        points: [
            'Trend following with moving averages works well in long commodity cycles.',
            'Seasonal patterns — such as heating demand for natural gas in winter — can add context.',
            'Trade around scheduled reports (like US oil inventory data) carefully, as spreads can widen.',
            'Gold and silver are popular starting points because they are liquid and widely covered.',
        ],
        takeaway: 'Commodity trends can last — let them work instead of fighting them.',
    },
    {
        label: 'Chapter 4',
        title: 'Managing commodity risk',
        intro: 'Commodities can gap and spike on unexpected news, so protection matters.',
        points: [
            'Use stop losses, especially when holding positions over weekends.',
            'Energy markets in particular can move several percent in a day.',
            'Avoid stacking several trades that all depend on the same driver, such as a weak dollar.',
            'Keep leverage modest until you understand how your chosen commodity behaves.',
        ],
        takeaway: 'Respect the volatility — size positions so one gap cannot hurt you badly.',
    },
];

export type TBook = {
    id: string;
    title: string;
    /** Cover look: red cover with white title, white cover with red title, or dark cover. */
    variant: 'red' | 'white' | 'dark';
    chapters: TChapter[];
    /** Cover artwork; books without one get a CSS-drawn cover. */
    cover?: string;
    /** True when the chapters summarise the ebook itself; false for elitetrader.site's own notes on the topic. */
    is_summary?: boolean;
};

export const BOOKS: TBook[] = [
    {
        id: 'trading-themes-2026',
        title: '7 Trading Themes for 2026',
        variant: 'dark',
        chapters: TRADING_THEMES_CHAPTERS.map(c => ({ ...c, ...TRADING_THEMES_MEDIA[c.label] })),
        cover: `${THEMES_IMG}/cover.jpg`,
        is_summary: true,
    },
    { id: 'forex', title: 'How to trade the forex market', variant: 'white', chapters: FOREX_CHAPTERS },
    {
        id: 'chart-patterns',
        title: '10 Trading chart patterns every trader should know',
        variant: 'red',
        chapters: CHART_PATTERNS_CHAPTERS,
    },
    {
        id: 'synthetic-indices',
        title: 'How to trade synthetic indices',
        variant: 'red',
        chapters: SYNTHETIC_INDICES_CHAPTERS,
    },
    { id: 'crypto', title: 'How to trade cryptocurrencies with Deriv', variant: 'red', chapters: CRYPTO_CHAPTERS },
    {
        id: 'accumulators',
        title: 'Trading accumulator options with Deriv',
        variant: 'white',
        chapters: ACCUMULATORS_CHAPTERS,
    },
    {
        id: 'seven-traits',
        title: '7 traits of successful financial traders',
        variant: 'white',
        chapters: SEVEN_TRAITS_CHAPTERS.map(c => ({ ...c, ...SEVEN_TRAITS_MEDIA[c.label] })),
        cover: `${TRAITS_IMG}/cover.jpg`,
        is_summary: true,
    },
    { id: 'commodities', title: 'How to trade commodities', variant: 'red', chapters: COMMODITIES_CHAPTERS },
];

const BOOK_AUTHOR = 'Vince Stanzione';

type TBookCoverProps = {
    book: TBook;
    onOpen: (id: string) => void;
};

/** A CSS-drawn book cover. */
export const BookCover = ({ book, onOpen }: TBookCoverProps) => {
    return (
        <button
            type='button'
            className={classNames('book-cover', `book-cover--${book.variant}`, {
                'book-cover--image': book.cover,
            })}
            onClick={() => onOpen(book.id)}
        >
            {book.cover && <img className='book-cover__image' src={book.cover} alt='' loading='lazy' />}
            <span className='book-cover__spine' aria-hidden='true' />
            <span className='book-cover__face'>
                <span className='book-cover__byline'>From the New York Times best-selling author</span>
                <span className='book-cover__author'>{BOOK_AUTHOR}</span>
                <span className='book-cover__title'>{book.title}</span>
                {!book.cover && (
                    <span className='book-cover__art' aria-hidden='true'>
                        {[38, 62, 48, 80, 56, 70, 44].map((h, i) => (
                            <span key={i} style={{ height: `${h}%` }} />
                        ))}
                    </span>
                )}
            </span>
            <span className='book-cover__shine' aria-hidden='true' />
            <span className='book-cover__badge'>Read now</span>
        </button>
    );
};

type TCourseReaderProps = {
    /** Book to open straight away; omitted shows the library. */
    initial_book_id?: string | null;
    onClose: () => void;
};

const CourseReader = ({ initial_book_id = null, onClose }: TCourseReaderProps) => {
    const [book_id, setBookId] = React.useState<string | null>(initial_book_id);
    const [index, setIndex] = React.useState(0);
    const body_ref = React.useRef<HTMLDivElement>(null);
    const book = BOOKS.find(b => b.id === book_id);
    const chapters = book?.chapters ?? [];
    const chapter = chapters[index];

    React.useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    // Keep the page behind the popup from scrolling while it's open
    React.useEffect(() => {
        const previous_overflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            document.body.style.overflow = previous_overflow;
        };
    }, []);

    const openBook = (id: string) => {
        setBookId(id);
        setIndex(0);
    };

    const goTo = (next: number) => {
        setIndex(next);
        body_ref.current?.scrollTo({ top: 0 });
    };

    // Close the course and bring the landing page back to the top
    const goHome = () => {
        onClose();
        document.querySelector('.landing')?.scrollTo({ top: 0, behavior: 'smooth' });
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    const is_last = index === chapters.length - 1;

    return (
        <div
            className='course-reader'
            role='dialog'
            aria-modal='true'
            aria-label={book ? book.title : 'Course library'}
            onMouseDown={e => {
                if (e.target === e.currentTarget) onClose();
            }}
        >
            <div className='course-reader__panel'>
                <header className='course-reader__header'>
                    <div>
                        {book ? (
                            <button type='button' className='course-reader__back' onClick={() => setBookId(null)}>
                                ← All books
                            </button>
                        ) : (
                            <span className='course-reader__eyebrow'>Free course</span>
                        )}
                        <h2 className='course-reader__book'>{book ? book.title : 'Trading ebook library'}</h2>
                        <span className='course-reader__author'>
                            {!book && `Ebooks by ${BOOK_AUTHOR}`}
                            {book?.is_summary && `Summary of the Deriv ebook by ${BOOK_AUTHOR}`}
                            {book &&
                                !book.is_summary &&
                                `elitetrader.site course notes on the topic of the Deriv ebook by ${BOOK_AUTHOR}`}
                        </span>
                    </div>
                    <div className='course-reader__actions'>
                        <button type='button' className='course-reader__home' onClick={goHome}>
                            <svg viewBox='0 0 24 24' aria-hidden='true'>
                                <path
                                    d='M3 11.5 12 4l9 7.5M5.5 9.5V20h5v-6h3v6h5V9.5'
                                    fill='none'
                                    stroke='currentColor'
                                    strokeWidth='2'
                                    strokeLinecap='round'
                                    strokeLinejoin='round'
                                />
                            </svg>
                            <span>Back to home</span>
                        </button>
                        <button type='button' className='course-reader__close' onClick={onClose} aria-label='Close'>
                            ✕
                        </button>
                    </div>
                </header>
                {book && (
                    <div className='course-reader__progress' aria-hidden='true'>
                        <span style={{ width: `${((index + 1) / chapters.length) * 100}%` }} />
                    </div>
                )}

                {!book || !chapter ? (
                    <div className='course-reader__library'>
                        {BOOKS.map(b => (
                            <BookCover key={b.id} book={b} onOpen={openBook} />
                        ))}
                    </div>
                ) : (
                <div className='course-reader__layout'>
                    <nav className='course-reader__nav' aria-label='Chapters'>
                        {chapters.map((c, i) => (
                            <button
                                key={c.label}
                                type='button'
                                className={classNames('course-reader__nav-item', {
                                    'course-reader__nav-item--active': i === index,
                                })}
                                onClick={() => goTo(i)}
                            >
                                <span>{c.label}</span>
                                {c.title}
                            </button>
                        ))}
                    </nav>

                    <article className='course-reader__body' ref={body_ref}>
                        {/* Keyed so each chapter replays its entrance animation */}
                        <div key={`${book.id}-${index}`} className='course-reader__chapter'>
                        {chapter.image && (
                            <div className='course-reader__banner'>
                                <img src={chapter.image} alt='' />
                            </div>
                        )}
                        <span className='course-reader__label'>{chapter.label}</span>
                        <h3 className='course-reader__title'>{chapter.title}</h3>
                        <p className='course-reader__intro'>{chapter.intro}</p>
                        <ul className='course-reader__points'>
                            {chapter.points.map((point, i) => (
                                <li key={point} style={{ animationDelay: `${0.15 + i * 0.07}s` }}>
                                    {point}
                                </li>
                            ))}
                        </ul>
                        {chapter.figures && (
                            <div className='course-reader__figures'>
                                {chapter.figures.map(figure => (
                                    <figure key={figure.src} className='course-reader__figure'>
                                        <a href={figure.src} target='_blank' rel='noreferrer'>
                                            <img src={figure.src} alt={figure.caption} loading='lazy' />
                                        </a>
                                        <figcaption>{figure.caption}</figcaption>
                                    </figure>
                                ))}
                            </div>
                        )}
                        <p className='course-reader__takeaway'>
                            <strong>Key takeaway:</strong> {chapter.takeaway}
                        </p>
                        </div>

                        <div className='course-reader__pager'>
                            <button
                                type='button'
                                className='course-reader__pager-btn'
                                disabled={index === 0}
                                onClick={() => goTo(index - 1)}
                            >
                                ← Previous
                            </button>
                            <span>
                                {index + 1} / {chapters.length}
                            </span>
                            {is_last ? (
                                <button
                                    type='button'
                                    className='course-reader__pager-btn course-reader__pager-btn--next'
                                    onClick={goHome}
                                >
                                    Finish · Back to home
                                </button>
                            ) : (
                                <button
                                    type='button'
                                    className='course-reader__pager-btn course-reader__pager-btn--next'
                                    onClick={() => goTo(index + 1)}
                                >
                                    Next →
                                </button>
                            )}
                        </div>

                        <p className='course-reader__disclaimer'>
                            {book.is_summary
                                ? 'Summary for education only, not financial advice. The views are the author’s, written in late 2025, and may be out of date.'
                                : 'Course notes written by elitetrader.site for education only, not financial advice. They are not the text of the ebook.'}{' '}
                            Trading derivatives carries a high risk of losing money.
                        </p>
                    </article>
                </div>
                )}
            </div>
        </div>
    );
};

export default CourseReader;
