import type { Metadata } from "next";
import { cookies } from "next/headers";
import { SessionPresenceProvider } from "@/lib/session-presence";
import "./globals.css";

export const metadata: Metadata = {
  title: "BrightPath Tuition Centre",
  description: "Secure class, enrolment and attendance management for BrightPath Tuition Centre.",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
  other: {
    "codex-preview": "development",
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const hasSessionCookie = Boolean((await cookies()).get("brightpath_session")?.value);
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="antialiased">
        <SessionPresenceProvider present={hasSessionCookie}>{children}</SessionPresenceProvider>
      </body>
    </html>
  );
}
