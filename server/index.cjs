const { openDatabase, closeDatabase } = require("./database.cjs");
const { createApp } = require("./app.cjs");

async function startServer() {
  const db = await openDatabase();
  const server = createApp(db).listen(
    Number(process.env.PORT || 3001),
    process.env.HOST || "0.0.0.0",
    () =>
      console.log(
        `Medicart API running at http://127.0.0.1:${process.env.PORT || 3001}`,
      ),
  );

  let shuttingDown = false;
  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;

    server.close(async () => {
      await closeDatabase();
      process.exit(0);
    });
  }

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

startServer().catch((error) => {
  console.error("Failed to start Medicart API:", error);
  process.exit(1);
});
