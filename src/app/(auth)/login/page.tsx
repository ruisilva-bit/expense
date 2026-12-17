"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { safeNextPath } from "@/lib/auth-routes";
import { authErrorMessage } from "@/lib/auth-errors";
import { supabaseBrowser } from "@/lib/supabase-browser";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const emailId = useId();
  const passwordId = useId();
  const errorId = useId();

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const { error } = await supabaseBrowser().auth.signInWithPassword({ email, password });
    if (error) {
      setError(authErrorMessage(error.message, "Não foi possível iniciar sessão. Tente novamente."));
      return;
    }

    const destination = safeNextPath(new URLSearchParams(window.location.search).get("next")) ?? "/families";
    router.replace(destination);
    router.refresh();
    window.setTimeout(() => {
      window.location.assign(destination);
    }, 150);
  };

  return (
    <main className="auth-card">
      <div>
        <p className="page-kicker">Bem-vindo de volta</p>
        <h2 className="mt-2 text-3xl font-semibold tracking-tight">Inicie sessão no HomeFund</h2>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">Consulte as finanças da família, os gastos do mês e a atividade recente.</p>
      </div>

      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className="label" htmlFor={emailId}>Email</label>
          <input id={emailId} className="input" type="email" aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined} value={email} onChange={(event) => setEmail(event.target.value)} required />
        </div>

        <div>
          <label className="label" htmlFor={passwordId}>Palavra-passe</label>
          <input id={passwordId} className="input" type="password" aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined} value={password} onChange={(event) => setPassword(event.target.value)} required />
        </div>

        {error && <p id={errorId} role="alert" className="status-banner status-banner-error">{error}</p>}

        <button className="btn btn-primary w-full" type="submit">
          Iniciar sessão
        </button>
      </form>

      <p className="text-sm text-slate-600 dark:text-slate-300">
        <Link href="/forgot-password" className="inline-flex min-h-11 items-center font-semibold text-emerald-700 dark:text-emerald-300">
          Esqueceu-se da palavra-passe?
        </Link>
      </p>

      <p className="text-sm text-slate-600 dark:text-slate-300">
        Ainda não tem conta?{" "}
        <Link href="/register" className="inline-flex min-h-11 items-center font-semibold text-emerald-700 dark:text-emerald-300">
          Criar conta
        </Link>
      </p>
    </main>
  );
}
