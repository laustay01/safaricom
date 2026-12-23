import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/overnight-ai")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const secret = process.env["OVERNIGHT_AI_CRON_SECRET"];
        const supplied = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
        if (!secret || supplied !== secret) {
          return Response.json({ ok: false }, { status: 401 });
        }
        try {
          const { executeOvernightRun } = await import("@/lib/deriv/overnightAi.server");
          const result = await executeOvernightRun();
          return Response.json({ ok: true, ...result });
        } catch (error) {
          console.error("overnight AI run failed", error);
          return Response.json({ ok: false, error: "Overnight run failed" }, { status: 500 });
        }
      },
    },
  },
});