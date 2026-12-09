import assert from "node:assert/strict";
import test from "node:test";
import { isoToWallTime, wallTimeToIso } from "../lib/work.ts";

test("mobile due dates round-trip in IANA timezones across winter and summer offsets", () => {
  const winter = wallTimeToIso("2026-01-15T09:30", "Europe/Warsaw");
  assert.equal(winter, "2026-01-15T08:30:00.000Z");
  assert.equal(isoToWallTime(winter, "Europe/Warsaw"), "2026-01-15T09:30");

  const summer = wallTimeToIso("2026-07-15T09:30", "Europe/Warsaw");
  assert.equal(summer, "2026-07-15T07:30:00.000Z");
  assert.equal(isoToWallTime(summer, "Europe/Warsaw"), "2026-07-15T09:30");
});

test("mobile due date conversion rejects invalid wall-clock values and timezones", () => {
  assert.equal(wallTimeToIso("not-a-date", "UTC"), null);
  assert.equal(wallTimeToIso("2026-04-15T09:30", "Not/A_Zone"), null);
});
