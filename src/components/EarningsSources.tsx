import type { MarketEarnings } from "@/lib/market-data/earnings";
import { sourceLinks, sourcesSentence } from "@/lib/trading/earningsCopy";

/** Where the earnings figures come from, folded: the day they were updated, and each source opening in a new tab. */
export function EarningsSources({ earnings }: { earnings: MarketEarnings }) {
  return (
    <details className="text-faint text-[11px]">
      <summary className="hover:text-ink min-h-11 cursor-pointer content-center">
        {sourcesSentence(earnings.updated)} <span className="underline">Sources</span>
      </summary>
      <ul className="flex flex-col gap-1 pb-1">
        {sourceLinks(earnings).map((link, index) => (
          <li key={`${index}-${link.url}`}>
            <a
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-ink underline"
            >
              {link.label}
            </a>
          </li>
        ))}
      </ul>
    </details>
  );
}
