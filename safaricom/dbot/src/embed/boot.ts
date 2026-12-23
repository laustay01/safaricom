// Side-effect module: imported first in main.tsx so the session bridge runs
// before any other module (stores, API base) is evaluated. Imports are
// hoisted, so calling it from main.tsx's body would be too late.
import { initEmbeddedMode } from './embedded';

initEmbeddedMode();
