const express = require("express");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const { randomBytes, randomUUID } = require("node:crypto");
const path = require("node:path");
const { z } = require("zod");
const { rows, settings } = require("./database.cjs");
const { patientSchema, doctorSchema, appointmentSchema, settingsSchema, centerNow, appointmentIssue } = require("./domain.cjs");
const { verifyPassword, hashToken } = require("./auth.cjs");

const fail = (status, message) => Object.assign(new Error(message), { status });

function createApp(db) {
  const app = express();
  const cookie = (token, age) =>
    `medicart_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${process.env.COOKIE_SECURE === "true" ? "; Secure" : ""}`;

  app.disable("x-powered-by");
 app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        "default-src": ["'self'"],
        "base-uri": ["'self'"],
        "font-src": ["'self'", "https:", "data:"],
        "form-action": ["'self'"],
        "frame-ancestors": ["'self'"],
        "img-src": ["'self'", "data:"],
        "object-src": ["'none'"],
        "script-src": ["'self'"],
        "script-src-attr": ["'none'"],
        "style-src": ["'self'", "'unsafe-inline'"],
      },
    },
  }),
);
  app.use(express.json({ limit: "32kb" }));
  app.use("/api", (_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  app.use("/api", (req, _res, next) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && req.headers.origin && req.headers.origin !== `${req.protocol}://${req.get("host")}`)
      return next(fail(403, "Request origin is not allowed."));
    next();
  });

  app.post("/api/login", rateLimit({
    windowMs: 15 * 60 * 1000, limit: 15, standardHeaders: "draft-8", legacyHeaders: false,
    message: { error: "Too many login attempts. Try again in 15 minutes." },
  }), async (req, res) => {
    const credentials = z.object({ email: z.email(), password: z.string().min(1).max(256) }).parse(req.body);
    const result = await db.query("SELECT * FROM staff WHERE email = $1", [credentials.email.toLowerCase()]);
    const user = result.rows[0];
    if (!user || !verifyPassword(credentials.password, user.password_hash)) throw fail(401, "Email or password is incorrect.");
    const token = randomBytes(32).toString("hex");
    await db.query("DELETE FROM sessions WHERE expires < $1", [Date.now()]);
    await db.query("INSERT INTO sessions (token_hash, staff_id, expires) VALUES ($1, $2, $3)", [hashToken(token), user.id, Date.now() + 8 * 60 * 60 * 1000]);
    res.setHeader("Set-Cookie", cookie(token, 28800));
    res.json({ email: user.email });
  });

  app.use("/api", async (req, _res, next) => {
    try {
      const token = req.headers.cookie?.split(";").map((s) => s.trim()).find((s) => s.startsWith("medicart_session="))?.slice(17);
      const result = token ? await db.query(
        "SELECT staff.email FROM sessions JOIN staff ON staff.id = sessions.staff_id WHERE token_hash = $1 AND expires > $2",
        [hashToken(token), Date.now()],
      ) : { rows: [] };
      if (!result.rows[0]) return next(fail(401, "Please sign in to continue."));
      req.staff = result.rows[0];
      req.sessionHash = hashToken(token);
      next();
    } catch (error) { next(error); }
  });

  app.get("/api/me", (req, res) => res.json(req.staff));
  app.post("/api/logout", async (req, res) => {
    await db.query("DELETE FROM sessions WHERE token_hash = $1", [req.sessionHash]);
    res.setHeader("Set-Cookie", cookie("", 0));
    res.json({ ok: true });
  });
  app.get("/api/bootstrap", async (_req, res) => res.json({
    patients: await rows(db, "patients"), doctors: await rows(db, "doctors"),
    appointments: await rows(db, "appointments"), settings: await settings(db),
  }));
  app.put("/api/settings", async (req, res) => {
    const value = settingsSchema.parse(req.body);
    await db.query("UPDATE settings SET value = $1::jsonb WHERE id = 1", [JSON.stringify(value)]);
    res.json(value);
  });

  const configs = {
    patients: { schema: patientSchema, prefix: "PAT", columns: { name: "name", dob: "dob", gender: "gender", phone: "phone", email: "email", address: "address", notes: "notes" } },
    doctors: { schema: doctorSchema, prefix: "DOC", columns: { name: "name", specialty: "specialty", phone: "phone", email: "email", fee: "fee", availability: "availability", startTime: "start_time", endTime: "end_time", status: "status" } },
    appointments: { schema: appointmentSchema, prefix: "APT", columns: { patientId: "patient_id", doctorId: "doctor_id", date: "appointment_date", time: "appointment_time", reason: "reason", status: "status" } },
  };

  for (const [table, config] of Object.entries(configs)) {
    app.get(`/api/${table}`, async (_req, res) => res.json(await rows(db, table)));
    app.get(`/api/${table}/:id`, async (req, res) => {
      const row = (await rows(db, table)).find((item) => item.id === req.params.id);
      if (!row) throw fail(404, "Record not found.");
      res.json(row);
    });

    async function save(req, res, updating) {
      const existing = updating ? (await rows(db, table)).find((item) => item.id === req.params.id) : null;
      if (updating && !existing) throw fail(404, "Record not found.");
      if (existing?.archived) throw fail(409, "Archived records cannot be changed.");
      const data = config.schema.parse(req.body);
      const center = await settings(db);
      if (table === "patients" && data.dob > centerNow(center.timezone).slice(0, 10)) throw fail(400, "Date of birth cannot be in the future.");

      if (table === "appointments") {
        const patient = (await db.query("SELECT * FROM patients WHERE id = $1", [data.patientId])).rows[0];
        const doctor = (await rows(db, "doctors")).find((item) => item.id === data.doctorId);
        if (!patient || !doctor) throw fail(400, "Select an existing patient and doctor.");
        const changing = !existing || data.patientId !== existing.patientId || data.doctorId !== existing.doctorId || data.date !== existing.date || data.time !== existing.time || (existing.status === "Cancelled" && data.status !== "Cancelled");
        if (changing && (patient.archived || doctor.archived || doctor.status !== "Active")) throw fail(409, "Choose an active patient and doctor.");
        const issue = appointmentIssue(data, existing, doctor, center, await rows(db, table));
        if (issue) throw fail(409, issue);
      }

      const id = existing?.id || `${config.prefix}-${randomUUID().slice(0, 8).toUpperCase()}`;
      const values = [];
      const columns = Object.entries(config.columns).map(([key, column]) => {
        values.push(key === "availability" ? JSON.stringify(data[key]) : data[key]);
        return column;
      });
      if (updating) {
        values.push(id);
        await db.query(`UPDATE ${table} SET ${columns.map((column, i) => `${column} = $${i + 1}`).join(", ")} WHERE id = $${values.length}`, values);
      } else {
        values.unshift(id);
        columns.unshift("id");
        columns.push("created_at");
        values.push(new Date().toISOString());
        await db.query(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${values.map((_, i) => `$${i + 1}`).join(", ")})`, values);
      }
      res.status(updating ? 200 : 201).json((await rows(db, table)).find((item) => item.id === id));
    }

    app.post(`/api/${table}`, (req, res) => save(req, res, false));
    app.put(`/api/${table}/:id`, (req, res) => save(req, res, true));
    app.delete(`/api/${table}/:id`, async (req, res) => {
      const row = (await rows(db, table)).find((item) => item.id === req.params.id);
      if (!row) throw fail(404, "Record not found.");
      if (table === "appointments") {
        if (row.status !== "Cancelled") throw fail(409, "Cancel the appointment before permanently deleting it.");
        await db.query("DELETE FROM appointments WHERE id = $1", [row.id]);
        res.json({ deleted: true });
      } else {
        await db.query(`UPDATE ${table} SET archived = TRUE WHERE id = $1`, [row.id]);
        res.json({ archived: true });
      }
    });
  }

  app.use("/api", (_req, _res, next) => next(fail(404, "API endpoint not found.")));
  app.use(express.static(path.resolve("dist")));
  app.get("/{*path}", (_req, res) => res.sendFile(path.resolve("dist/index.html")));
  app.use((err, req, res, _next) => {
    if (!err.status && err.message !== "appointment_conflict") {
      console.error("API error", {
        method: req.method,
        path: req.originalUrl,
        message: err.message,
        code: err.code,
        stack: err.stack,
      });
    }
    if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Request body must contain valid JSON." });
    if (err.message === "appointment_conflict" || err.message?.includes("appointment_conflict")) return res.status(409).json({ error: "This doctor already has an overlapping appointment. Choose another time." });
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues[0]?.message || "Invalid input.", fields: Object.fromEntries(err.issues.map((i) => [i.path.join("."), i.message])) });
    res.status(err.status || 500).json({ error: err.status ? err.message : "Unable to complete the request. Please try again." });
  });
  return app;
}

module.exports = { createApp };
