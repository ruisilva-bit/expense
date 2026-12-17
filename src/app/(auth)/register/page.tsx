"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { authErrorMessage } from "@/lib/auth-errors";
import { MIN_PASSWORD_LENGTH, validatePassword } from "@/lib/password-rules";
import { supabaseBrowser } from "@/lib/supabase-browser";

export default function RegisterPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  const router = useRouter();
  const emailId = useId();
  const passwordId = useId();
  const confirmId = useId();
  const errorId = useId();

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const invalid = validatePassword(password, confirm);
    if (invalid) {
      setError(invalid);
      return;
    }
    setError(null);
    const { data, error } = await supabaseBrowser().auth.signUp({ email, password });
    if (error) {
      setError(authErrorMessage(error.message, "Não foi possível criar a conta. Tente novamente."));
      return;
    }

    if (!data.session) {
      // Email confirmation is enabled: no session yet, so do not enter the app.
      setPendingEmail(email);
      return;
    }

    router.replace("/families");
    router.refresh();
    window.setTimeout(() => {
      window.location.assign("/families");
    }, 150);
  };

  if (pendingEmail) {
    return (
      <main className="auth-card">
        <div>
          <p className="page-kicker">Quase pronto</p>
          <h2 className="mt-2 text-3xl font-semibold tracking-tight">Verifique o seu email</h2>
          <p role="status" className="mt-2 text-sm text-slate-600 dark:text-slate-300">
            Enviámos uma ligação de confirmação para {pendingEmail}. Confirme a conta para poder iniciar sessão.
          </p>
        </div>
        <Link href="/login" className="btn btn-primary w-full">
          Ir para o início de sessão
        </Link>
      </main>
    );
  }

  return (
    <main className="auth-card">
      <div>
        <p className="page-kicker">Comece agora</p>
        <h2 className="mt-2 text-3xl font-semibold tracking-tight">Crie a sua conta HomeFund</h2>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">Configure o seu acesso e avance para o espaço da sua família.</p>
      </div>

      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className="label" htmlFor={emailId}>Email</label>
          <input id={emailId} className="input" type="email" aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined} value={email} onChange={(event) => setEmail(event.target.value)} required />
        </div>

        <div>
          <label className="label" htmlFor={passwordId}>Palavra-passe</label>
          <input id={passwordId} className="input" type="password" aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined} value={password} onChange={(event) => setPassword(event.target.value)} minLength={MIN_PASSWORD_LENGTH} autoComplete="new-password" required />
        </div>

        <div>
          <label className="label" htmlFor={confirmId}>Confirmar palavra-passe</label>
          <input id={confirmId} className="input" type="password" aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined} value={confirm} onChange={(event) => setConfirm(event.target.value)} minLength={MIN_PASSWORD_LENGTH} autoComplete="new-password" required />
        </div>

        {error && <p id={errorId} role="alert" className="status-banner status-banner-error">{error}</p>}

        <button className="btn btn-primary w-full" type="submit">
          Criar conta
        </button>
      </form>

      <p className="text-sm text-slate-600 dark:text-slate-300">
        Já tem conta?{" "}
        <Link href="/login" className="inline-flex min-h-11 items-center font-semibold text-emerald-700 dark:text-emerald-300">
          Iniciar sessão
        </Link>
      </p>
    </main>
  );
}
