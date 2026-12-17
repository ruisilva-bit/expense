"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { supabaseBrowser } from "@/lib/supabase-browser";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const emailId = useId();

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await supabaseBrowser().auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/reset-password`,
      });
    } catch {
      // Intentionally ignored: the response is always the same to avoid account enumeration.
    }
    setBusy(false);
    setSent(true);
  };

  return (
    <main className="auth-card">
      <div>
        <p className="page-kicker">Recuperar acesso</p>
        <h2 className="mt-2 text-3xl font-semibold tracking-tight">Recuperar palavra-passe</h2>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">Indique o seu email e enviamos-lhe instruções para definir uma nova palavra-passe.</p>
      </div>

      {sent ? (
        <p role="status" className="status-banner">
          Se o email existir, enviámos instruções para recuperar a palavra-passe. Verifique a sua caixa de correio.
        </p>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="label" htmlFor={emailId}>Email</label>
            <input id={emailId} className="input" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
          </div>
          <button className="btn btn-primary w-full" type="submit" disabled={busy}>
            Enviar instruções
          </button>
        </form>
      )}

      <p className="text-sm text-slate-600 dark:text-slate-300">
        <Link href="/login" className="inline-flex min-h-11 items-center font-semibold text-emerald-700 dark:text-emerald-300">
          Voltar ao início de sessão
        </Link>
      </p>
    </main>
  );
}
