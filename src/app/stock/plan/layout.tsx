import type { Metadata } from "next";
import { pageTitle } from "@/lib/workspaces";

/** The browser tab: "/stock/plan" titled page · workspace · Wholesale Scout (the page itself is a client component). */
export const metadata: Metadata = { title: pageTitle("/stock/plan", null) };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
