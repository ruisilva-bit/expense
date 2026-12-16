"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { menuPlacement, nextIndex, typeaheadIndex, type ListboxNavKey, type MenuPlacement } from "@/lib/listbox";

const MENU_MAX_HEIGHT = 256;
const OPTION_ESTIMATED_HEIGHT = 40;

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
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [placement, setPlacement] = useState<MenuPlacement | null>(null);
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

  // The list is rendered in a portal on <body> (fixed position) so that no card's
  // stacking context or overflow can cover or clip it.
  const updatePlacement = useCallback(() => {
    const button = buttonRef.current;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const preferred = Math.min(MENU_MAX_HEIGHT, Math.max(1, options.length) * OPTION_ESTIMATED_HEIGHT + 8);
    setPlacement(menuPlacement({ top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width }, window.innerHeight, preferred));
  }, [options.length]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePlacement();
    // Capture so that scrolling any ancestor (page, dialog body) repositions the list;
    // scrolling inside the list itself does not move the trigger.
    const onScroll = (event: Event) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      updatePlacement();
    };
    window.addEventListener("resize", updatePlacement);
    window.addEventListener("scroll", onScroll, true);
    // Close once the trigger leaves the visible area (page or a scrolling dialog body clips it),
    // so the list never floats detached from its field.
    let observer: IntersectionObserver | null = null;
    if (buttonRef.current && typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => !entry.isIntersecting)) setOpen(false);
      });
      observer.observe(buttonRef.current);
    }
    return () => {
      window.removeEventListener("resize", updatePlacement);
      window.removeEventListener("scroll", onScroll, true);
      observer?.disconnect();
    };
  }, [open, updatePlacement]);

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

  const menuReady = placement !== null;
  useEffect(() => {
    if (!open || !menuReady || activeIndex < 0) return;
    const element = listRef.current?.children[activeIndex];
    if (element instanceof HTMLElement && typeof element.scrollIntoView === "function") {
      element.scrollIntoView({ block: "nearest" });
    }
  }, [open, menuReady, activeIndex]);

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
      const target = event.target as Node;
      if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) {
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
          const next = event.relatedTarget as Node | null;
          if (open && !rootRef.current?.contains(next) && !menuRef.current?.contains(next)) setOpen(false);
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

      {open && placement && typeof document !== "undefined" && createPortal(
        <div
          ref={menuRef}
          className="select-menu fixed z-[90]"
          data-placement={placement.placement}
          // Clicking the list padding or its scrollbar must not blur the trigger (which closes the list).
          onMouseDown={(event) => event.preventDefault()}
          style={{
            left: placement.left,
            width: placement.width,
            ...(placement.placement === "below" ? { top: placement.top } : { bottom: placement.bottom }),
          }}
        >
          <ul
            ref={listRef}
            id={listboxId}
            role="listbox"
            aria-labelledby={ariaLabelledBy}
            aria-label={ariaLabelledBy ? undefined : ariaLabel ?? placeholder}
            className="overflow-y-auto py-1"
            style={{ maxHeight: placement.maxHeight }}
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
        </div>,
        document.body
      )}
    </div>
  );
}
