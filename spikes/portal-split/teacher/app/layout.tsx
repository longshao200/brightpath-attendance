import type { ReactNode } from "react";

export const metadata = { title: "BrightPath Teacher Portal (spike)" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body data-portal="teacher">{children}</body></html>;
}
