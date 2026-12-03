const test = require("node:test");
const assert = require("node:assert/strict");
const { indiaDate, validDateTime, appointmentSlots } = require("../utils/appointments");

const now = Date.parse("2026-12-03T00:00:00.000Z");

test("India-local date is used for appointment calendar rules", () => {
  assert.equal(indiaDate(new Date(now)), "2026-12-03");
});

test("appointment times must match the published 15-minute schedule", () => {
  assert.equal(validDateTime("2026-12-04", "10:00", now), true);
  assert.equal(validDateTime("2026-12-04", "22:00", now), true);
  assert.equal(validDateTime("2026-12-04", "09:45", now), false);
  assert.equal(validDateTime("2026-12-04", "14:00", now), false);
  assert.equal(validDateTime("2026-12-04", "22:15", now), false);
  assert.equal(validDateTime("2026-12-04", "10:10", now), false);
});

test("invalid calendar dates and appointments less than 30 minutes ahead are rejected", () => {
  assert.equal(validDateTime("2026-02-30", "10:00", now), false);
  assert.equal(validDateTime("2026-12-02", "10:00", now), false);
  assert.equal(validDateTime("2026-12-03", "05:45", now), false);
});

test("availability omits the closed hour and already-booked slots", () => {
  const slots = appointmentSlots("2026-12-04", [{ time: "10:30" }], now);
  assert.ok(slots.includes("10:00"));
  assert.ok(!slots.includes("10:30"));
  assert.ok(!slots.some((time) => time.startsWith("14:")));
  assert.ok(slots.includes("22:00"));
});
