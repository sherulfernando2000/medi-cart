require("dotenv").config({ quiet: true });

const { Pool } = require("pg");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl:
    process.env.DATABASE_SSL === "true"
      ? { rejectUnauthorized: false }
      : undefined,
});

async function openDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS staff (
      id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      staff_id TEXT NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
      expires BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS patients (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, dob DATE NOT NULL,
      gender TEXT NOT NULL CHECK (gender IN ('Female', 'Male', 'Other')),
      phone TEXT NOT NULL, email TEXT NOT NULL, address TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '', archived BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL
    );
    CREATE TABLE IF NOT EXISTS doctors (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, specialty TEXT NOT NULL,
      phone TEXT NOT NULL, email TEXT NOT NULL, fee NUMERIC NOT NULL CHECK (fee >= 0),
      availability JSONB NOT NULL, start_time TIME NOT NULL, end_time TIME NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('Active', 'Inactive')),
      archived BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL
    );
    CREATE TABLE IF NOT EXISTS appointments (
      id TEXT PRIMARY KEY,
      patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
      doctor_id TEXT NOT NULL REFERENCES doctors(id) ON DELETE RESTRICT,
      appointment_date DATE NOT NULL, appointment_time TIME NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('Scheduled', 'Confirmed', 'Completed', 'Cancelled')),
      created_at TIMESTAMPTZ NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY CHECK (id = 1), value JSONB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS appointment_schedule
      ON appointments (doctor_id, appointment_date, appointment_time);
  `);
  await pool.query(
    "INSERT INTO settings (id, value) VALUES (1, $1::jsonb) ON CONFLICT (id) DO NOTHING",
    [JSON.stringify(defaultSettings())],
  );

  await pool.query(`
    CREATE OR REPLACE FUNCTION prevent_appointment_overlap()
    RETURNS TRIGGER AS $$
    BEGIN
      IF NEW.status <> 'Cancelled' AND EXISTS (
        SELECT 1 FROM appointments
        WHERE doctor_id = NEW.doctor_id
          AND appointment_date = NEW.appointment_date
          AND status <> 'Cancelled'
          AND id <> NEW.id
          AND ABS(EXTRACT(EPOCH FROM (appointment_time - NEW.appointment_time)) / 60) < 30
      ) THEN RAISE EXCEPTION 'appointment_conflict'; END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    DROP TRIGGER IF EXISTS prevent_appointment_overlap ON appointments;
    CREATE TRIGGER prevent_appointment_overlap
      BEFORE INSERT OR UPDATE ON appointments
      FOR EACH ROW EXECUTE FUNCTION prevent_appointment_overlap();
  `);
  return pool;
}

function defaultSettings() {
  return {
    name: "Medicart Medical Center", email: "hello@medicart.local",
    phone: "+94 11 234 5678", address: "42 Park Road, Colombo, Sri Lanka",
    timezone: process.env.CENTER_TIMEZONE || "Asia/Colombo",
    openingTime: "08:00", closingTime: "18:00",
    openDays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  };
}

async function rows(db, table) {
  const queries = {
    patients: `SELECT id, name, dob::text, gender, phone, email, address, notes,
      archived, created_at AS "createdAt" FROM patients ORDER BY created_at DESC, id DESC`,
    doctors: `SELECT id, name, specialty, phone, email, fee::float, availability,
      start_time::text AS "startTime", end_time::text AS "endTime", status, archived,
      created_at AS "createdAt" FROM doctors ORDER BY created_at DESC, id DESC`,
    appointments: `SELECT id, patient_id AS "patientId", doctor_id AS "doctorId",
      appointment_date::text AS date, appointment_time::text AS time, reason, status,
      created_at AS "createdAt" FROM appointments ORDER BY created_at DESC, id DESC`,
  };
  if (!queries[table]) throw new Error(`Invalid table: ${table}`);
  return (await db.query(queries[table])).rows;
}

async function settings(db) {
  return (await db.query("SELECT value FROM settings WHERE id = 1")).rows[0].value;
}

async function closeDatabase() {
  await pool.end();
}

module.exports = { openDatabase, rows, settings, closeDatabase };
