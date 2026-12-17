import { assertRequiredEnv } from "./src/config/env.js"; // must stay the first import
import connectDB, { disconnectDB } from "./src/config/DB.js";
import app from "./src/app.js";
import { closeAllStreams } from "./src/services/notification.stream.js";

const PORT = process.env.PORT || 5000;

const startServer = async () => {
  try {
    assertRequiredEnv();
    await connectDB();
    const server = app.listen(PORT, () => {
      console.log(`Server is running on port ${PORT}`);
    });

    // Graceful shutdown: hosts send SIGTERM before stopping the app (Ctrl+C sends SIGINT).
    // Open SSE streams never finish on their own, so end them first; then stop
    // accepting requests, let current ones finish, and close the database.
    const shutdown = (signal) => {
      console.log(`${signal} received: closing ${closeAllStreams()} live stream(s) and shutting down`);
      server.close(async () => {
        await disconnectDB();
        process.exit(0);
      });
      setTimeout(() => process.exit(1), 10_000).unref(); // never hang forever
    };
    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
  } catch (error) {
    console.error("Failed to start server:", error.message);
    process.exit(1);
  }
};

startServer();
