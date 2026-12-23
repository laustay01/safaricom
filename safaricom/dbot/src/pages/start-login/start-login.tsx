import React from 'react';
import { startDerivLogin } from '@/utils/start-deriv-login';

const StartLogin: React.FC = () => {
    React.useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const prompt = params.get('prompt') ?? undefined;
        void startDerivLogin(prompt, '/');
    }, []);

    return (
        <div
            style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                height: '100vh',
                gap: '16px',
                fontFamily: 'sans-serif',
                color: '#333',
            }}
        >
            <span style={{ fontSize: '15px' }}>Connecting to Deriv…</span>
        </div>
    );
};

export default StartLogin;
