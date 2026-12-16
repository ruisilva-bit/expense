"use client";

import Link from "next/link";
import { useEffect, useId, useState } from "react";
import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { useRouter } from "next/navigation";
import { authErrorMessage } from "@/lib/auth-errors";
import { MIN_PASSWORD_LENGTH, validatePassword } from "@/lib/password-rules";
import { supabaseBrowser } from "@/lib/supabase-browser";

type LinkState = "checking" | "ready" | "invalid";

export default function ResetPasswordPage() {
  const [linkState, setLinkState] = useState<LinkState>("checking");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const passwordId = useId();
  const confirmId = useId();
  const errorId = useId();

  useEffect(() => {
    const supabase = supabaseBrowser();
    let cancelled = false;

    // The browser client (PKCE flow, detectSessionInUrl) exchanges the ?code= from the email
    // link by itself and emits PASSWORD_RECOVERY / SIGNED_IN once the recovery session exists.
    const { data } = supabase.auth.onAuthStateChange((event: AuthChangeEvent, session: Session | null) => {
      if (cancelled) return;
      if (event === "PASSWORD_RECOVERY" || (event === "SIGNED_IN" && session)) {
        setLinkState("ready");
      }
    });

    const params = new URLSearchParams(window.location.search);
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const linkFailed = params.has("error") || params.has("error_code") || hash.has("error") || hash.has("error_code");

    // getSession() waits for the client's initialization (including the code exchange).
    void supabase.auth.getSession().then(({ data: { session } }: { data: { session: Session | null } }) => {
      if (cancelled) return;
      if (linkFailed || !session) {
        // Give the auth event a short moment before declaring the link invalid.
        window.setTimeout(() => {
          if (!cancelled) setLinkState((current) => (current === "checking" ? "invalid" : current));
        }, linkFailed ? 0 : 1500);
      } else {
        setLinkState("ready");
      }
    });

    return () => {
      cancelled = true;
      data.subscription.unsubscribe();
    };
  }, []);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const invalid = validatePassword(password, confirm);
    if (invalid) {
      setError(invalid);
      return;
    }
    setError(null);
    const { error } = await supabaseBrowser().auth.updateUser({ password });
    if (error) {
      setError(authErrorMessage(error.message, "Não foi possível alterar a palavra-passe. Peça um novo email e tente novamente."));
      return;
    }
    await supabaseBrowser().auth.signOut({ scope: "local" });
    router.replace("/login");
  };

  return (
    <main className="auth-card">
      <div>
        <p className="page-kicker">Recuperar acesso</p>
        <h2 className="mt-2 text-3xl font-semibold tracking-tight">Definir nova palavra-passe</h2>
      </div>

      {linkState === "checking" && (
        <p role="status" className="text-sm text-slate-600 dark:text-slate-300">A validar a ligação…</p>
      )}

      {linkState === "invalid" && (
        <div className="space-y-4">
          <p role="alert" className="status-banner status-banner-error">
            A ligação de recuperação é inválida ou expirou. Abra-a no mesmo navegador em que fez o pedido, ou peça um novo email.
          </p>
          <Link href="/forgot-password" className="btn btn-primary w-full">
            Pedir novo email
          </Link>
        </div>
      )}

      {linkState === "ready" && (
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="label" htmlFor={passwordId}>Nova palavra-passe</label>
            <input id={passwordId} className="input" type="password" aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined} value={password} onChange={(event) => setPassword(event.target.value)} minLength={MIN_PASSWORD_LENGTH} autoComplete="new-password" required />
          </div>
          <div>
            <label className="label" htmlFor={confirmId}>Confirmar nova palavra-passe</label>
            <input id={confirmId} className="input" type="password" aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined} value={confirm} onChange={(event) => setConfirm(event.target.value)} minLength={MIN_PASSWORD_LENGTH} autoComplete="new-password" required />
          </div>
          {error && <p id={errorId} role="alert" className="status-banner status-banner-error">{error}</p>}
          <button className="btn btn-primary w-full" type="submit">
            Guardar palavra-passe
          </button>
        </form>
      )}
    </main>
  );
}
