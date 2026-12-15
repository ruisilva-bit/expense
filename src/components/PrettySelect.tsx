"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { nextIndex, typeaheadIndex, type ListboxNavKey } from "@/lib/listbox";

export type PrettySelectOption = {
  value: string;
  label: string;
  color?: string | null;
  hint?: string;
};

type Props = {
  value: string;
  onChange: (value: string) => void;
  options: PrettySelectOption[];
  placeholder: string;
  disabled?: boolean;
  className?: string;
  id?: string;
  "aria-labelledby"?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
};

export function PrettySelect({
  value,
  onChange,
  options,
  placeholder,
  disabled = false,
  className = "",
  id,
  "aria-labelledby": ariaLabelledBy,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
}: Props) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const typeaheadRef = useRef<{ buffer: string; timer: ReturnType<typeof setTimeout> | null }>({ buffer: "", timer: null });
  const baseId = useId();
  const listboxId = `${baseId}-listbox`;
  const optionId = (index: number) => `${baseId}-option-${index}`;

  const selected = useMemo(() => options.find((option) => option.value === value) ?? null, [options, value]);

  const selectedIndex = useMemo(() => options.findIndex((option) => option.value === value), [options, value]);

  const openList = () => {
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : options.length > 0 ? 0 : -1);
    setOpen(true);
  };

  const closeList = (restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) buttonRef.current?.focus();
  };

  const choose = (index: number) => {
    const option = options[index];
    if (!option) return;
    onChange(option.value);
    closeList(true);
  };

  useEffect(() => {
    const typeahead = typeaheadRef.current;
    return () => {
      if (typeahead.timer) clearTimeout(typeahead.timer);
    };
  }, []);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const element = listRef.current?.children[activeIndex];
    if (element instanceof HTMLElement && typeof element.scrollIntoView === "function") {
      element.scrollIntoView({ block: "nearest" });
    }
  }, [open, activeIndex]);

  const runTypeahead = (char: string) => {
    const state = typeaheadRef.current;
    if (state.timer) clearTimeout(state.timer);
    state.buffer += char;
    state.timer = setTimeout(() => {
      state.buffer = "";
      state.timer = null;
    }, 500);
    const index = typeaheadIndex(
      options.map((option) => option.label),
      state.buffer,
      open ? activeIndex : selectedIndex
    );
    if (index < 0) return;
    if (open) {
      setActiveIndex(index);
    } else {
      onChange(options[index].value);
    }
  };

  const onButtonKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled || event.altKey || event.ctrlKey || event.metaKey) return;
    const { key } = event;

    if (key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End") {
      event.preventDefault();
      if (!open) {
        openList();
        if (key === "Home") setActiveIndex(nextIndex(-1, options.length, "Home"));
        if (key === "End") setActiveIndex(nextIndex(-1, options.length, "End"));
        return;
      }
      setActiveIndex((current) => nextIndex(current, options.length, key as ListboxNavKey));
      return;
    }
    if (key === "Enter" || key === " ") {
      // A pending typeahead buffer lets Space be part of the search term.
      if (key === " " && typeaheadRef.current.buffer) {
        event.preventDefault();
        runTypeahead(" ");
        return;
      }
      event.preventDefault();
      if (!open) openList();
      else if (activeIndex >= 0) choose(activeIndex);
      else closeList(true);
      return;
    }
    if (key === "Escape") {
      if (open) {
        // Do not let Escape reach a surrounding dialog while the list is open.
        event.preventDefault();
        event.stopPropagation();
        closeList(true);
      }
      return;
    }
    if (key === "Tab") {
      if (open) setOpen(false);
      return;
    }
    if (key.length === 1) {
      event.preventDefault();
      runTypeahead(key);
    }
  };

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    window.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <button
        ref={buttonRef}
        type="button"
        id={id}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={open && activeIndex >= 0 ? optionId(activeIndex) : undefined}
        aria-labelledby={ariaLabelledBy}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        disabled={disabled}
        className="input flex h-10 items-center justify-between gap-3 text-left disabled:cursor-not-allowed disabled:bg-slate-100"
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={onButtonKeyDown}
        onBlur={(event) => {
          if (open && !rootRef.current?.contains(event.relatedTarget as Node | null)) setOpen(false);
        }}
      >
        <span className="min-w-0 truncate text-sm">
          {selected ? (
            <span className="inline-flex items-center gap-2">
              {selected.color && (
                <span
                  className="inline-block h-2.5 w-2.5 flex-none rounded-full"
                  style={{ backgroundColor: selected.color }}
                  aria-hidden="true"
                />
              )}
              <span className="truncate">{selected.label}</span>
            </span>
          ) : (
            <span className="text-slate-500">{placeholder}</span>
          )}
        </span>
        <span aria-hidden="true" className={`text-xs text-slate-500 transition-transform ${open ? "rotate-180" : ""}`}>▼</span>
      </button>

      {open && (
        <div className="select-menu absolute z-40 mt-1 w-full">
          <ul
            ref={listRef}
            id={listboxId}
            role="listbox"
            aria-labelledby={ariaLabelledBy}
            aria-label={ariaLabelledBy ? undefined : ariaLabel ?? placeholder}
            className="max-h-64 overflow-y-auto py-1"
          >
            {options.map((option, index) => {
              const isSelected = option.value === value;
              return (
                <li
                  key={option.value}
                  id={optionId(index)}
                  role="option"
                  aria-selected={isSelected}
                  className="select-option flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-sm"
                  data-active={isSelected}
                  data-focused={index === activeIndex}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={(event) => {
                    // Prevent an enclosing <label> from re-activating the button after selection.
                    event.preventDefault();
                    choose(index);
                  }}
                >
                  {option.color && (
                    <span
                      className="inline-block h-2.5 w-2.5 flex-none rounded-full"
                      style={{ backgroundColor: option.color }}
                      aria-hidden="true"
                    />
                  )}
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  {option.hint && <span className="text-xs text-slate-400">{option.hint}</span>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
