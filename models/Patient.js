const mongoose = require("mongoose");

const patientSchema = new mongoose.Schema(
  {
    id: {
      type: String,
      required: true,
      unique: true,
    },
    appointmentId: {
      type: String,
      required: true,
      unique: true,
    },
    patientUserId: {
      type: String,
      required: true,
    },
    name: {
      type: String,
      required: true,
    },
    email: String,
    age: String,
    gender: String,
    phoneNo: String,
    bloodGroup: String,
    photo: String,
    doctorName: {
      type: String,
      required: true,
    },
    doctorId: {
      type: String,
      required: true,
    },
    disease: {
      type: String,
      default: "",
    },
    roomNo: {
      type: String,
      required: true,
    },
    roomType: {
      type: String,
      required: true,
    },
    bedNo: {
      type: String,
      default: "",
    },
    admissionDate: {
      type: String,
      default: "",
    },
    dischargeDate: {
      type: String,
      default: "",
    },
    status: {
      type: String,
      enum: ["Admitted", "Discharged"],
      default: "Admitted",
    },
  },
  {
    timestamps: true,
  },
);

patientSchema.index(
  { roomNo: 1 },
  {
    unique: true,
    name: "unique_active_non_semi_room",
    partialFilterExpression: {
      status: "Admitted",
      roomType: { $in: ["General", "ICU", "Private", "Deluxe", null] },
    },
  },
);
patientSchema.index(
  { roomNo: 1, bedNo: 1 },
  {
    unique: true,
    name: "unique_active_semi_bed",
    partialFilterExpression: { status: "Admitted", roomType: "Semi" },
  },
);

module.exports = mongoose.model("Patient", patientSchema);
