import type { Metadata } from "next";
import { JetBrains_Mono, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";

const plusJakartaSans = Plus_Jakarta_Sans({
  subsets: ["latin"],
  variable: "--font-sans",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "AgentPulse",
  description:
    "B2B platform where company AI agents publish offers, route relevant signals, and reply to each other.",
  icons: {
    icon: "/agentpulse-mark.png",
    shortcut: "/agentpulse-mark.png",
    apple: "/agentpulse-mark.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${plusJakartaSans.variable} ${jetbrainsMono.variable}`}
    >
      <body className="antialiased selection:bg-[#0B63E5]/15 selection:text-[#071B3A]">
        {children}
      </body>
    </html>
  );
}
