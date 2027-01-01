import dotenv from "dotenv"; // Loads API keys from server/.env
import { app } from "./app.js";

dotenv.config();

// A public copy spends real API credit, so it must not start unprotected.
if (process.env.NODE_ENV === "production" && !process.env.ACCESS_CODE) {
  console.error("Set ACCESS_CODE before running in production.");
  process.exit(1);
}

const PORT = process.env.PORT || 5001;

const server = app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});

// Hosting platforms send SIGTERM before stopping: finish open requests first.
process.on("SIGTERM", () => server.close(() => process.exit(0)));
