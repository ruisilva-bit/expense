"use client";

import { useId, useMemo, useState } from "react";
import { AppDialog } from "@/components/AppDialog";
import { PrettySelect } from "@/components/PrettySelect";
import { fetchClientJson, getClientAuthHeaders } from "@/lib/client-fetch";
import { parseCsv, type ParsedCsv } from "@/lib/csv";
import {
  buildImportCandidates,
  guessImportDateFormat,
  guessImportDecimal,
  guessImportMapping,
  IMPORT_PREVIEW_ROWS,
  MAX_IMPORT_ROWS,
  type ImportCandidate,
  type ImportCategory,
  type ImportDateFormat,
  type ImportDecimal,
  type ImportMapping,
} from "@/lib/csv-import";
import { formatEur } from "@/lib/format";

type Step = "upload" | "map" | "preview" | "done";
type Failure = { row: number; reason: string };
type PreviewResponse = { rows: Array<{ row: number; duplicate: boolean }>; failed: Failure[] };
type ImportResponse = { created: number; skipped: number; failed: Failure[] };

type Props = {
  open: boolean;
  onClose: () => void;
  familyId: string;
  accounts: Array<{ id: string; name: string }>;
  categories: ImportCategory[];
  defaultAccountId?: string;
  onImported: () => void;
};

const TYPE_LABEL = { income: "Receita", expense: "Despesa" } as const;

/** T605: CSV import — account + file → column mapping → preview (duplicates unticked) → summary. */
export function CsvImportDialog({ open, onClose, familyId, accounts, categories, defaultAccountId, onImported }: Props) {
  const ids = {
    account: useId(),
    file: useId(),
    date: useId(),
    description: useId(),
    amount: useId(),
    type: useId(),
    category: useId(),
    dateFormat: useId(),
    decimal: useId(),
  };
  const [step, setStep] = useState<Step>("upload");
  const [accountId, setAccountId] = useState(defaultAccountId ?? "");
  const [fileName, setFileName] = useState("");
  const [parsed, setParsed] = useState<ParsedCsv | null>(null);
  const [mapping, setMapping] = useState<ImportMapping>({ date: -1, description: -1, amount: -1, type: null, category: null });
  const [dateFormat, setDateFormat] = useState<ImportDateFormat>("dmy");
  const [decimal, setDecimal] = useState<ImportDecimal>("comma");
  const [candidates, setCandidates] = useState<ImportCandidate[]>([]);
  const [duplicates, setDuplicates] = useState<Set<number>>(new Set());
  const [serverFailures, setServerFailures] = useState<Map<number, string>>(new Map());
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [summary, setSummary] = useState<ImportResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setStep("upload");
    setFileName("");
    setParsed(null);
    setCandidates([]);
    setDuplicates(new Set());
    setServerFailures(new Map());
    setSelected(new Set());
    setSummary(null);
    setError(null);
  };
  const close = () => {
    if (busy) return;
    reset();
    onClose();
  };

  const accountOptions = useMemo(() => accounts.map((account) => ({ value: account.id, label: account.name })), [accounts]);
  const columnOptions = useMemo(
    () => (parsed?.headers ?? []).map((header, index) => ({ value: String(index), label: header || `Coluna ${index + 1}` })),
    [parsed]
  );
  const optionalColumnOptions = useMemo(() => [{ value: "", label: "Não usar" }, ...columnOptions], [columnOptions]);

  const rowErrors = (candidate: ImportCandidate) => {
    const server = serverFailures.get(candidate.row);
    return server ? [...candidate.errors, server] : candidate.errors;
  };
  const importable = candidates.filter((candidate) => rowErrors(candidate).length === 0);
  const withProblems = candidates.filter((candidate) => rowErrors(candidate).length > 0);
  const previewRows = candidates.filter(
    (candidate, index) =>
      index < IMPORT_PREVIEW_ROWS || rowErrors(candidate).length > 0 || candidate.warnings.length > 0 || duplicates.has(candidate.row)
  );
  const selectedCount = importable.filter((candidate) => selected.has(candidate.row)).length;

  const toPayloadRow = (candidate: ImportCandidate, skip: boolean) => ({
    row: candidate.row,
    date: candidate.date,
    description: candidate.description,
    amount: candidate.amount,
    type: candidate.type,
    category_id: candidate.category_id,
    skip,
  });

  const post = async <T,>(body: Record<string, unknown>) => {
    const headers = await getClientAuthHeaders();
    return fetchClientJson<T>("/api/transactions/import", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  };

  const onFile = async (file: File | undefined) => {
    setError(null);
    if (!file) return;
    try {
      const result = parseCsv(await file.text());
      if (!result.headers.length || !result.rows.length) {
        setError("O ficheiro não tem linhas de dados (a primeira linha tem de ser o cabeçalho).");
        return;
      }
      if (result.rows.length > MAX_IMPORT_ROWS) {
        setError(`O ficheiro tem ${result.rows.length} linhas; o máximo são ${MAX_IMPORT_ROWS} por importação.`);
        return;
      }
      const guessed = guessImportMapping(result.headers);
      setParsed(result);
      setFileName(file.name);
      setMapping(guessed);
      if (guessed.date >= 0) setDateFormat(guessImportDateFormat(result.rows, guessed.date));
      if (guessed.amount >= 0) setDecimal(guessImportDecimal(result.rows, guessed.amount));
      setStep("map");
    } catch {
      setError("Não foi possível ler o ficheiro.");
    }
  };

  const preview = async () => {
    if (!parsed) return;
    if (mapping.date < 0 || mapping.description < 0 || mapping.amount < 0) {
      setError("Indique as colunas de data, descrição e montante.");
      return;
    }
    setError(null);
    const built = buildImportCandidates(parsed.rows, mapping, { dateFormat, decimal, categories });
    const valid = built.filter((candidate) => candidate.errors.length === 0);
    setBusy(true);
    try {
      const response = valid.length
        ? await post<PreviewResponse>({
            familyId,
            bank_account_id: accountId,
            dryRun: true,
            rows: valid.map((candidate) => toPayloadRow(candidate, false)),
          })
        : { rows: [], failed: [] };
      const duplicateRows = new Set(response.rows.filter((row) => row.duplicate).map((row) => row.row));
      const failures = new Map(response.failed.map((failure) => [failure.row, failure.reason]));
      setCandidates(built);
      setDuplicates(duplicateRows);
      setServerFailures(failures);
      // Duplicates are unticked by default; rows with errors cannot be ticked.
      setSelected(new Set(valid.filter((c) => !duplicateRows.has(c.row) && !failures.has(c.row)).map((c) => c.row)));
      setStep("preview");
    } catch (previewError) {
      setError(previewError instanceof Error ? previewError.message : "Não foi possível pré-visualizar a importação.");
    } finally {
      setBusy(false);
    }
  };

  const runImport = async () => {
    if (!importable.length) return;
    setBusy(true);
    setError(null);
    try {
      const result = await post<ImportResponse>({
        familyId,
        bank_account_id: accountId,
        rows: importable.map((candidate) => toPayloadRow(candidate, !selected.has(candidate.row))),
      });
      setSummary({ ...result, failed: [...withProblems.map((c) => ({ row: c.row, reason: rowErrors(c).join(" ") })), ...result.failed] });
      setStep("done");
      onImported();
    } catch (importError) {
      setError(importError instanceof Error ? importError.message : "Não foi possível importar.");
    } finally {
      setBusy(false);
    }
  };

  const toggle = (row: number) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(row)) next.delete(row);
      else next.add(row);
      return next;
    });

  const columnSelect = (key: keyof ImportMapping, label: string, required: boolean) => {
    const value = mapping[key];
    return (
      <div className="space-y-1">
        <span id={ids[key]} className="text-xs font-medium text-slate-600">
          {label}
          {required ? "" : " (opcional)"}
        </span>
        <PrettySelect
          aria-labelledby={ids[key]}
          value={value === null || value < 0 ? "" : String(value)}
          onChange={(next) => setMapping((current) => ({ ...current, [key]: next === "" ? (required ? -1 : null) : Number(next) }))}
          options={required ? columnOptions : optionalColumnOptions}
          placeholder="Escolha uma coluna"
        />
      </div>
    );
  };

  return (
    <AppDialog open={open} onClose={close} title="Importar CSV" subtitle="Movimentos" maxWidthClassName="max-w-3xl">
      {error && (
        <div className="status-banner status-banner-error" role="alert">
          {error}
        </div>
      )}

      {step === "upload" && (
        <div className="space-y-3">
          <p className="text-sm text-slate-600">
            Escolha a conta de destino e um ficheiro CSV (separador «;» ou «,», até {MAX_IMPORT_ROWS} linhas). A primeira
            linha tem de ser o cabeçalho. As transferências não são importadas.
          </p>
          <div className="space-y-1">
            <span id={ids.account} className="text-xs font-medium text-slate-600">
              Conta de destino
            </span>
            <PrettySelect
              aria-labelledby={ids.account}
              value={accountId}
              onChange={setAccountId}
              options={accountOptions}
              placeholder="Selecione uma conta"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor={ids.file} className="text-xs font-medium text-slate-600">
              Ficheiro CSV
            </label>
            <input
              id={ids.file}
              type="file"
              accept=".csv,text/csv"
              className="input"
              disabled={!accountId}
              onChange={(event) => void onFile(event.target.files?.[0])}
            />
            {!accountId && <p className="text-xs text-slate-500">Selecione primeiro a conta de destino.</p>}
          </div>
        </div>
      )}

      {step === "map" && parsed && (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">
            {fileName}: {parsed.rows.length} {parsed.rows.length === 1 ? "linha" : "linhas"}. Associe as colunas do ficheiro.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {columnSelect("date", "Data", true)}
            {columnSelect("description", "Descrição", true)}
            {columnSelect("amount", "Montante", true)}
            {columnSelect("type", "Tipo", false)}
            {columnSelect("category", "Categoria", false)}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <span id={ids.dateFormat} className="text-xs font-medium text-slate-600">
                Formato da data
              </span>
              <PrettySelect
                aria-labelledby={ids.dateFormat}
                value={dateFormat}
                onChange={(next) => setDateFormat(next as ImportDateFormat)}
                options={[
                  { value: "dmy", label: "DD/MM/AAAA" },
                  { value: "iso", label: "AAAA-MM-DD" },
                ]}
                placeholder="Formato"
              />
            </div>
            <div className="space-y-1">
              <span id={ids.decimal} className="text-xs font-medium text-slate-600">
                Separador decimal do montante
              </span>
              <PrettySelect
                aria-labelledby={ids.decimal}
                value={decimal}
                onChange={(next) => setDecimal(next as ImportDecimal)}
                options={[
                  { value: "comma", label: "Vírgula (1.234,56)" },
                  { value: "dot", label: "Ponto (1,234.56)" },
                ]}
                placeholder="Separador"
              />
            </div>
          </div>
          <p className="text-xs text-slate-500">
            Sem coluna de tipo, os montantes negativos são despesas e os positivos receitas. As categorias são associadas
            pelo nome; as que não existirem ficam por preencher.
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="btn btn-ghost" onClick={reset} disabled={busy}>
              Outro ficheiro
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void preview()} disabled={busy}>
              {busy ? "A verificar…" : "Pré-visualizar"}
            </button>
          </div>
        </div>
      )}

      {step === "preview" && (
        <div className="space-y-3">
          <p className="text-sm text-slate-600" aria-live="polite">
            {importable.length} {importable.length === 1 ? "linha válida" : "linhas válidas"}, {duplicates.size}{" "}
            {duplicates.size === 1 ? "possível duplicado" : "possíveis duplicados"} (desmarcados), {withProblems.length} com
            erros. São mostradas as primeiras {IMPORT_PREVIEW_ROWS} linhas e todas as que têm avisos.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Pré-visualização da importação</caption>
              <thead>
                <tr className="text-xs uppercase tracking-wide text-slate-500">
                  <th scope="col" className="p-2">Importar</th>
                  <th scope="col" className="p-2">Linha</th>
                  <th scope="col" className="p-2">Data</th>
                  <th scope="col" className="p-2">Descrição</th>
                  <th scope="col" className="p-2 text-right">Montante</th>
                  <th scope="col" className="p-2">Tipo</th>
                  <th scope="col" className="p-2">Estado</th>
                </tr>
              </thead>
              <tbody>
                {previewRows.map((candidate) => {
                  const errors = rowErrors(candidate);
                  const isDuplicate = duplicates.has(candidate.row);
                  return (
                    <tr key={candidate.row} className="border-t align-top">
                      <td className="p-2">
                        <input
                          type="checkbox"
                          aria-label={`Importar a linha ${candidate.row}`}
                          checked={selected.has(candidate.row)}
                          disabled={errors.length > 0 || busy}
                          onChange={() => toggle(candidate.row)}
                        />
                      </td>
                      <td className="p-2">{candidate.row}</td>
                      <td className="p-2 whitespace-nowrap">{candidate.date ?? "—"}</td>
                      <td className="p-2">{candidate.description ?? "—"}</td>
                      <td className="p-2 text-right whitespace-nowrap">
                        {candidate.amount === null ? "—" : formatEur(candidate.amount)}
                      </td>
                      <td className="p-2">{candidate.type ? TYPE_LABEL[candidate.type] : "—"}</td>
                      <td className="p-2 text-xs">
                        {errors.length > 0 && <p className="text-rose-600">{errors.join(" ")}</p>}
                        {isDuplicate && <p className="text-amber-600">Possível duplicado.</p>}
                        {candidate.warnings.map((warning) => (
                          <p key={warning} className="text-slate-500">
                            {warning}
                          </p>
                        ))}
                        {!errors.length && !isDuplicate && !candidate.warnings.length && "OK"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="btn btn-ghost" onClick={() => setStep("map")} disabled={busy}>
              Voltar
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void runImport()}
              disabled={busy || selectedCount === 0}
            >
              {busy ? "A importar…" : `Importar ${selectedCount} ${selectedCount === 1 ? "movimento" : "movimentos"}`}
            </button>
          </div>
        </div>
      )}

      {step === "done" && summary && (
        <div className="space-y-3" aria-live="polite">
          <p className="text-sm">
            Criados: <strong>{summary.created}</strong> · Ignorados: <strong>{summary.skipped}</strong> · Com erro:{" "}
            <strong>{summary.failed.length}</strong>
          </p>
          {summary.failed.length > 0 && (
            <ul className="space-y-1 text-sm">
              {summary.failed.map((failure) => (
                <li key={`${failure.row}-${failure.reason}`}>
                  Linha {failure.row}: {failure.reason}
                </li>
              ))}
            </ul>
          )}
          <div className="flex justify-end">
            <button type="button" className="btn btn-primary" onClick={close}>
              Concluir
            </button>
          </div>
        </div>
      )}
    </AppDialog>
  );
}
