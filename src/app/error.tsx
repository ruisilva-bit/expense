"use client";

import { useEffect } from "react";

export default function Error({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  const digest =
    error instanceof Error && typeof (error as Error & { digest?: unknown }).digest === "string"
      ? (error as Error & { digest: string }).digest
      : null;

  return (
    <main className="auth-shell">
      <div className="auth-card text-center" role="alert">
        <p className="page-kicker">Erro</p>
        <h1 className="page-title">Algo correu mal</h1>
        <p className="page-subtitle mx-auto">
          Ocorreu um erro inesperado ao apresentar esta página. Pode tentar novamente.
        </p>
        <div>
          <button type="button" className="btn btn-primary" onClick={() => retry()}>
            Tentar novamente
          </button>
        </div>
        {digest && (
          <p className="text-xs" style={{ color: "var(--foreground-muted)" }}>
            Identificador: {digest}
          </p>
        )}
      </div>
    </main>
  );
}
