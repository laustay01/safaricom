// Must stay the first import: in elitetrader's embedded build it bridges
// elitetrader's session into this app's storage keys before any store or API
// module is evaluated.
import './embed/boot';
import ReactDOM from 'react-dom/client';
import { AuthWrapper } from './app/AuthWrapper';
import { IS_EMBEDDED } from './embed/embedded';
import { AnalyticsInitializer } from './utils/analytics';
import './styles/index.scss';

if (!IS_EMBEDDED) {
    // A service worker registered from elitetrader's origin would take over caching for the
    // whole elitetrader site, and the host app owns analytics, so both stay off when embedded.
    void import('./pwa-register');
    AnalyticsInitializer();
}

ReactDOM.createRoot(document.getElementById('root')!).render(<AuthWrapper />);
