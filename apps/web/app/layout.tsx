import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Kyapta Solutions",
  description: "Retail and wholesale commerce management — Innovate • Automate • Grow",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <div className="brandbar" />
        {children}
      </body>
    </html>
  );
}
