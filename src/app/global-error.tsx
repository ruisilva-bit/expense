"use client";

import { useEffect } from "react";

const styles = `
  body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background: #f6f7fb; color: #151821; }
  .ge-wrap { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 1.5rem; }
  .ge-card { max-width: 29rem; width: 100%; padding: 2rem 1.35rem; text-align: center; border: 1px solid #d5d9e2; border-radius: 3px 22px 22px 22px; background: #ffffff; }
  .ge-kicker { margin: 0; color: #5f6878; font-size: 0.7rem; font-weight: 700; letter-spacing: 0.22em; text-transform: uppercase; }
  .ge-card h1 { margin: 0.5rem 0; font-size: 1.9rem; }
  .ge-card p { line-height: 1.6; }
  .ge-btn { margin-top: 0.75rem; min-height: 2.75rem; padding: 0.62rem 1rem; border: 0; border-radius: 10px 10px 10px 3px; background: #151821; color: #fff; font-size: 0.9rem; font-weight: 650; cursor: pointer; }
  .ge-digest { font-size: 0.75rem; color: #5f6878; }
  @media (prefers-color-scheme: dark) {
    body { background: #0b0d12; color: #f1f3f8; }
    .ge-card { background: #141720; border-color: #2a2f3d; }
    .ge-kicker, .ge-digest { color: #9aa3b5; }
    .ge-btn { background: #f1f3f8; color: #0b0d12; }
  }
`;

export default function GlobalError({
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
    <html lang="pt-PT">
      <body>
        <style>{styles}</style>
        <div className="ge-wrap">
          <div className="ge-card" role="alert">
            <p className="ge-kicker">Erro</p>
            <h1>Algo correu mal</h1>
            <p>Ocorreu um erro inesperado na aplicação. Pode tentar novamente.</p>
            <button type="button" className="ge-btn" onClick={() => retry()}>
              Tentar novamente
            </button>
            {digest && <p className="ge-digest">Identificador: {digest}</p>}
          </div>
        </div>
      </body>
    </html>
  );
}
