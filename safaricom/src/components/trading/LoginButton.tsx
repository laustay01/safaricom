import { useState } from "react";
import { Loader2, LogIn } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { buildOAuthUrl } from "@/lib/deriv/oauth";
import { primeAudio } from "@/lib/deriv/sound";

export function LoginButton() {
  const { status } = useDeriv();
  const [redirecting, setRedirecting] = useState(false);

  const loginWithDeriv = async () => {
    try {
      primeAudio();
      setRedirecting(true);
      const url = await buildOAuthUrl();
      window.location.href = url;
    } catch {
      setRedirecting(false);
      toast.error("Could not start Deriv login");
    }
  };

  return (
    <Button size="sm" onClick={loginWithDeriv} disabled={redirecting || status === "connecting"}>
      {redirecting ? (
        <>
          <Loader2 className="h-4 w-4 animate-spin" /> Redirecting…
        </>
      ) : (
        <>
          <LogIn className="h-4 w-4" />
          Login with Deriv
        </>
      )}
    </Button>
  );
}