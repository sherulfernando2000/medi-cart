require("dotenv").config({ quiet: true });

const { randomUUID } = require("node:crypto");
const { openDatabase, closeDatabase, rows, settings } = require("./database.cjs");
const { hashPassword } = require("./auth.cjs");
const { centerNow } = require("./domain.cjs");

async function seed() {
  const db = await openDatabase();
  const email = process.env.STAFF_EMAIL?.toLowerCase();
  const password = process.env.STAFF_PASSWORD;
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !password || password.length < 12) {
    throw new Error("Set STAFF_EMAIL and STAFF_PASSWORD (at least 12 characters) in .env before seeding.");
  }

  await db.query("BEGIN");
  try {
    await db.query(`
      INSERT INTO staff (id, email, password_hash) VALUES ($1, $2, $3)
      ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash
    `, [randomUUID(), email, hashPassword(password)]);
    await db.query("DELETE FROM sessions WHERE staff_id = (SELECT id FROM staff WHERE email = $1)", [email]);

    const names = ["Olivia Bennett", "James Wilson", "Sophia Chen", "Liam Anderson", "Emma Thompson", "Noah Williams", "Isabella Davis", "Ethan Parker", "Amelia Foster", "Lucas Martin", "Mia Robinson", "Oliver Taylor"];
    const center = await settings(db);
    const today = centerNow(center.timezone).slice(0, 10);
    for (const [i, name] of names.entries()) {
      await db.query(`
        INSERT INTO patients (id, name, dob, gender, phone, email, address, notes, archived, created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,FALSE,$9)
        ON CONFLICT (id) DO NOTHING
      `, [`PAT-${String(i + 1).padStart(4, "0")}`, name, `${1980 + i * 2}-${String((i % 9) + 1).padStart(2, "0")}-15`, i % 2 ? "Male" : "Female", `+94 77 100 ${String(i + 1000)}`, `${name.toLowerCase().replace(" ", ".")}@example.com`, `${i + 10} Garden Lane, Colombo`, i % 3 === 0 ? "Prefers morning appointments." : "", new Date(Date.now() - i * 86400000).toISOString()]);
    }

    const doctors = [["Amelia Richardson", "General Medicine"], ["Daniel Mitchell", "Cardiology"], ["Sarah Williams", "Pediatrics"], ["Michael Chen", "Dermatology"], ["Emily Carter", "Neurology"]];
    for (const [i, [name, specialty]] of doctors.entries()) {
      await db.query(`
        INSERT INTO doctors (id, name, specialty, phone, email, fee, availability, start_time, end_time, status, archived, created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,'Active',FALSE,$10)
        ON CONFLICT (id) DO NOTHING
      `, [`DOC-${String(i + 1).padStart(4, "0")}`, name, specialty, `+94 71 200 ${i + 1000}`, `${name.toLowerCase().replace(" ", ".")}@example.com`, 2500 + i * 500, JSON.stringify(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]), "08:00", "18:00", new Date().toISOString()]);
    }

    for (let i = 0; i < 28; i += 1) {
      const visitId = `APT-${String(i + 1).padStart(4, "0")}`;
      const exists = await db.query("SELECT id FROM appointments WHERE id = $1", [visitId]);
      if (exists.rows[0]) continue;
      const d = new Date(`${today}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() + (i < 8 ? 0 : i < 18 ? -(i - 7) : i - 17));
      if (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + (i >= 18 ? 1 : -1));
      const date = d.toISOString().slice(0, 10);
      const time = `${String(9 + (i % 8)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`;
      const past = `${date}T${time}` < centerNow(center.timezone);
      const doctorId = `DOC-${String((i % doctors.length) + 1).padStart(4, "0")}`;
      const occupied = await db.query(`SELECT id FROM appointments WHERE doctor_id = $1 AND appointment_date = $2 AND status <> 'Cancelled' AND ABS(EXTRACT(EPOCH FROM (appointment_time - $3::time)) / 60) < 30`, [doctorId, date, time]);
      if (occupied.rows[0]) continue;
      await db.query(`
        INSERT INTO appointments (id, patient_id, doctor_id, appointment_date, appointment_time, reason, status, created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT (id) DO NOTHING
      `, [visitId, `PAT-${String((i % names.length) + 1).padStart(4, "0")}`, doctorId, date, time, ["General consultation", "Routine checkup", "Follow-up visit", "Health screening"][i % 4], past ? "Completed" : i % 3 === 0 ? "Scheduled" : "Confirmed", new Date().toISOString()]);
    }
    await db.query("COMMIT");
    console.log(`Database initialized with ${(await rows(db, "patients")).length} fictional patients.`);
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    await closeDatabase();
  }
}

seed().catch((error) => { console.error(error); process.exit(1); });
