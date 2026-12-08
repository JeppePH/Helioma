import { useCallback, useRef, useState } from "react";

/**
 * A value with undo and redo. `set(next, mergeKey)` records a step; consecutive sets with the
 * same mergeKey (e.g. one drag) become one step.
 */
export function useHistory<T>(initial: T) {
  const [state, setState] = useState<{ past: T[]; present: T; future: T[] }>({ past: [], present: initial, future: [] });
  const lastKey = useRef<string | null>(null);

  const set = useCallback((next: T | ((prev: T) => T), mergeKey?: string) => {
    setState((s) => {
      const value = typeof next === "function" ? (next as (prev: T) => T)(s.present) : next;
      if (value === s.present) return s;
      const merge = mergeKey !== undefined && mergeKey === lastKey.current;
      lastKey.current = mergeKey ?? null;
      return { past: merge ? s.past : [...s.past.slice(-99), s.present], present: value, future: [] };
    });
  }, []);

  /** Replace the value without recording a step (loading, saving). */
  const reset = useCallback((value: T) => {
    lastKey.current = null;
    setState({ past: [], present: value, future: [] });
  }, []);

  const undo = useCallback(() => {
    lastKey.current = null;
    setState((s) =>
      s.past.length === 0 ? s : { past: s.past.slice(0, -1), present: s.past[s.past.length - 1], future: [s.present, ...s.future] },
    );
  }, []);

  const redo = useCallback(() => {
    lastKey.current = null;
    setState((s) => (s.future.length === 0 ? s : { past: [...s.past, s.present], present: s.future[0], future: s.future.slice(1) }));
  }, []);

  return { value: state.present, set, reset, undo, redo, canUndo: state.past.length > 0, canRedo: state.future.length > 0 };
}
