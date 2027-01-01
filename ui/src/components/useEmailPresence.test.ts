import { describe, expect, it } from "vitest";
import { browserZoneUpdate } from "./useEmailPresence";

const stored = (time_zone: string | null, time_zone_source: "browser" | "manual" | null = "browser") =>
  ({ mode: "digest", time_zone, time_zone_source, effective_zone: time_zone ?? "UTC" }) as Parameters<typeof browserZoneUpdate>[0];

describe("po-1998: the browser's zone is sent only when it changed", () => {
  it("a zone the browser reports under its old name is the one stored under the current name", () => {
    expect(browserZoneUpdate(stored("Asia/Kolkata"), "Asia/Calcutta")).toBeNull();
    expect(browserZoneUpdate(stored("Europe/Kyiv"), "Europe/Kiev")).toBeNull();
  });
  it("a zone that did change is sent, under its current name", () => {
    expect(browserZoneUpdate(stored("Europe/Paris"), "Asia/Calcutta")).toBe("Asia/Kolkata");
    expect(browserZoneUpdate(stored(null, null), "Europe/Paris")).toBe("Europe/Paris");
  });
  it("a zone picked by hand is never replaced, nor a real zone by UTC", () => {
    expect(browserZoneUpdate(stored("Europe/Paris", "manual"), "Asia/Calcutta")).toBeNull();
    expect(browserZoneUpdate(stored("Europe/Paris"), "UTC")).toBeNull();
  });
});
