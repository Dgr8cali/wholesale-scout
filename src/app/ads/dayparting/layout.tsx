import type { Metadata } from "next";
import { pageTitle } from "@/lib/workspaces";

/** The browser tab: "Dayparting · Ads · Wholesale Scout" (the page itself is a client component). */
export const metadata: Metadata = { title: pageTitle("/ads/dayparting", null) };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
