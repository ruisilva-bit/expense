"use client";

import { useEffect, useRef, useState } from "react";
import useSWR, { mutate as globalMutate } from "swr";
import { ClientFetchError, fetchClientJson, getClientAuthHeaders } from "@/lib/client-fetch";
import { formatEur } from "@/lib/format";
import { parseEuroInput } from "@/lib/close-view";
import { normalizeIdempotencyKey } from "@/lib/goal-movement-idempotency";
import { todayInTimeZone } from "@/lib/recurrence";
import { cardRepaymentSchema } from "@/lib/validation/goal-card";
import type { z } from "zod";

type CardMovement = { id: string; kind: "credit" | "credit_void" | "repayment" | "repayment_void";
  amount: number; movement_date: string; description: string | null; reverses_id: string | null };
type Pending = { operationId: string; body: z.infer<typeof cardRepaymentSchema> };
const labels = { credit: "Subsídio por receber", credit_void: "Fecho anulado", repayment: "Devolução recebida", repayment_void: "Devolução anulada" };

export function GoalCardPanel({ familyId, goalId, onChange }: { familyId: string; goalId: string; onChange: () => Promise<void> }) {
  const storageKey = `homefund:card-repayment:${familyId}:${goalId}`;
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todayInTimeZone);
  const [description, setDescription] = useState("");
  const [reversal, setReversal] = useState<CardMovement | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const lock = useRef(false);
  const { data, error, mutate } = useSWR(`card-history:${familyId}:${goalId}`, async () =>
    fetchClientJson<{ movements: CardMovement[] }>(`/api/goals/card-movements?familyId=${encodeURIComponent(familyId)}&goalId=${encodeURIComponent(goalId)}`,
      { headers: await getClientAuthHeaders() }), { revalidateOnFocus: false, shouldRetryOnError: false });

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(storageKey);
      if (stored) {
        const raw = JSON.parse(stored) as Pending;
        const body = cardRepaymentSchema.parse(raw.body);
        if (!normalizeIdempotencyKey(raw.operationId) || body.familyId !== familyId || body.goalId !== goalId) throw new Error("invalid");
        setPending({ operationId: raw.operationId, body });
      }
      setReady(true);
    } catch {
      setMessage("Não foi possível ler o movimento pendente. Preserve o registo local e confirme o histórico antes de voltar a registar uma devolução.");
    }
  }, [storageKey, familyId, goalId]);

  async function submit() {
    if (lock.current || !ready) return;
    lock.current = true;
    setBusy(true);
    setMessage(null);
    let operation = pending;
    try {
      if (!operation) {
        const parsed = cardRepaymentSchema.safeParse({ familyId, goalId, amount: reversal ? Number(reversal.amount) : parseEuroInput(amount),
          date, description: description.trim() || null, ...(reversal ? { reversesId: reversal.id } : {}) });
        if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Dados inválidos.");
        operation = { operationId: crypto.randomUUID(), body: parsed.data };
        window.localStorage.setItem(storageKey, JSON.stringify(operation));
        setPending(operation);
      }
      await fetchClientJson("/api/goals/card-movements", { method: "POST",
        headers: { ...(await getClientAuthHeaders()), "content-type": "application/json", "Idempotency-Key": operation.operationId },
        body: JSON.stringify(operation.body) });
      window.localStorage.removeItem(storageKey);
      setPending(null);
      setAmount("");
      setDescription("");
      setReversal(null);
      setMessage("Movimento registado.");
      // A refresh failure must never resubmit a committed operation under a new key.
      await Promise.all([mutate(), onChange(), globalMutate((key) => typeof key === "string" && key.startsWith("dashboard"))]);
    } catch (failure) {
      if (failure instanceof ClientFetchError && [400, 403, 404, 409].includes(failure.status)) {
        window.localStorage.removeItem(storageKey);
        setPending(null);
      }
      setMessage(failure instanceof Error ? failure.message : "Não foi possível confirmar o movimento. Repita o pedido pendente.");
    } finally { lock.current = false; setBusy(false); }
  }

  const reversed = new Set((data?.movements ?? []).map((m) => m.reverses_id).filter(Boolean));
  return <section className="space-y-3 rounded-2xl border border-slate-200 p-4" aria-label="Cartão de refeição">
    <h3 className="font-semibold">Cartão de refeição</h3>
    <p className="text-sm text-slate-500">As devoluções ficam disponíveis neste goal da conjunta. O valor por receber não entra no total poupado.</p>
    {message && <p role="status" className="text-sm">{message}</p>}
    {pending && <p role="status" className="text-sm">Pedido pendente de {formatEur(pending.body.amount)}. Repita para confirmar sem duplicar.</p>}
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <h4 className="text-sm font-medium">{pending ? "Confirmar pedido pendente" : reversal ? `Anular devolução de ${formatEur(Number(reversal.amount))}` : "Registar devolução"}</h4>
      {!pending && <>
        {!reversal && <label className="block text-sm">Montante (€)<input className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required disabled={busy} /></label>}
        <label className="block text-sm">Data<input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} required disabled={busy} /></label>
        <label className="block text-sm">Descrição (opcional)<input className="input" maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} disabled={busy} /></label>
      </>}
      <div className="flex gap-2">
        <button className="btn btn-primary" type="submit" disabled={busy || !ready}>{busy ? "A confirmar…" : pending ? "Repetir pedido pendente" : reversal ? "Confirmar anulação" : "Registar devolução"}</button>
        {reversal && !pending && <button className="btn btn-ghost" type="button" disabled={busy} onClick={() => setReversal(null)}>Cancelar</button>}
      </div>
    </form>
    <h4 className="text-sm font-medium">Histórico do cartão</h4>
    {error && <p role="alert" className="text-sm">{error.message}</p>}
    {!data && !error && <p className="text-sm text-slate-500">A carregar histórico…</p>}
    {data?.movements.length === 0 && <p className="text-sm text-slate-500">Sem movimentos do cartão.</p>}
    <ul className="max-h-64 space-y-3 overflow-y-auto">
      {(data?.movements ?? []).map((m) => <li key={m.id} className="border-t border-slate-100 pt-2 text-sm">
        <p>{labels[m.kind]} · {formatEur(Number(m.amount))}</p>
        <p className="text-xs text-slate-500">{m.movement_date}{m.description ? ` · ${m.description}` : ""}</p>
        {m.kind === "repayment" && !reversed.has(m.id) && <button type="button" className="btn btn-ghost mt-1 text-xs" disabled={busy || Boolean(pending)}
          onClick={() => { setReversal(m); setDate(todayInTimeZone()); setDescription(""); }}>Anular devolução</button>}
      </li>)}
    </ul>
  </section>;
}
