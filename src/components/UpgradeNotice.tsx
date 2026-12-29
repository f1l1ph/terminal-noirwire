import { btnGhost, btnPrimary, panelColumnGround } from "@/components/ui/styles";

const HEADING = "Trading is paused while we upgrade the exchange";
const LINE =
  "NoirWire is getting a bigger upgrade. Follow us on X and join our Telegram to hear the moment it is back.";
const LINKS = [
  { label: "Follow on X", href: "https://x.com/_Noirwire_", style: btnPrimary },
  { label: "Join Telegram", href: "https://t.me/+tpd66AFhas41NDlk", style: btnGhost },
];

/** Stays at the top of the terminal, on every layout, while trading is paused. It cannot be dismissed. */
export function UpgradeNotice() {
  return (
    <div className={`${panelColumnGround} relative z-[110] shrink-0 px-3 pt-2 pb-1 sm:px-4`}>
      <section
        aria-labelledby="upgrade-notice-heading"
        className="bg-surface-raised border-warning/60 rounded-panel flex flex-col gap-3 border px-4 py-3 lg:flex-row lg:items-center lg:justify-between lg:gap-6 lg:px-5 lg:py-4"
      >
        <div className="flex min-w-0 flex-col gap-1">
          <h2
            id="upgrade-notice-heading"
            className="text-warning text-[15px] leading-snug font-semibold"
          >
            {HEADING}
          </h2>
          <p className="text-dim text-[13px] leading-relaxed">{LINE}</p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {LINKS.map((link) => (
            <a
              key={link.href}
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
              className={`${link.style} flex-1 whitespace-nowrap lg:flex-none`}
            >
              {link.label}
            </a>
          ))}
        </div>
      </section>
    </div>
  );
}
