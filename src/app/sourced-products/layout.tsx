import type { Metadata } from "next";
import { pageTitle } from "@/lib/workspaces";

/** The browser tab: "/sourced-products" titled page · group · Wholesale Scout (the page itself is a client component). */
export const metadata: Metadata = { title: pageTitle("/sourced-products", null) };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
