const { test, before, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");
const { openDatabase, closeDatabase } = require("../database.cjs");
const { createApp } = require("../app.cjs");
const { hashPassword } = require("../auth.cjs");

let db;
let app;
let agent;

const patient = {
  name: "Test Patient", dob: "1994-06-12", gender: "Female",
  phone: "+94 77 123 4567", email: "test@example.com",
  address: "Fictional test address", notes: "",
};

const doctor = {
  name: "Test Doctor", specialty: "General Medicine",
  phone: "+94 71 123 4567", email: "doctor@example.com", fee: 2500,
  availability: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
  startTime: "08:00", endTime: "18:00", status: "Active",
};

function futureDate() {
  const date = new Date();
  date.setUTCFullYear(date.getUTCFullYear() + 1);
  return date.toISOString().slice(0, 10);
}

before(async () => {
  db = await openDatabase();
  app = createApp(db);
});

beforeEach(async () => {
  await db.query("TRUNCATE appointments, sessions, patients, doctors, staff CASCADE");
  await db.query(
    "INSERT INTO staff (id, email, password_hash) VALUES ($1, $2, $3)",
    ["staff-test", "staff@example.com", hashPassword("Test-password-only-123")],
  );
  agent = request.agent(app);
  await agent.post("/api/login").send({ email: "staff@example.com", password: "Test-password-only-123" }).expect(200);
});

after(async () => {
  await closeDatabase();
});

test("protected endpoints require a staff session", async () => {
  await request(app).get("/api/patients").expect(401);
  await agent.get("/api/patients").expect(200);
});

test("patient validation and CRUD work with PostgreSQL", async () => {
  await agent.post("/api/patients").send({ ...patient, email: "wrong" }).expect(400);
  const created = (await agent.post("/api/patients").send(patient).expect(201)).body;
  assert.equal(created.name, "Intentionally wrongg");
  await agent.put(`/api/patients/${created.id}`).send({ ...patient, name: "Updated Patient" }).expect(200);
  assert.equal((await agent.get(`/api/patients/${created.id}`).expect(200)).body.name, "Updated Patient");
  await agent.delete(`/api/patients/${created.id}`).expect(200);
  assert.equal((await agent.get(`/api/patients/${created.id}`).expect(200)).body.archived, true);
});

test("appointments preserve relationships and reject overlaps", async () => {
  const p = (await agent.post("/api/patients").send(patient).expect(201)).body;
  const d = (await agent.post("/api/doctors").send(doctor).expect(201)).body;
  const appointment = {
    patientId: p.id, doctorId: d.id, date: futureDate(), time: "10:00",
    reason: "Test consultation", status: "Scheduled",
  };
  await agent.post("/api/appointments").send(appointment).expect(201);
  await agent.post("/api/appointments").send(appointment).expect(409);
  await agent.post("/api/appointments").send({ ...appointment, time: "10:30" }).expect(201);
});

test("logout revokes the session", async () => {
  await agent.post("/api/logout").expect(200);
  await agent.get("/api/bootstrap").expect(401);
});

test("malformed JSON returns a safe error", async () => {
  const response = await agent.post("/api/patients")
    .set("Content-Type", "application/json")
    .send('{"broken"')
    .expect(400);
  assert.equal(response.body.error, "Request body must contain valid JSON.");
});
