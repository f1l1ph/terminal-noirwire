import { panelColumnGround } from "@/components/ui/styles";
import { MOVING_NOTICE, type ExchangeLayout } from "@/lib/rollup/layout";

/** The line shown above the workspace while the exchange is paused for an upgrade; nothing otherwise. */
export function LayoutNotice({ layout }: { layout: ExchangeLayout }) {
  if (layout !== "moving") return null;
  return (
    <div className={`${panelColumnGround} relative flex shrink-0 flex-col gap-1 px-3 sm:px-4`}>
      <p
        role="status"
        className="border-line text-warning rounded-tile border px-3 py-1.5 text-[12px]"
      >
        {MOVING_NOTICE}
      </p>
    </div>
  );
}
