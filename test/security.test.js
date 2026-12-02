const test = require("node:test");
const assert = require("node:assert/strict");

const User = require("../models/User");
const Appointment = require("../models/Appointment");

test("user credentials are required and never optional", () => {
  assert.equal(User.schema.path("email").isRequired, true);
  assert.equal(User.schema.path("password").isRequired, true);
  assert.equal(User.schema.path("email").options.unique, true);
});

test("patient account identifiers are unique when present", () => {
  const index = User.schema.indexes().find(([, options]) => options.name === "unique_patient_user_id");
  assert.ok(index);
  assert.equal(index[1].unique, true);
  assert.deepEqual(index[1].partialFilterExpression, {
    patientUserId: { $type: "string" },
  });
});

test("a patient can have only one scheduled appointment", () => {
  const index = Appointment.schema.indexes().find(([, options]) => options.name === "unique_scheduled_patient_appointment");
  assert.ok(index);
  assert.equal(index[1].unique, true);
  assert.deepEqual(index[1].partialFilterExpression, { status: "Scheduled" });
});

test("a doctor can have only one scheduled appointment per slot", () => {
  const index = Appointment.schema.indexes().find(([, options]) => options.name === "unique_scheduled_doctor_slot");
  assert.ok(index);
  assert.equal(index[1].unique, true);
  assert.deepEqual(index[1].partialFilterExpression, { status: "Scheduled" });
});


test("scheduled appointment expiry queries have a partial date index", () => {
  const index = Appointment.schema.indexes().find(
    ([, options]) => options.name === "scheduled_appointment_expiry",
  );
  assert.ok(index);
  assert.equal(index[1].partialFilterExpression.status, "Scheduled");
  assert.deepEqual(index[0], { date: 1 });
});
