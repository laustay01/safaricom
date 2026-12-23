# elitetraderpro — Deriv trading app

Full source of the elitetraderpro trading app (elitetraderpro.com): a TanStack Start
(React 19 + Vite 7) front end with Lovable Cloud (Supabase) as its backend.

## Run it

```bash
bun install          # installs from bun.lock
cp .env.example .env # then fill in your backend values
bun run dev          # dev server on http://localhost:8080
bun run build        # production build
bun run lint         # eslint
```

Node 20+ works too (`npm install` / `npm run dev`), but the lockfile is Bun's.

## What's in here

| Path | What it is |
| --- | --- |
| `src/routes/` | Screens: landing/trading page (`index.tsx`), OAuth `callback`, `start-login`, the public night-run endpoint under `api/public/`, sitemap, email preview. |
| `src/components/trading/` | Every trading panel: bots (Over 0, Over Digit, Differs AI, Aviator, Speed), Bulk AI Analyzer, floating AI scanner, Auto Trader, condition trader, copy trading, admin panel, chart (`ReefCandlestickChart`, `TickChart`), bot builder, landing page. |
| `src/components/ui/` | shadcn/Radix primitives. |
| `src/lib/deriv/` | Deriv connection: OAuth, provider/socket handling, trading calls, copy trading, remote trade, shared master tokens, overnight AI, admin functions. |
| `src/lib/ai/` | AI analysis functions (Bulk AI Analyzer, "Ask AI to Trade"). |
| `src/lib/email-templates/` | Login alert email and the email registry. |
| `src/integrations/supabase/` | Auto-generated backend clients — **do not edit** `client.ts`, `client.server.ts`, `types.ts`, `auth-middleware.ts`, `auth-attacher.ts`, `previewAuthStorage.ts`, `cron-auth.ts`. |
| `drizzle/`, `supabase/config.toml` | Database schema reference and backend config. |
| `src/assets/` | Robot hero image and the landing slideshow scenes. |

## Backend notes

The app expects these database tables in `public`: `profiles`, `user_roles`,
`shared_master_tokens`, `overnight_ai_settings`, `live_auto_trade`,
`special_accounts`, plus the login-alert and trade-log tables. RLS is enabled on
all of them; the app's own server functions read them through an authenticated
or privileged client.

Two settings live outside the code:

- **Deriv sign-in client ID** — in `src/lib/deriv/config.ts` (`OAUTH_CLIENT_ID`).
  Change it to your own Deriv app ID before going live.
- **`OVERNIGHT_AI_CRON_SECRET`** — a workspace secret that guards
  `/api/public/overnight-ai`. Toggling overnight AI in the admin panel pushes
  the secret and the callback URL to the schedule for you.

## Before shipping

1. Point `AUTH_REDIRECT_BASE_URL` in `src/lib/deriv/config.ts` at your real domain.
2. Replace the `og:image` URL in `src/routes/__root.tsx` with a screenshot of your own app.
3. Set every secret listed in `.env.example`.
4. Test the trading flows with a small balance first.
