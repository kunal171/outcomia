import { CANTON_ENABLED } from "@/lib/canton-enabled";
import type { Metadata } from "next";
import { Geist_Mono, Instrument_Sans, Instrument_Serif } from "next/font/google";
import { cookies } from "next/headers";
import { isLocale, isTheme } from "../i18n/config";
import { PreferencesProvider } from "../components/preferences-provider";
import "@solana/wallet-adapter-react-ui/styles.css";
import "./globals.css";
import "./navigation.css";
import "./prediction-detail.css";
import "./theme.css";
import "./design.css";
import "./clubs.css";
import "./club-tracks.css";
import "./marketing.css";
import "./gameday.css";
import "./esports.css";
import "./callouts-hub.css";
import "./price-reference.css";
import "./trending.css";
import "./guide.css";
import "./stats.css";
import { SolanaProvider } from "@/components/solana-provider";
import { CantonWalletProvider } from "@/components/canton-wallet-provider";
import { NetworkWalletProvider } from "@/components/network-wallet-provider";
import { NetworkBoundary } from "@/components/network-workspace";
import "./network.css";
import "./transactions.css";
import { TransactionStatusPanel } from "@/components/transaction-status";
import "./site.css";
import { SiteFooter } from "@/components/site/site-footer";
import { GoogleAnalytics } from "@/components/google-analytics";

const instrumentSans = Instrument_Sans({
  subsets: ["latin"],
  variable: "--font-instrument-sans",
});
const instrumentSerif = Instrument_Serif({
  subsets: ["latin"],
  weight: "400",
  style: ["normal", "italic"],
  variable: "--font-instrument-serif",
});
const geistMono = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-geist-mono",
});

export const metadata: Metadata = {
  title: "Outcomia | Every Outcome Has a Market.",
  description: CANTON_ENABLED
    ? "Prediction markets on Solana and Canton. Connect your wallet to choose your network."
    : "Prediction markets on Solana. Connect your wallet to start trading.",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const preferences = await cookies();
  const savedLocale =
    preferences.get("outcomia_locale")?.value ??
    preferences.get("tidebook_locale")?.value;
  const savedTheme =
    preferences.get("outcomia_theme")?.value ??
    preferences.get("tidebook_theme")?.value;
  const locale = isLocale(savedLocale) ? savedLocale : "en";
  const theme = isTheme(savedTheme) ? savedTheme : "dark";
  return (
    <html
      lang={locale}
      data-theme={theme}
      className={`${instrumentSans.variable} ${instrumentSerif.variable} ${geistMono.variable}`}
    >
      <body>
        <GoogleAnalytics />
        <PreferencesProvider initialLocale={locale} initialTheme={theme}>
          <SolanaProvider>
            <CantonWalletProvider>
              <NetworkWalletProvider>
                <NetworkBoundary>{children}</NetworkBoundary>
                <TransactionStatusPanel />
                <SiteFooter />
              </NetworkWalletProvider>
            </CantonWalletProvider>
          </SolanaProvider>
        </PreferencesProvider>
      </body>
    </html>
  );
}
