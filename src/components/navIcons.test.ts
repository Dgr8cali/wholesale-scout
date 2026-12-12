import { describe, expect, it } from "vitest";
import { NAV_ITEMS } from "@/lib/workspaces";
import { NAV_ICON } from "./navIcons";

describe("NAV_ICON", () => {
  it("gives every menu item its own icon, and every family tab one", () => {
    const items = NAV_ITEMS.map((n) => n.href);
    expect(items.filter((h) => !NAV_ICON[h])).toEqual([]);
    expect(new Set(items.map((h) => NAV_ICON[h])).size).toBe(items.length);
    const tabs = NAV_ITEMS.flatMap((n) => (n.tabs ?? []).map((t) => t.href));
    expect(tabs.filter((h) => !NAV_ICON[h])).toEqual([]);
  });
});
