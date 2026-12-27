"use client";

import { createContext, useContext, type ReactNode } from "react";
import { MOVING_PAUSED, type ExchangeLayout } from "@/lib/rollup/layout";

const LayoutContext = createContext<ExchangeLayout>("unknown");

/** Carries the exchange's layout, as last read, to every control that sends. */
export function ExchangeLayoutProvider({
  layout,
  children,
}: {
  layout: ExchangeLayout;
  children: ReactNode;
}) {
  return <LayoutContext.Provider value={layout}>{children}</LayoutContext.Provider>;
}

/** True while trading is paused for an upgrade: every control that would send is off, and reading stays live. */
export function useUpgradePaused(): boolean {
  return useContext(LayoutContext) === "moving";
}

/** True while the exchange runs the next layout, whose own trading rules then apply. */
export function useNextLayout(): boolean {
  return useContext(LayoutContext) === "next";
}

/** The one line a panel shows while its controls are off for the upgrade; nothing otherwise. */
export function UpgradePausedLine({ className = "" }: { className?: string }) {
  if (!useUpgradePaused()) return null;
  return (
    <p role="status" className={`text-warning text-[12px] ${className}`}>
      {MOVING_PAUSED}
    </p>
  );
}
