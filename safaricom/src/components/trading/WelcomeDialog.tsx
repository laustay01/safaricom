import { useEffect, useRef, useState } from "react";
import { Sparkles, Zap } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { getDisplayAccount } from "@/lib/deriv/special-accounts";

/** Turn an email / loginid into a friendly display name. */
function friendlyName(email?: string, loginid?: string) {
  if (email && email.includes("@")) {
    const local = email.split("@")[0].replace(/[._-]+/g, " ").trim();
    if (local) {
      return local
        .split(" ")
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");
    }
  }
  return loginid || "Trader";
}

/**
 * Shows a one-time warm welcome popup the moment a user is authenticated.
 * Re-arms after a logout so the next login greets them again.
 */
export function WelcomeDialog() {
  const { status, account } = useDeriv();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("Trader");
  // Tracks the loginid we've already greeted, so switching tabs / re-renders
  // don't re-open the popup for the same session.
  const greetedRef = useRef<string | null>(null);

  useEffect(() => {
    if (status === "connected" && account?.loginid) {
      if (greetedRef.current !== account.loginid) {
        greetedRef.current = account.loginid;
        // Prefer a human name from the email; otherwise fall back to the
        // display (ROT) account id the user actually sees in the header.
        const displayId = getDisplayAccount(
          account.loginid,
          account.balance,
          account.is_virtual,
        ).loginid;
        setName(friendlyName(account.email, displayId));
        setOpen(true);
      }
    }
    // Re-arm the greeting once the user fully disconnects.
    if (status === "disconnected") {
      greetedRef.current = null;
    }
  }, [status, account?.loginid, account?.email]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-sm overflow-hidden border-border text-center">
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-24"
          style={{
            backgroundImage:
              "radial-gradient(600px 120px at 50% -20%, oklch(0.68 0.16 250 / 0.35), transparent 70%)",
          }}
        />
        <DialogHeader className="items-center gap-3">
          <span className="relative flex h-14 w-14 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-lg">
            <Zap className="h-7 w-7" />
            <Sparkles className="absolute -right-1 -top-1 h-4 w-4 text-info" />
          </span>
          <DialogTitle className="text-xl font-bold">
            Welcome to elitetrader{name ? `, ${name}` : ""}! 🎉
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            Great to have you here. Your account is connected and ready — pick a
            market, tune your bot, and let the automation do the work.
          </DialogDescription>
        </DialogHeader>
        <Button className="mt-2 w-full" onClick={() => setOpen(false)}>
          Let&apos;s trade
        </Button>
      </DialogContent>
    </Dialog>
  );
}