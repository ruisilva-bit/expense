import type { Metadata } from "next";
import { ThemeToggle } from "@/components/ThemeToggle";

export const metadata: Metadata = {
  title: "Iniciar sessão | HomeFund",
};

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="auth-shell">
      <div className="mx-auto flex max-w-6xl justify-end pb-4">
        <ThemeToggle compact />
      </div>
      <div className="auth-grid">
        <section className="auth-hero">
          <div>
            <p className="auth-eyebrow">Finanças familiares</p>
            <h1 className="mt-4 text-4xl font-semibold tracking-tight text-slate-950 dark:text-slate-50">
              Visão clara do dinheiro para toda a família.
            </h1>
            <p className="mt-4 max-w-xl text-base text-slate-600 dark:text-slate-300">
              O HomeFund reúne os gastos do mês, despesas recorrentes, objetivos, empréstimos e movimentos do dia a dia num espaço tranquilo, pensado para consultas rápidas no telemóvel.
            </p>
          </div>

          <ul className="auth-list">
            <li>
              <span className="auth-bullet" />
              <span>Acesso rápido aos gastos do mês, reservas e próximas despesas recorrentes.</span>
            </li>
            <li>
              <span className="auth-bullet" />
              <span>Visibilidade partilhada por família e conta, sem alterar as regras financeiras de base.</span>
            </li>
            <li>
              <span className="auth-bullet" />
              <span>Fluxos compactos e adaptados ao toque para registar ou rever movimentos em qualquer lugar.</span>
            </li>
          </ul>
        </section>

        {children}
      </div>
    </div>
  );
}
