import type { Metadata, Viewport } from "next";
import { Figtree } from "next/font/google";
import { connection } from "next/server";
import { Analytics } from "@/components/Analytics";
import { AppErrorCounter } from "@/components/AppErrorCounter";
import { isMainnetBuild } from "@/lib/network";
import { StandardWalletProvider } from "@/lib/wallet/standardWallet";
import "./globals.css";

const figtree = Figtree({
  variable: "--font-figtree",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "NoirWire terminal",
  description: isMainnetBuild()
    ? "Trade perpetuals on Solana mainnet with USDC. Resting orders, balances and positions stay private from other traders and the public."
    : "A trading terminal for the NoirWire order book, on a test network.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: "#0b0b0c",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Every page is rendered per request: the script nonce in the
  // Content-Security-Policy is new each time and cannot be prerendered.
  await connection();
  return (
    <html lang="en" className={`${figtree.variable} h-full antialiased`}>
      <body className="bg-base text-ink min-h-full">
        <StandardWalletProvider>{children}</StandardWalletProvider>
        <Analytics />
        <AppErrorCounter />
      </body>
    </html>
  );
}
