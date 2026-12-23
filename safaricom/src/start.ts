import { createStart, createMiddleware } from "@tanstack/react-start";

import { renderErrorPage } from "./lib/error-page";
import { attachSupabaseAuth } from "@/integrations/supabase/auth-attacher";

const errorMiddleware = createMiddleware().server(async ({ next, request }) => {
  // Platform email/webhook routes authenticate themselves — pass them through.
  if (new URL(request.url).pathname.startsWith("/lovable/")) {
    return next();
  }

  try {
    return await next();
  } catch (error) {
    if (error != null && typeof error === "object" && "statusCode" in error) {
      throw error;
    }
    console.error(error);
    return new Response(renderErrorPage(), {
      status: 500,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
});

// Without Supabase config (e.g. a local copy with no .env) the generated
// attacher throws in the browser before EVERY server-function call — which also
// breaks calls that never touch Supabase, like the Deriv login. Only attach it
// when the backend is configured; with a .env present nothing changes.
const supabaseConfigured = Boolean(
  import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
);

export const startInstance = createStart(() => ({
  functionMiddleware: supabaseConfigured ? [attachSupabaseAuth] : [],
  requestMiddleware: [errorMiddleware],
}));
