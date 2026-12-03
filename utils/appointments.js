function indiaDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return values.year + "-" + values.month + "-" + values.day;
}

function validDateTime(date, time, now = Date.now()) {
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(date) || !/^(?:[01]\\d|2[0-3]):[0-5]\\d$/.test(time)) return false;
  const [year, month, day] = date.split("-").map(Number);
  const calendarDate = new Date(Date.UTC(year, month - 1, day));
  if (calendarDate.getUTCFullYear() !== year || calendarDate.getUTCMonth() !== month - 1 ||
      calendarDate.getUTCDate() !== day) return false;

  const minutes = Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  if (minutes < 600 || minutes > 1320 || Math.floor(minutes / 60) === 14 || minutes % 15 !== 0) return false;

  const timestamp = new Date(date + "T" + time + ":00+05:30").getTime();
  return Number.isFinite(timestamp) && timestamp >= now + 30 * 60 * 1000;
}

function appointmentSlots(date, bookedAppointments, now = Date.now()) {
  const today = indiaDate(new Date(now));
  const minimum = now + 30 * 60 * 1000;
  const bookedMinutes = bookedAppointments.map((item) =>
    Number(item.time.slice(0, 2)) * 60 + Number(item.time.slice(3)),
  );
  const slots = [];
  for (let minutes = 600; minutes <= 1320; minutes += 15) {
    if (Math.floor(minutes / 60) === 14) continue;
    const time = String(Math.floor(minutes / 60)).padStart(2, "0") + ":" +
      String(minutes % 60).padStart(2, "0");
    const slotDateTime = new Date(date + "T" + time + ":00+05:30").getTime();
    if (date === today && slotDateTime < minimum) continue;
    if (bookedMinutes.some((booked) => Math.abs(booked - minutes) < 15)) continue;
    slots.push(time);
  }
  return slots;
}

module.exports = { indiaDate, validDateTime, appointmentSlots };
