import type { Metadata, Viewport } from "next";
import { Hanken_Grotesk, Instrument_Serif } from "next/font/google";
import "./globals.css";

// next/font downloads the fonts at build time and serves them from this app (no runtime request to Google).
const display = Instrument_Serif({
  weight: "400",
  style: ["normal", "italic"],
  subsets: ["latin"],
  variable: "--font-display",
});
const ui = Hanken_Grotesk({ weight: ["500", "600", "700"], subsets: ["latin"], variable: "--font-ui" });

export const metadata: Metadata = {
  title: "Liar's Dice on Zama",
  description: "Liar's Dice where your dice stay encrypted on-chain.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#1d2c11",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${ui.variable}`}>
      <body>{children}</body>
    </html>
  );
}
