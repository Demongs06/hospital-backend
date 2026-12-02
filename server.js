require("dotenv").config();

const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const cors = require("cors");
const express = require("express");
const jwt = require("jsonwebtoken");

const connectDB = require("./config/db");
const User = require("./models/User");
const Patient = require("./models/Patient");
const Doctor = require("./models/Doctor");
const Appointment = require("./models/Appointment");

const {
  sendAppointmentWhatsApp,
  sendAppointmentCancelledWhatsApp,
  sendAppointmentCompletedWhatsApp,
  sendPatientAdmittedWhatsApp,
  sendPatientDischargedWhatsApp,
} = require("./services/whatsappService");

const {
  sendAppointmentEmail,
  sendAppointmentCancelledEmail,
  sendAppointmentCompletedEmail,
  sendPatientAdmittedEmail,
  sendPatientDischargedEmail,
} = require("./services/emailService");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const SECRET = process.env.JWT_SECRET;
const allowedOrigins = (process.env.CORS_ORIGINS || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is required");
if (!SECRET || SECRET.length < 32) {
  throw new Error("JWT_SECRET must be configured with at least 32 characters");
}

app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use((req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Cache-Control": "no-store",
  });
  next();
});
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error("Origin not allowed"));
  },
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
}));
app.use(express.json({ limit: "1mb" }));

const loginAttempts = new Map();
function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (entry && now < entry.resetAt) {
    entry.count += 1;
    return entry.count > limit;
  }

  if (loginAttempts.size >= 10000) {
    for (const [ip, attempt] of loginAttempts) {
      if (now >= attempt.resetAt) loginAttempts.delete(ip);
    }
    if (loginAttempts.size >= 10000) {
      loginAttempts.delete(loginAttempts.keys().next().value);
    }
  }

  loginAttempts.set(key, { count: 1, resetAt: now + windowMs });
  return false;
}
function authRateLimit(req, res, next) {
  const key = req.ip || req.socket.remoteAddress || "unknown";
  if (rateLimit(key, 10, 15 * 60 * 1000)) {
    return res.status(429).json({ message: "Too many attempts. Try again later." });
  }
  next();
}

function apiRateLimit(req, res, next) {
  if (req.path === "/health") return next();
  const key = "api:" + (req.ip || req.socket.remoteAddress || "unknown");
  if (rateLimit(key, 600, 15 * 60 * 1000)) {
    return res.status(429).json({ message: "Too many requests. Try again later." });
  }
  next();
}
app.use(apiRateLimit);

const safeUser = (user) => ({
  id: user._id,
  patientUserId: user.patientUserId,
  name: user.name,
  email: user.email,
  role: user.role,
  doctorId: user.doctorId,
  age: user.age,
  gender: user.gender,
  phoneNo: user.phoneNo,
  bloodGroup: user.bloodGroup,
  photo: user.photo,
});

function text(value, max = 120) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
function validEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}
function validPassword(value, minimum = 8) {
  return typeof value === "string" &&
    value.length >= minimum &&
    Buffer.byteLength(value, "utf8") <= 72;
}
function validDateTime(date, time) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) return false;
  if (Number(time.slice(3, 5)) % 15 !== 0) return false;
  const [year, month, day] = date.split("-").map(Number);
  const calendarDate = new Date(Date.UTC(year, month - 1, day));
  if (calendarDate.getUTCFullYear() !== year || calendarDate.getUTCMonth() !== month - 1 || calendarDate.getUTCDate() !== day) return false;
  const parsed = new Date(date + "T" + time + ":00+05:30");
  return !Number.isNaN(parsed.getTime()) && parsed.getTime() >= Date.now() + 30 * 60 * 1000;
}
function appointmentDateTime(appointment) {
  return new Date(appointment.date + "T" + appointment.time + ":00+05:30");
}
function publicError(res, error) {
  if (error?.code === 11000) return res.status(409).json({ message: "A record with this value already exists." });
  if (error?.name === "ValidationError" || error?.name === "CastError") {
    return res.status(400).json({ message: "Invalid request data." });
  }
  console.error("Request failed:", error.name);
  return res.status(500).json({ message: "An unexpected server error occurred." });
}
async function notify(tasks) {
  await Promise.allSettled(tasks.map((task) => task()));
}

let expiringAppointments = false;
async function expireOverdueAppointments() {
  if (expiringAppointments) return;
  expiringAppointments = true;
  try {
    const cutoff = Date.now() - 60 * 60 * 1000;
    const scheduled = await Appointment.find({
      status: "Scheduled",
      date: { $lte: indiaDate() },
    }).lean();
    for (const item of scheduled) {
      if (appointmentDateTime(item).getTime() > cutoff) continue;
      const cancelled = await Appointment.findOneAndUpdate(
        { _id: item._id, status: "Scheduled" },
        { $set: { status: "Cancelled" } },
        { new: true },
      );
      if (cancelled) {
        await notify([
          () => sendAppointmentCancelledWhatsApp(cancelled),
          () => sendAppointmentCancelledEmail(cancelled),
        ]);
      }
    }
  } catch (error) {
    console.error("Appointment expiry check failed:", error.message);
  } finally {
    expiringAppointments = false;
  }
}

function indiaDate() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return values.year + "-" + values.month + "-" + values.day;
}

function appointmentSlots(date, bookedAppointments) {
  const now = Date.now();
  const requestedDate = date;
  const today = indiaDate();
  const minimum = now + 30 * 60 * 1000;
  const bookedMinutes = bookedAppointments.map((item) =>
    Number(item.time.slice(0, 2)) * 60 + Number(item.time.slice(3)),
  );
  const slots = [];
  for (let minutes = 10 * 60; minutes <= 22 * 60; minutes += 15) {
    if (Math.floor(minutes / 60) === 14) continue;
    const time = String(Math.floor(minutes / 60)).padStart(2, "0") + ":" +
      String(minutes % 60).padStart(2, "0");
    const slotDateTime = new Date(requestedDate + "T" + time + ":00+05:30").getTime();
    if (requestedDate === today && slotDateTime < minimum) continue;
    if (bookedMinutes.some((booked) => Math.abs(booked - minutes) < 15)) continue;
    slots.push(time);
  }
  return slots;
}

async function requireAuth(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const [scheme, token] = header.split(" ");
    if (scheme !== "Bearer" || !token) {
      return res.status(401).json({ message: "Authentication required." });
    }
    const payload = jwt.verify(token, SECRET, {
      algorithms: ["HS256"],
      issuer: "hospital-management-system",
      audience: "hms-mobile-app",
    });
    const user = await User.findById(payload.id);
    if (!user) return res.status(401).json({ message: "Session is no longer valid." });
    req.user = user;
    next();
  } catch {
    return res.status(401).json({ message: "Invalid or expired session." });
  }
}
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ message: "You are not allowed to perform this action." });
    }
    next();
  };
}
function doctorOwns(doctorId, user) {
  return user.role === "admin" || (user.role === "doctor" && user.doctorId === doctorId);
}

app.get("/health", (req, res) => res.json({ status: "ok" }));

app.post("/login", authRateLimit, async (req, res) => {
  try {
    const email = text(req.body?.email, 254).toLowerCase();
    const password = req.body?.password;
    if (!validEmail(email) || !validPassword(password)) {
      return res.status(400).json({ message: "Valid email and password are required." });
    }
    const user = await User.findOne({ email });
    const matches = user && await bcrypt.compare(password, user.password);
    if (!matches) return res.status(401).json({ message: "Invalid credentials." });

    const token = jwt.sign({ id: user._id }, SECRET, {
      algorithm: "HS256",
      expiresIn: "24h",
      issuer: "hospital-management-system",
      audience: "hms-mobile-app",
    });
    return res.json({ token, user: safeUser(user) });
  } catch (error) {
    return publicError(res, error);
  }
});

app.post("/register", authRateLimit, async (req, res) => {
  try {
    const name = text(req.body?.name, 100);
    const email = text(req.body?.email, 254).toLowerCase();
    const password = req.body?.password;
    const age = text(req.body?.age, 3);
    const phoneNo = text(req.body?.phoneNo, 20);
    if (age && (!/^\d{1,3}$/.test(age) || Number(age) > 120)) {
      return res.status(400).json({ message: "Age must be a number between 0 and 120." });
    }
    if (phoneNo && !/^\d{10}$/.test(phoneNo)) {
      return res.status(400).json({ message: "Phone number must contain exactly 10 digits." });
    }
    if (!name || !validEmail(email) || !validPassword(password)) {
      return res.status(400).json({ message: "Name, valid email, and a password of at least 8 characters and at most 72 UTF-8 bytes is required." });
    }
    const user = await User.create({
      patientUserId: "USR-" + crypto.randomBytes(6).toString("hex"),
      name,
      email,
      password: await bcrypt.hash(password, 12),
      role: "patient",
      age,
      gender: text(req.body.gender, 20),
      phoneNo,
      bloodGroup: text(req.body.bloodGroup, 10),
    });
    return res.status(201).json({ message: "Registration successful.", user: safeUser(user) });
  } catch (error) {
    return publicError(res, error);
  }
});

app.get("/users", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const users = await User.find().select("-password").lean();
    return res.json(users.map((user) => ({ ...user, id: user._id })));
  } catch (error) {
    return publicError(res, error);
  }
});

app.get("/users/:patientUserId", requireAuth, async (req, res) => {
  try {
    const target = await User.findOne({ patientUserId: text(req.params.patientUserId, 40) });
    if (!target) return res.status(404).json({ message: "User not found." });

    const isOwner = req.user._id.equals(target._id);
    const isAdmin = req.user.role === "admin";
    const isAssignedDoctor = req.user.role === "doctor" && await Appointment.exists({
      patientUserId: target.patientUserId,
      doctorId: req.user.doctorId,
      status: { $in: ["Scheduled", "Completed"] },
    });
    if (!isOwner && !isAdmin && !isAssignedDoctor) {
      return res.status(403).json({ message: "You are not allowed to view this profile." });
    }
    return res.json(safeUser(target));
  } catch (error) {
    return publicError(res, error);
  }
});

app.get("/doctors", requireAuth, async (req, res) => {
  try {
    return res.json(await Doctor.find().lean());
  } catch (error) {
    return publicError(res, error);
  }
});

app.post("/doctors", requireAuth, requireRole("admin"), async (req, res) => {
  let doctor;
  try {
    const name = text(req.body?.name, 100);
    const email = text(req.body?.email, 254).toLowerCase();
    const password = req.body?.password;
    const id = text(req.body?.id, 40) || "DOC-" + crypto.randomBytes(6).toString("hex");
    if (!name || !validEmail(email) || !validPassword(password)) {
      return res.status(400).json({ message: "Doctor name, valid email, and a password of at least 8 characters and at most 72 UTF-8 bytes are required." });
    }
    if (await User.exists({ email }) || await Doctor.exists({ email }) || await Doctor.exists({ id })) {
      return res.status(409).json({ message: "A doctor or account with this email or ID already exists." });
    }
    doctor = await Doctor.create({
      id, name, email,
      specialization: text(req.body.specialization, 100),
      experience: text(req.body.experience, 3),
      department: text(req.body.department, 100),
      qualification: text(req.body.qualification, 100),
      phoneNo: text(req.body.phoneNo, 20),
      photo: text(req.body.photo, 2000),
    });
    await User.create({
      name, email, password: await bcrypt.hash(password, 12),
      role: "doctor", doctorId: id,
    });
    return res.status(201).json(doctor);
  } catch (error) {
    if (doctor) await Doctor.deleteOne({ _id: doctor._id }).catch(() => {});
    return publicError(res, error);
  }
});

app.put("/doctors/:id", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const update = {};
    for (const key of ["name", "specialization", "experience", "department", "qualification", "phoneNo", "photo"]) {
      if (req.body[key] !== undefined) update[key] = text(req.body[key], key === "photo" ? 2000 : 120);
    }
    if (req.body.email !== undefined) {
      const email = text(req.body.email, 254).toLowerCase();
      if (!validEmail(email)) return res.status(400).json({ message: "Valid email is required." });
      if (await User.exists({ email, doctorId: { $ne: req.params.id } }) ||
          await Doctor.exists({ email, id: { $ne: req.params.id } })) {
        return res.status(409).json({ message: "This email is already in use." });
      }
      update.email = email;
    }
    if (req.body.password && !validPassword(req.body.password)) {
      return res.status(400).json({ message: "Password must contain at least 8 characters and at most 72 UTF-8 bytes." });
    }
    const doctor = await Doctor.findOneAndUpdate({ id: req.params.id }, update, { new: true, runValidators: true });
    if (!doctor) return res.status(404).json({ message: "Doctor not found." });
    const userUpdate = {};
    if (update.name !== undefined) userUpdate.name = update.name;
    if (update.email !== undefined) userUpdate.email = update.email;
    if (req.body.password) userUpdate.password = await bcrypt.hash(req.body.password, 12);
    if (Object.keys(userUpdate).length) await User.findOneAndUpdate({ doctorId: req.params.id }, userUpdate, { runValidators: true });
    return res.json(doctor);
  } catch (error) {
    return publicError(res, error);
  }
});

app.delete("/doctors/:id", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    if (await Appointment.exists({ doctorId: req.params.id, status: "Scheduled" }) ||
        await Patient.exists({ doctorId: req.params.id, status: "Admitted" })) {
      return res.status(409).json({ message: "This doctor has scheduled appointments or admitted patients and cannot be deleted." });
    }
    const doctor = await Doctor.findOneAndDelete({ id: req.params.id });
    if (!doctor) return res.status(404).json({ message: "Doctor not found." });
    await User.findOneAndDelete({ doctorId: req.params.id });
    return res.json({ message: "Doctor deleted." });
  } catch (error) {
    return publicError(res, error);
  }
});

app.get("/patients", requireAuth, async (req, res) => {
  try {
    const filter = req.user.role === "admin" ? {} :
      req.user.role === "doctor" ? { doctorId: req.user.doctorId } :
      { patientUserId: req.user.patientUserId };
    return res.json(await Patient.find(filter).lean());
  } catch (error) {
    return publicError(res, error);
  }
});

app.get("/rooms/occupancy", requireAuth, requireRole("admin", "doctor"), async (req, res) => {
  try {
    const rooms = await Patient.find({ status: "Admitted" })
      .select("roomNo roomType bedNo -_id")
      .lean();
    return res.json(rooms);
  } catch (error) {
    return publicError(res, error);
  }
});

app.post("/patients", requireAuth, requireRole("admin", "doctor"), async (req, res) => {
  try {
    const appointmentId = text(req.body?.appointmentId, 50);
    const appointment = await Appointment.findOne({ id: appointmentId, status: "Scheduled" });
    if (!appointment) return res.status(409).json({ message: "A scheduled appointment is required for admission." });
    if (!doctorOwns(appointment.doctorId, req.user)) return res.status(403).json({ message: "This appointment belongs to another doctor." });
    if (await Patient.exists({ appointmentId })) return res.status(409).json({ message: "This appointment has already been admitted." });

    const roomNo = text(req.body?.roomNo, 20);
    const roomType = text(req.body?.roomType, 30);
    const bedNo = text(req.body?.bedNo, 10);
    const roomRanges = {
      General: /^0(?:0[1-9]|[1-4][0-9]|50)$/,
      Semi: /^10[1-9]$|^110$/,
      ICU: /^20[1-9]$|^210$/,
      Private: /^30[1-9]$|^31[0-5]$/,
      Deluxe: /^40[1-9]$|^410$/,
    };
    if (!roomRanges[roomType] || !roomRanges[roomType].test(roomNo)) {
      return res.status(400).json({ message: "The selected room does not match the room type." });
    }
    const occupied = await Patient.find({ roomNo, status: "Admitted" }).select("bedNo").lean();
    if (roomType === "Semi") {
      const limit = Number(roomNo) <= 105 ? 2 : 3;
      const allowedBeds = limit === 2 ? ["A", "B"] : ["A", "B", "C"];
      if (!allowedBeds.includes(bedNo) || occupied.some((p) => p.bedNo === bedNo)) {
        return res.status(409).json({ message: "The selected bed is invalid or already occupied." });
      }
      if (occupied.length >= limit) return res.status(409).json({ message: "This room is full." });
    } else if (occupied.length) {
      return res.status(409).json({ message: "This room is already occupied." });
    }

    const patientUser = await User.findOne({ patientUserId: appointment.patientUserId });
    if (!patientUser) return res.status(404).json({ message: "Patient account not found." });
    const patient = await Patient.create({
      id: "PAT-" + crypto.randomBytes(6).toString("hex"),
      appointmentId,
      patientUserId: patientUser.patientUserId,
      name: patientUser.name,
      email: patientUser.email,
      age: patientUser.age,
      gender: patientUser.gender,
      phoneNo: patientUser.phoneNo,
      bloodGroup: patientUser.bloodGroup,
      photo: patientUser.photo,
      doctorId: appointment.doctorId,
      doctorName: appointment.doctor,
      disease: text(req.body.disease, 200),
      roomNo,
      roomType,
      bedNo: roomType === "Semi" ? bedNo : "",
      admissionDate: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }),
      dischargeDate: "",
      status: "Admitted",
    });
    const completedAppointment = await Appointment.findOneAndUpdate(
      { id: appointment.id, status: "Scheduled" },
      { $set: { status: "Completed" } },
      { new: true },
    );
    if (!completedAppointment) {
      await Patient.deleteOne({ _id: patient._id });
      return res.status(409).json({ message: "The appointment was changed before admission could be completed." });
    }
    await notify([
      () => sendPatientAdmittedWhatsApp(patient),
      () => sendPatientAdmittedEmail(patient),
    ]);
    return res.status(201).json(patient);
  } catch (error) {
    return publicError(res, error);
  }
});

app.put("/patients/:id", requireAuth, requireRole("admin", "doctor"), async (req, res) => {
  try {
    const current = await Patient.findOne({ id: req.params.id });
    if (!current) return res.status(404).json({ message: "Patient not found." });
    if (!doctorOwns(current.doctorId, req.user)) return res.status(403).json({ message: "This patient belongs to another doctor." });

    const update = {};
    for (const key of ["disease", "roomNo", "roomType", "bedNo", "dischargeDate"]) {
      if (req.body[key] !== undefined) update[key] = text(req.body[key], 200);
    }
    if (req.body.doctorId !== undefined) {
      if (req.user.role !== "admin") {
        return res.status(403).json({ message: "Only an admin can reassign a patient's doctor." });
      }
      const doctor = await Doctor.findOne({ id: text(req.body.doctorId, 40) });
      if (!doctor) return res.status(404).json({ message: "Selected doctor not found." });
      update.doctorId = doctor.id;
      update.doctorName = doctor.name;
    }
    if (req.body.status !== undefined) {
      if (!["Admitted", "Discharged"].includes(req.body.status)) return res.status(400).json({ message: "Invalid patient status." });
      if (current.status === "Discharged" && req.body.status === "Admitted") {
        return res.status(409).json({ message: "Create a new admission from a new appointment instead of reopening a discharged record." });
      }
      update.status = req.body.status;
      if (req.body.status === "Discharged") {
        update.dischargeDate = text(req.body.dischargeDate, 20) || new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
      }
    }
    if (current.status === "Admitted" && update.status !== "Discharged" &&
        ["roomNo", "roomType", "bedNo"].some((key) => update[key] !== undefined)) {
      const roomNo = update.roomNo ?? current.roomNo;
      const roomType = update.roomType ?? current.roomType;
      const bedNo = update.bedNo ?? current.bedNo;
      const roomRanges = {
        General: /^0(?:0[1-9]|[1-4][0-9]|50)$/,
        Semi: /^10[1-9]$|^110$/,
        ICU: /^20[1-9]$|^210$/,
        Private: /^30[1-9]$|^31[0-5]$/,
        Deluxe: /^40[1-9]$|^410$/,
      };
      if (!roomRanges[roomType] || !roomRanges[roomType].test(roomNo)) {
        return res.status(400).json({ message: "The selected room does not match the room type." });
      }
      const occupied = await Patient.find({
        roomNo, status: "Admitted", id: { $ne: req.params.id },
      }).select("bedNo").lean();
      if (roomType === "Semi") {
        const limit = Number(roomNo) <= 105 ? 2 : 3;
        const allowedBeds = limit === 2 ? ["A", "B"] : ["A", "B", "C"];
        if (!allowedBeds.includes(bedNo) || occupied.some((p) => p.bedNo === bedNo) || occupied.length >= limit) {
          return res.status(409).json({ message: "The selected bed is invalid, occupied, or the room is full." });
        }
      } else if (occupied.length) {
        return res.status(409).json({ message: "This room is already occupied." });
      }
    }
    const patient = await Patient.findOneAndUpdate({ id: req.params.id }, update, { new: true, runValidators: true });
    if (current.status !== "Discharged" && patient.status === "Discharged") {
      await notify([
        () => sendPatientDischargedWhatsApp(patient),
        () => sendPatientDischargedEmail(patient),
      ]);
    }
    return res.json(patient);
  } catch (error) {
    return publicError(res, error);
  }
});

app.delete("/patients/:id", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const patient = await Patient.findOneAndDelete({ id: req.params.id });
    if (!patient) return res.status(404).json({ message: "Patient not found." });
    return res.json({ message: "Patient deleted." });
  } catch (error) {
    return publicError(res, error);
  }
});

app.get("/appointments/availability", requireAuth, requireRole("patient"), async (req, res) => {
  try {
    await expireOverdueAppointments();
    const doctorId = text(req.query.doctorId, 40);
    const date = text(req.query.date, 10);
    if (!doctorId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ message: "A valid doctor and date are required." });
    }
    const [year, month, day] = date.split("-").map(Number);
    const calendarDate = new Date(Date.UTC(year, month - 1, day));
    if (calendarDate.getUTCFullYear() !== year || calendarDate.getUTCMonth() !== month - 1 ||
        calendarDate.getUTCDate() !== day || date < indiaDate()) {
      return res.status(400).json({ message: "Choose today or a future date." });
    }
    const booked = await Appointment.find({ doctorId, date, status: "Scheduled" })
      .select("time -_id")
      .lean();
    return res.json({ availableSlots: appointmentSlots(date, booked) });
  } catch (error) {
    return publicError(res, error);
  }
});

app.get("/appointments", requireAuth, async (req, res) => {
  try {
    const filter = req.user.role === "admin" ? {} :
      req.user.role === "doctor" ? { doctorId: req.user.doctorId } :
      { patientUserId: req.user.patientUserId };
    return res.json(await Appointment.find(filter).lean());
  } catch (error) {
    return publicError(res, error);
  }
});

app.post("/appointments", requireAuth, requireRole("patient"), async (req, res) => {
  try {
    await expireOverdueAppointments();
    const doctorId = text(req.body?.doctorId, 40);
    const date = text(req.body?.date, 10);
    const time = text(req.body?.time, 5);
    if (!doctorId || !validDateTime(date, time)) {
      return res.status(400).json({ message: "Choose a valid appointment date and time at least 30 minutes in the future." });
    }
    const existingAppointment = await Appointment.exists({
      patientUserId: req.user.patientUserId,
      status: "Scheduled",
    });
    if (existingAppointment) {
      return res.status(409).json({
        message: "You already have a scheduled appointment. If its date has passed, contact the hospital to resolve it before booking again.",
      });
    }
    if (await Patient.exists({ patientUserId: req.user.patientUserId, status: "Admitted" })) {
      return res.status(409).json({ message: "You cannot book an appointment while admitted." });
    }
    const doctor = await Doctor.findOne({ id: doctorId });
    if (!doctor) return res.status(404).json({ message: "Doctor not found." });

    const sameDay = await Appointment.find({ doctorId, date, status: "Scheduled" }).select("time").lean();
    const requestedMinutes = Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
    if (sameDay.some((item) => {
      const bookedMinutes = Number(item.time.slice(0, 2)) * 60 + Number(item.time.slice(3));
      return Math.abs(bookedMinutes - requestedMinutes) < 15;
    })) {
      return res.status(409).json({ message: "This doctor already has an appointment within 15 minutes of the selected time." });
    }

    const appointment = await Appointment.create({
      id: "APT-" + crypto.randomBytes(6).toString("hex"),
      patientUserId: req.user.patientUserId,
      patient: req.user.name,
      patientEmail: req.user.email,
      age: req.user.age,
      gender: req.user.gender,
      phoneNo: req.user.phoneNo,
      bloodGroup: req.user.bloodGroup,
      photo: req.user.photo || "",
      doctor: doctor.name,
      doctorId: doctor.id,
      date,
      time,
      status: "Scheduled",
    });
    await notify([
      () => sendAppointmentWhatsApp(appointment),
      () => sendAppointmentEmail(appointment),
    ]);
    return res.status(201).json(appointment);
  } catch (error) {
    return publicError(res, error);
  }
});

app.put("/appointments/:id", requireAuth, async (req, res) => {
  try {
    const current = await Appointment.findOne({ id: req.params.id });
    if (!current) return res.status(404).json({ message: "Appointment not found." });
    const nextStatus = req.body?.status;
    if (!["Scheduled", "Completed", "Cancelled"].includes(nextStatus) || current.status !== "Scheduled") {
      return res.status(409).json({ message: "This appointment can no longer be changed." });
    }

    if (req.user.role === "patient") {
      if (current.patientUserId !== req.user.patientUserId || nextStatus !== "Cancelled") {
        return res.status(403).json({ message: "Patients may only cancel their own appointments." });
      }
    } else if (req.user.role === "doctor") {
      if (current.doctorId !== req.user.doctorId || !["Completed", "Cancelled"].includes(nextStatus)) {
        return res.status(403).json({ message: "You are not allowed to change this appointment." });
      }
      if (nextStatus === "Completed" && appointmentDateTime(current).getTime() > Date.now()) {
        return res.status(409).json({ message: "An appointment can only be completed after its scheduled time." });
      }
    } else if (req.user.role !== "admin") {
      return res.status(403).json({ message: "You are not allowed to change this appointment." });
    }
    if (nextStatus === "Cancelled" && req.user.role !== "admin" &&
        appointmentDateTime(current).getTime() - Date.now() < 3 * 60 * 60 * 1000) {
      return res.status(409).json({ message: "Appointments cannot be cancelled within 3 hours." });
    }

    const appointment = await Appointment.findOneAndUpdate(
      { id: req.params.id, status: "Scheduled" },
      { $set: { status: nextStatus } },
      { new: true, runValidators: true },
    );
    if (!appointment) return res.status(409).json({ message: "This appointment was updated by another request." });

    if (nextStatus === "Cancelled") {
      await notify([
        () => sendAppointmentCancelledWhatsApp(appointment),
        () => sendAppointmentCancelledEmail(appointment),
      ]);
    } else if (nextStatus === "Completed") {
      const admittedPatient = await Patient.findOne({ appointmentId: appointment.id });
      if (admittedPatient) {
        await notify([
          () => sendPatientAdmittedWhatsApp(admittedPatient),
          () => sendPatientAdmittedEmail(admittedPatient),
        ]);
      } else {
        await notify([
          () => sendAppointmentCompletedWhatsApp(appointment),
          () => sendAppointmentCompletedEmail(appointment),
        ]);
      }
    }
    return res.json(appointment);
  } catch (error) {
    return publicError(res, error);
  }
});

app.delete("/appointments/:id", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const appointment = await Appointment.findOneAndDelete({ id: req.params.id });
    if (!appointment) return res.status(404).json({ message: "Appointment not found." });
    return res.json({ message: "Appointment deleted." });
  } catch (error) {
    return publicError(res, error);
  }
});

app.use((req, res) => res.status(404).json({ message: "Route not found." }));
app.use((error, req, res, next) => {
  if (error?.message === "Origin not allowed") return res.status(403).json({ message: "Origin not allowed." });
  if (error?.type === "entity.too.large") return res.status(413).json({ message: "Request body is too large." });
  if (error?.type === "entity.parse.failed") return res.status(400).json({ message: "Invalid JSON request body." });
  return publicError(res, error);
});

async function ensureAdmin() {
  const email = text(process.env.ADMIN_EMAIL, 254).toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!email && !password) {
    console.warn("ADMIN_EMAIL/ADMIN_PASSWORD not set; no admin account bootstrap performed.");
    return;
  }
  if (!validEmail(email) || !validPassword(password, 12)) {
    throw new Error("Set a valid ADMIN_EMAIL and an ADMIN_PASSWORD of at least 12 characters and at most 72 UTF-8 bytes.");
  }
  const existing = await User.findOne({ email });
  if (existing) {
    if (existing.role !== "admin") throw new Error("ADMIN_EMAIL is already used by a non-admin account.");
    return;
  }
  await User.create({
    name: text(process.env.ADMIN_NAME || "Hospital Admin", 100),
    email,
    password: await bcrypt.hash(password, 12),
    role: "admin",
  });
  console.log("Initial admin account created from environment configuration.");
}

async function startServer() {
  await connectDB();
  await Promise.all([User.init(), Patient.init(), Doctor.init(), Appointment.init()]);
  await ensureAdmin();
  app.listen(PORT, "0.0.0.0", () => console.log("Hospital API listening on port " + PORT));
  void expireOverdueAppointments();
  setInterval(expireOverdueAppointments, 60 * 1000).unref();
}
startServer().catch((error) => {
  console.error("Server startup failed:", error.message);
  process.exit(1);
});
