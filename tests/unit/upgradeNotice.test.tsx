import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { TerminalShell } from "@/components/TerminalShell";

vi.mock("@/components/WalletWidget", () => ({ WalletWidget: () => null }));
vi.mock("@/components/FunModeToggle", () => ({ FunModeToggle: () => null }));
vi.mock("@/components/ui/NetworkBadge", () => ({ NetworkBadge: () => null }));

function shellMarkup(wizardInHeader: boolean): string {
  return renderToStaticMarkup(
    <TerminalShell
      connectionState="open"
      wallet={{} as never}
      footer={null}
      tintMood={null}
      tintStyle="fuse"
      wizard={null}
      wizardInHeader={wizardInHeader}
    >
      {null}
    </TerminalShell>,
  );
}

function linkTo(html: string, href: string): string {
  return html.match(new RegExp(`<a [^>]*href="${href.replace("+", "\\+")}"[^>]*>[^<]*</a>`))![0];
}

describe.each([
  ["desktop", true],
  ["phone", false],
])("upgrade notice on the %s layout", (_, wizardInHeader) => {
  const html = shellMarkup(wizardInHeader);

  it("says once that trading is paused, above the header", () => {
    const heading = "Trading is paused while we upgrade the exchange";
    expect(html.split(heading)).toHaveLength(2);
    expect(html.indexOf(heading)).toBeLessThan(html.indexOf("<header"));
  });

  it.each([
    ["Follow on X", "https://x.com/_Noirwire_"],
    ["Join Telegram", "https://t.me/+tpd66AFhas41NDlk"],
  ])("links %s in a new tab", (label, href) => {
    const link = linkTo(html, href);
    expect(link).toContain(`>${label}</a>`);
    expect(link).toContain('target="_blank"');
    expect(link).toContain('rel="noopener noreferrer"');
  });
});
