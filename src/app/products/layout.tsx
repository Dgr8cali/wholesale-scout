import type { Metadata } from "next";
import { pageTitle } from "@/lib/workspaces";

/** The browser tab: "/products" titled page · group · Wholesale Scout (a product's page sets its own name). */
export const metadata: Metadata = { title: pageTitle("/products", null) };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
