import type { Metadata } from "next";

import { ConfirmProvider } from "@/components/confirm";
import { Toaster } from "@/components/ui/sonner";

import "./globals.css";

export const metadata: Metadata = {
  title: "SES Outreach",
  description: "Self-hosted cold email outreach on Amazon SES",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <ConfirmProvider>{children}</ConfirmProvider>
        <Toaster />
      </body>
    </html>
  );
}
