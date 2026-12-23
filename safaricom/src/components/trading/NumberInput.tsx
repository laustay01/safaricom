import { useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export interface NumberDraftOptions {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  integer?: boolean;
}

/**
 * Lets the user wipe the field completely (empty string) and type their own
 * stake / contract count / ticks. Nothing is clamped or auto-filled while
 * typing — the value is only normalised when the field loses focus.
 */
export function useNumberDraft({ value, onChange, min, max, integer }: NumberDraftOptions) {
  const [draft, setDraft] = useState<string>(String(value));
  const focused = useRef(false);

  useEffect(() => {
    if (!focused.current) setDraft(String(value));
  }, [value]);

  const commit = (raw: string) => {
    if (raw.trim() === "") return;
    let v = Number(raw);
    if (!Number.isFinite(v)) return;
    if (integer) v = Math.round(v);
    if (min != null) v = Math.max(min, v);
    if (max != null) v = Math.min(max, v);
    onChange(v);
    setDraft(String(v));
  };

  return {
    value: draft,
    onFocus: (e: React.FocusEvent<HTMLInputElement>) => {
      focused.current = true;
      e.currentTarget.select();
    },
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      const raw = e.target.value;
      setDraft(raw);
      if (raw.trim() === "") return; // allow a fully empty field
      const v = Number(raw);
      if (!Number.isFinite(v)) return;
      // Push through live only when already within bounds, so typing is free.
      if ((min == null || v >= min) && (max == null || v <= max)) {
        onChange(integer ? Math.round(v) : v);
      }
    },
    onBlur: (e: React.FocusEvent<HTMLInputElement>) => {
      focused.current = false;
      const raw = e.target.value;
      if (raw.trim() === "") {
        setDraft(String(value));
        return;
      }
      commit(raw);
    },
  };
}

interface NumberInputProps extends NumberDraftOptions {
  id?: string;
  step?: number;
  disabled?: boolean;
  className?: string;
  placeholder?: string;
}

export function NumberInput({
  id,
  step,
  disabled,
  className,
  placeholder,
  ...opts
}: NumberInputProps) {
  const bind = useNumberDraft(opts);
  return (
    <Input
      id={id}
      type="number"
      inputMode="decimal"
      step={step ?? 1}
      min={opts.min}
      max={opts.max}
      disabled={disabled}
      placeholder={placeholder}
      className={cn("font-mono", className)}
      {...bind}
    />
  );
}