import type { ReactNode } from "react";

export interface SummaryRow {
  label: string;
  value: string;
}

/** `footer` sits under the rows, inside the same ruled block. */
export function OrderSummary({
  rows,
  footer = null,
}: {
  rows: SummaryRow[] | null;
  footer?: ReactNode;
}) {
  if (!rows) {
    return <p className="text-faint text-[12px]">Enter an amount to see your order.</p>;
  }

  const list = (
    <dl
      className={`flex flex-col gap-1.5 text-[13px] ${footer ? "" : "border-line-subtle border-t pt-3"}`}
    >
      {rows.map((row) => (
        <div key={row.label} className="flex justify-between gap-3">
          <dt className="text-faint">{row.label}</dt>
          <dd className="tnum text-ink text-right">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
  if (!footer) return list;
  return (
    <div className="border-line-subtle flex flex-col gap-2 border-t pt-3">
      {list}
      {footer}
    </div>
  );
}
