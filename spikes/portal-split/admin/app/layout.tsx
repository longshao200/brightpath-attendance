import type { ReactNode } from "react";

export const metadata = { title: "BrightPath Main Admin Portal (spike)" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body data-portal="admin">{children}</body></html>;
}
