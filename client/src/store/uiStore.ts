import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";

/**
 * Small, purely-local UI preferences (never sent to the server).
 *
 * - `showTooltips` lets touch users (or anyone who finds the tooltips noisy)
 *   switch every tooltip off in one place. Tooltip.tsx reads it directly.
 * - `reduceMotion` forces the CSS "no animation" path on top of the OS-level
 *   `prefers-reduced-motion` media query.
 */
interface UiStore {
  showTooltips: boolean;
  reduceMotion: boolean;
  setShowTooltips: (v: boolean) => void;
  setReduceMotion: (v: boolean) => void;
}

export const useUiStore = create<UiStore>()(
  persist(
    (set) => ({
      showTooltips: true,
      reduceMotion: false,
      setShowTooltips: (showTooltips) => set({ showTooltips }),
      setReduceMotion: (reduceMotion) => set({ reduceMotion }),
    }),
    {
      name: "remotion-editor-ui",
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({
        showTooltips: s.showTooltips,
        reduceMotion: s.reduceMotion,
      }),
    },
  ),
);

/** Apply the reduce-motion preference to <html> for the CSS override. */
export function applyReduceMotion(reduce: boolean) {
  if (typeof document === "undefined") return;
  if (reduce) document.documentElement.dataset.reduceMotion = "true";
  else delete document.documentElement.dataset.reduceMotion;
}
