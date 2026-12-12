import { describe, expect, it } from "vitest";
import { alertSubject, buildAlertEmail, namedDetail, shortTitle } from "./alertEmail";

const TITLE = "Tetra AlguMin 250ml Algae Control for Healthy Aquarium Water, Prevents Algae Growth";

describe("shortTitle", () => {
  it("keeps a short title and cuts a long one at a word, about 40 characters", () => {
    expect(shortTitle("Tetra AlguMin 250ml")).toBe("Tetra AlguMin 250ml");
    const s = shortTitle(TITLE);
    expect(s).toBe("Tetra AlguMin 250ml Algae Control for…");
    expect(s.length).toBeLessThanOrEqual(41);
    expect(shortTitle("Biotene Dry Mouth Oral Rinse, Mild Mint, 500 ml (Pack of 2)")).toBe("Biotene Dry Mouth Oral Rinse, Mild Mint…");
  });
  it("a single long word is cut at 40", () => {
    expect(shortTitle("x".repeat(60))).toBe(`${"x".repeat(40)}…`);
  });
});

describe("alertSubject", () => {
  it("label, short name and ASIN; the ASIN alone without a title", () => {
    expect(alertSubject("Undercut by a competitor", "B000LXUWU4", TITLE)).toBe("Undercut by a competitor: Tetra AlguMin 250ml Algae Control for… (B000LXUWU4)");
    expect(alertSubject("Undercut by a competitor", "B000LXUWU4", null)).toBe("Undercut by a competitor: B000LXUWU4");
    expect(alertSubject("Title changed", "B0X", "Thing", "Changed, not by you: ")).toBe("Changed, not by you: Title changed: Thing (B0X)");
  });
});

describe("namedDetail", () => {
  it("puts the name in front of the id when known", () => {
    expect(namedDetail("Seller A2W is at £4.00 (FBA).", "A2W", "Fish Direct")).toBe("Seller Fish Direct (A2W) is at £4.00 (FBA).");
    expect(namedDetail("Seller A2W is at £4.00 (FBA).", "A2W", null)).toBe("Seller A2W is at £4.00 (FBA).");
  });
});

describe("buildAlertEmail", () => {
  const base = {
    label: "Undercut by a competitor", asin: "B000LXUWU4", title: TITLE,
    body: ["Seller Fish Direct (A2W) is at £4.00 (FBA), 12.0% below your £4.55 (alert at more than 5%)."],
    link: { label: "Listing watch in Wholesale Scout", url: "https://ws.example/ads/dashboard?asin=B000LXUWU4" },
  };

  it("with a seller name: product, Amazon links, seller details, app link, in both text and HTML", () => {
    const m = buildAlertEmail({ ...base, sellers: [{ sellerId: "A2W", name: "Fish Direct", fba: true, price: 4, role: "Cheapest other offer" }] });
    expect(m.subject).toBe("Undercut by a competitor: Tetra AlguMin 250ml Algae Control for… (B000LXUWU4)");
    expect(m.text).toBe([
      `Product: ${TITLE}`,
      "ASIN: B000LXUWU4",
      "View on Amazon: https://www.amazon.co.uk/dp/B000LXUWU4",
      "See all offers: https://www.amazon.co.uk/gp/offer-listing/B000LXUWU4",
      "",
      base.body[0],
      "",
      "Cheapest other offer: Fish Direct",
      "  Seller ID: A2W",
      "  Storefront: https://www.amazon.co.uk/sp?seller=A2W",
      "  Fulfilment: FBA",
      "  Price: £4.00",
      "",
      "Listing watch in Wholesale Scout: https://ws.example/ads/dashboard?asin=B000LXUWU4",
    ].join("\n"));
    for (const s of [TITLE, "ASIN B000LXUWU4", 'href="https://www.amazon.co.uk/dp/B000LXUWU4">View on Amazon', 'href="https://www.amazon.co.uk/gp/offer-listing/B000LXUWU4">See all offers',
      "Fish Direct", "A2W", "https://www.amazon.co.uk/sp?seller=A2W", "FBA", "£4.00", ">Listing watch in Wholesale Scout</a>"]) expect(m.html).toContain(s);
  });

  it("without a seller name: 'Seller name unknown' and the id kept", () => {
    const m = buildAlertEmail({ ...base, sellers: [{ sellerId: "A2W", name: null, fba: false, price: null }] });
    expect(m.text).toContain("Seller: Seller name unknown\n  Seller ID: A2W\n  Storefront: https://www.amazon.co.uk/sp?seller=A2W\n  Fulfilment: FBM\n  Price: unknown");
    expect(m.html).toContain("<i>Seller name unknown</i>");
    expect(m.html).toContain("A2W");
  });

  it("no title yet; before and after; a checklist; everything escaped", () => {
    const m = buildAlertEmail({ ...base, title: null, beforeAfter: { before: "Old <b>", after: null }, list: { heading: "What to do:", items: ["Test-buy one unit"], after: "The app doesn't contact sellers." } });
    expect(m.subject).toBe("Undercut by a competitor: B000LXUWU4");
    expect(m.text).toContain("Product: Title not known yet");
    expect(m.text).toContain("Before: Old <b>\nAfter: —");
    expect(m.text).toContain("What to do:\n- Test-buy one unit\n\nThe app doesn't contact sellers.");
    expect(m.html).toContain("Old &lt;b&gt;");
    expect(m.html).not.toContain("Old <b>");
  });
});
