import App from './App';

// Buru login flow: OAuth code exchange happens on /callback.
// Do not authorize URL tokens on every boot — that emits InvalidToken and
// kicks special ROT (and V2 OTP) sessions back into an OAuth refresh loop.
export const AuthWrapper = () => {
    return <App />;
};
