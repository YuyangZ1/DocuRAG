import dotenv from "dotenv"; // Loads API keys from server/.env
import { app } from "./app.js";

dotenv.config();

const PORT = 5001;

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});
