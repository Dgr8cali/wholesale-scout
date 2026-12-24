import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET, PUT } from "@/app/api/ads/connection/route";
import { connectionChip } from "../adsapi/connectionChip";
import { encryptToken } from "../adsapi/crypto";
import { forgetAccessTokens } from "../adsapi/client";
import { amazon, json, UK_PROFILE } from "../../test/adsAmazonMock";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";
import { notifySystem } from "./notify";

vi.mock("./notify", () => ({ notify: vi.fn(async () => ({ state: "sent" })), notifySystem: vi.fn(async () => ({ state: "sent" })) }));

/** Settings → Amazon Ads: what the page is told, and the chip it shows. Amazon is mocked. */
const ENV = { ADS_CLIENT_ID: "cid", ADS_CLIENT_SECRET: "client-secret-value" };
const URL_ = "https://ws.example/api/ads/connection?profiles=1";
let db: FakeDb;
const conn = () => db.tables.ads_connection[0];
const get = async (a: ReturnType<typeof amazon>) => { vi.stubGlobal("fetch", a.f); return (await GET(new NextRequest(URL_))).json(); };

beforeEach(() => {
  Object.assign(process.env, ENV);
  forgetAccessTokens();
  vi.mocked(notifySystem).mockClear();
  db = new FakeDb();
  __setDbForTests(db);
  db.tables.ads_connection = [{ id: 1, refresh_token_enc: encryptToken("Atzr|T"), profile_id: UK_PROFILE.profileId, profile_name: "UK", profile_country: "UK", connected_at: "2026-11-24T00:00:00Z", needs_reconnect: false, ads_account_id: "acc", not_shared_at: null, not_shared_checked_at: null }];
});
afterEach(() => { for (const k of Object.keys(ENV)) delete process.env[k]; vi.unstubAllGlobals(); });

describe("Settings → Amazon Ads", () => {
  it("our profile listed: Connected, nothing changes", async () => {
    const before = { ...conn() };
    const j = await get(amazon());
    expect(j).toMatchObject({ connected: true, notShared: false });
    expect(connectionChip(j)).toEqual({ tone: "good", text: "Connected: UK" });
    expect(conn()).toEqual(before);
    expect(notifySystem).not.toHaveBeenCalled();
  });

  it("our profile missing: Account not shared, instead of Connected", async () => {
    const j = await get(amazon({ profiles: () => json([]) }));
    expect(j).toMatchObject({ connected: true, notShared: true, profiles: [] });
    expect(connectionChip(j)).toEqual({ tone: "bad", text: "Account not shared" });
  });

  it("the profile back: opening Settings clears the state", async () => {
    Object.assign(conn(), { not_shared_at: "2026-12-10T00:00:00Z" });
    expect(connectionChip(await get(amazon()))).toMatchObject({ text: "Connected: UK" });
    expect(conn().not_shared_at).toBeNull();
  });

  it("the list couldn't be read: nothing changes", async () => {
    const j = await get(amazon({ profiles: () => json({}, 503) }));
    expect(j).toMatchObject({ notShared: false, profilesError: expect.any(String) });
    expect(conn().not_shared_at).toBeNull();
  });

  it("another listed profile can be chosen by hand while ours isn't shared", async () => {
    Object.assign(conn(), { not_shared_at: "2026-12-10T00:00:00Z" });
    vi.stubGlobal("fetch", amazon({ profiles: () => json([{ ...UK_PROFILE, profileId: "999" }]) }).f);
    const res = await PUT(new NextRequest(URL_, { method: "PUT", body: JSON.stringify({ profileId: "999" }) }));
    expect(res.status).toBe(200);
    expect(conn()).toMatchObject({ profile_id: "999", not_shared_at: null, ads_account_id: null });
  });

  it("the other states of the chip", () => {
    expect(connectionChip({ connected: true, needsReconnect: true, notShared: true })).toEqual({ tone: "bad", text: "Needs reconnecting" });
    expect(connectionChip({ connected: false })).toEqual({ tone: "neutral", text: "Not connected" });
  });
});
