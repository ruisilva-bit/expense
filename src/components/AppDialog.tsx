"use client";

import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { lockBodyScroll } from "@/lib/body-scroll-lock";
import { nextFocusIndex } from "@/lib/focus-trap";

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

type AppDialogProps = {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
  maxWidthClassName?: string;
};

export function AppDialog({
  open,
  title,
  subtitle,
  onClose,
  children,
  maxWidthClassName = "max-w-lg",
}: AppDialogProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (!open) return;

    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const getFocusable = () =>
      Array.from(panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) ?? []).filter(
        (element) => !element.hasAttribute("disabled") && element.getAttribute("aria-hidden") !== "true"
      );

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;
      const focusable = getFocusable();
      const active = document.activeElement;
      if (!(active instanceof HTMLElement) || !panel.contains(active) || focusable.length === 0) {
        event.preventDefault();
        (focusable[0] ?? panel).focus();
        return;
      }
      const current = focusable.indexOf(active);
      const next = nextFocusIndex(current, focusable.length, event.shiftKey);
      // Only intervene at the edges; let the browser move focus otherwise.
      const atEdge = event.shiftKey ? current <= 0 : current === focusable.length - 1;
      if (atEdge || current < 0) {
        event.preventDefault();
        focusable[next]?.focus();
      }
    };

    const releaseLock = lockBodyScroll();
    window.addEventListener("keydown", onKeyDown);

    // Initial focus: first focusable element of the body, falling back to the panel itself.
    const frame = window.requestAnimationFrame(() => {
      const panel = panelRef.current;
      if (!panel || panel.contains(document.activeElement)) return;
      const bodyTarget = panel.querySelector<HTMLElement>(`.dialog-body ${FOCUSABLE_SELECTOR.split(", ").join(", .dialog-body ")}`);
      (bodyTarget ?? getFocusable()[0] ?? panel).focus();
    });

    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKeyDown);
      releaseLock();
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, [open]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="dialog-scrim fixed inset-0 z-[70] flex items-end justify-center p-0 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={panelRef}
        tabIndex={-1}
        className={`dialog-panel w-full outline-none ${maxWidthClassName}`}
      >
        <header className="dialog-header flex items-start justify-between gap-3 border-b px-4 py-3 sm:px-5">
          <div className="min-w-0">
            {subtitle && <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{subtitle}</p>}
            <h3 id={titleId} className="text-xl">{title}</h3>
          </div>
          <button type="button" className="btn btn-ghost flex-none px-3 py-1.5 text-sm" onClick={onClose}>
            Fechar
          </button>
        </header>
        <div className="dialog-body max-h-[78vh] space-y-4 overflow-y-auto overscroll-contain p-4 supports-[height:100dvh]:max-h-[78dvh] sm:p-5">{children}</div>
      </section>
    </div>,
    document.body
  );
}

type ConfirmDialogProps = {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  onClose: () => void;
  onConfirm: () => void;
};

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = "Confirmar",
  cancelLabel = "Cancelar",
  destructive = false,
  onClose,
  onConfirm,
}: ConfirmDialogProps) {
  return (
    <AppDialog open={open} onClose={onClose} title={title} maxWidthClassName="max-w-md">
      <p className="text-sm text-slate-600">{description}</p>
      <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:gap-3">
        <button type="button" className="btn btn-ghost border border-slate-200" onClick={onClose}>
          {cancelLabel}
        </button>
        <button
          type="button"
          className={`btn ${destructive ? "btn-danger" : "btn-primary"}`}
          onClick={onConfirm}
        >
          {confirmLabel}
        </button>
      </div>
    </AppDialog>
  );
}
