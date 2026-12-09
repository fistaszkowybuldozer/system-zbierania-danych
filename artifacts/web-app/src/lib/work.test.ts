import assert from "node:assert/strict";
import test from "node:test";
import { isoToLocalDateTimeInZone, localDateTimeInZoneToIso } from "./work.ts";

test("web due dates round-trip in IANA timezones across winter and summer offsets", () => {
  const winter = localDateTimeInZoneToIso("2026-01-15T09:30", "Europe/Warsaw");
  assert.equal(winter, "2026-01-15T08:30:00.000Z");
  assert.equal(isoToLocalDateTimeInZone(winter, "Europe/Warsaw"), "2026-01-15T09:30");

  const summer = localDateTimeInZoneToIso("2026-07-15T09:30", "Europe/Warsaw");
  assert.equal(summer, "2026-07-15T07:30:00.000Z");
  assert.equal(isoToLocalDateTimeInZone(summer, "Europe/Warsaw"), "2026-07-15T09:30");
});

test("web due date conversion rejects malformed input and unknown timezones", () => {
  assert.equal(localDateTimeInZoneToIso("not-a-date", "UTC"), null);
  assert.equal(localDateTimeInZoneToIso("2026-04-15T09:30", "Not/A_Zone"), null);
});
