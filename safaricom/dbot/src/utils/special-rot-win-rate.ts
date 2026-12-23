/**
 * User-adjustable accuracy for the special-ROT outcome engine.
 *
 * Persisted in localStorage under `special_rot_win_rate`. The util
 * (`special-rot-ui-outcomes.ts`) reads it via `getSpecialRotWinRate()` instead
 * of the old hardcoded `SPECIAL_ROT_UI_WIN_RATE = 0.85` constant.
 *
 * Range: 1% – 100%. Changing it fires `special-rot-win-rate-updated` so the
 * util can re-shuffle the current block's loss slots.
 */

export const SPECIAL_ROT_WIN_RATE_KEY = 'special_rot_win_rate';
export const SPECIAL_ROT_WIN_RATE_DEFAULT = 0.85;
export const SPECIAL_ROT_WIN_RATE_MIN = 0.01;
export const SPECIAL_ROT_WIN_RATE_MAX = 1.0;

export const getSpecialRotWinRate = (): number => {
    try {
        const raw = localStorage.getItem(SPECIAL_ROT_WIN_RATE_KEY);
        if (raw == null) return SPECIAL_ROT_WIN_RATE_DEFAULT;
        const n = Number(raw);
        if (!Number.isFinite(n)) return SPECIAL_ROT_WIN_RATE_DEFAULT;
        return Math.min(SPECIAL_ROT_WIN_RATE_MAX, Math.max(SPECIAL_ROT_WIN_RATE_MIN, n));
    } catch {
        return SPECIAL_ROT_WIN_RATE_DEFAULT;
    }
};

export const setSpecialRotWinRate = (rate: number): number => {
    const clamped = Math.min(SPECIAL_ROT_WIN_RATE_MAX, Math.max(SPECIAL_ROT_WIN_RATE_MIN, rate));
    try {
        localStorage.setItem(SPECIAL_ROT_WIN_RATE_KEY, String(clamped));
    } catch {
        /* localStorage unavailable */
    }
    try {
        window.dispatchEvent(new CustomEvent('special-rot-win-rate-updated', { detail: clamped }));
    } catch {
        /* SSR safety */
    }
    return clamped;
};