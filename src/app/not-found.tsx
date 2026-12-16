import Link from "next/link";

export default function NotFound() {
  return (
    <main className="auth-shell">
      <div className="auth-card text-center">
        <p className="page-kicker">Erro 404</p>
        <h1 className="page-title">Página não encontrada</h1>
        <p className="page-subtitle mx-auto">
          A página que procura não existe ou foi movida.
        </p>
        <div>
          <Link href="/dashboard" className="btn btn-primary">
            Ir para o painel
          </Link>
        </div>
      </div>
    </main>
  );
}
