import type { MarketEarnings } from "@/lib/market-data/earnings";
import { PRICE_SOURCE_NOTE, sourceLinks, sourcesSentence } from "@/lib/trading/earningsCopy";

/** Where the earnings figures come from, folded: the day they were updated, where prices come from, and each filing opening in a new tab. */
export function EarningsSources({ earnings }: { earnings: MarketEarnings }) {
  const links = sourceLinks(earnings);
  return (
    <details className="text-faint text-[11px]">
      <summary className="hover:text-ink min-h-11 cursor-pointer content-center">
        {sourcesSentence(earnings.updated)} <span className="underline">Sources</span>
      </summary>
      <p className="pb-1">{PRICE_SOURCE_NOTE}</p>
      {links.length > 0 && (
        <ul className="flex flex-col gap-1 pb-1">
          {links.map((link, index) => (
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
      )}
    </details>
  );
}
