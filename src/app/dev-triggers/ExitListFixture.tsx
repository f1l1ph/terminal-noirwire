"use client";

import { useRef, useState } from "react";
import { MaxLossLine } from "@/components/TicketExits";
import { TicketExitList } from "@/components/TicketExitList";
import {
  addExitRow,
  ladderRows,
  ticketExitListView,
  type ExitCapability,
  type ExitRow,
} from "@/lib/trading/exitList";

export type ExitListScenario = "single" | "ladder" | "eight" | "refused" | "narrow";

export const EXIT_LIST_SCENARIOS: readonly ExitListScenario[] = [
  "single",
  "ladder",
  "eight",
  "refused",
  "narrow",
];

const ENTRY = "150.00";
const SIZE = "3";
const TICK = "0.01";
const LOT = "0.001";
const PRICE_DECIMALS = 2;
const WIDE: ExitCapability = { takeProfits: 6, stopLosses: 2 };
const SINGLE_PAIR_LIST: ExitCapability = { takeProfits: 2, stopLosses: 2 };

const priced = (id: string, kind: ExitRow["kind"], price: string, amount?: string): ExitRow => ({
  id,
  kind,
  input: { source: "price", text: price },
  size: amount === undefined ? { mode: "whole" } : { mode: "amount", text: amount },
});

function startingRows(scenario: ExitListScenario): ExitRow[] {
  switch (scenario) {
    case "single":
      return [priced("tp1", "takeProfit", "165.00"), priced("sl1", "stopLoss", "140.00")];
    case "ladder":
      return (
        ladderRows({
          from: "160",
          to: "180",
          steps: 3,
          size: SIZE,
          lot: LOT,
          long: true,
          tick: TICK,
          priceDecimals: PRICE_DECIMALS,
          idFor: (index) => `ladder${index}`,
        }) ?? []
      );
    case "eight":
      return [
        priced("tp1", "takeProfit", "155.00", "0.500"),
        priced("tp2", "takeProfit", "160.00", "0.500"),
        priced("tp3", "takeProfit", "165.00", "0.500"),
        priced("tp4", "takeProfit", "170.00", "0.500"),
        priced("tp5", "takeProfit", "175.00", "0.500"),
        priced("tp6", "takeProfit", "180.00", "0.500"),
        priced("sl1", "stopLoss", "145.00", "1.500"),
        priced("sl2", "stopLoss", "140.00"),
      ];
    case "refused":
      return [
        priced("tp1", "takeProfit", "160.00", "1"),
        priced("tp2", "takeProfit", "160.00", "1"),
        priced("tp3", "takeProfit", "140.00", "1"),
        priced("sl1", "stopLoss", "140.00"),
      ];
    case "narrow":
      return [
        priced("tp1", "takeProfit", "160.00", "1.500"),
        priced("tp2", "takeProfit", "170.00", "1.500"),
        priced("sl1", "stopLoss", "140.00"),
      ];
  }
}

/** A development-only ticket section with the list of exits switched on, so each state can be looked at, including at the narrowest width. */
export function ExitListFixture({ scenario }: { scenario: ExitListScenario }) {
  const [rows, setRows] = useState<ExitRow[]>(() => startingRows(scenario));
  const [open, setOpen] = useState(true);
  const nextId = useRef(0);
  const capability = scenario === "single" ? SINGLE_PAIR_LIST : WIDE;
  const newId = () => `added${++nextId.current}`;
  const view = ticketExitListView({
    rows,
    long: true,
    entry: ENTRY,
    size: SIZE,
    tick: TICK,
    lot: LOT,
    priceDecimals: PRICE_DECIMALS,
    capability,
  });
  const width = scenario === "narrow" ? "w-[280px]" : "w-[360px]";
  return (
    <main className="flex min-h-dvh justify-center p-4">
      <div className={`bg-surface ${width} flex flex-col gap-2 p-2`}>
        <p className="text-dim text-[12px]">{`Entry ${ENTRY}, long ${SIZE}, scenario: ${scenario}`}</p>
        <TicketExitList
          open={open}
          onToggle={() => setOpen((value) => !value)}
          rows={rows}
          view={view}
          capability={capability}
          quoteUnit="USDC"
          onPrice={(id, source, text) =>
            setRows((all) =>
              all.map((row) => (row.id === id ? { ...row, input: { source, text } } : row)),
            )
          }
          onSize={(id, size) =>
            setRows((all) => all.map((row) => (row.id === id ? { ...row, size } : row)))
          }
          onRemove={(id) => setRows((all) => all.filter((row) => row.id !== id))}
          onAdd={(kind) => setRows((all) => addExitRow(all, kind, capability, newId()))}
          onLadder={(from, to, steps) => {
            const kept = rows.filter((row) => row.kind !== "takeProfit");
            const ladder = ladderRows({
              from,
              to,
              steps,
              size: SIZE,
              lot: LOT,
              long: true,
              tick: TICK,
              priceDecimals: PRICE_DECIMALS,
              idFor: newId,
            });
            if (!ladder || ladder.length + kept.length > 8) return false;
            setRows([...ladder, ...kept]);
            return true;
          }}
        />
        {view.maxLoss && <MaxLossLine maxLoss={view.maxLoss} quoteUnit="USDC" />}
      </div>
    </main>
  );
}
