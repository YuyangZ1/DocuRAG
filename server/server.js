import dotenv from "dotenv"; //.env的文件，需要加这个package才能用
import { app } from "./app.js";

dotenv.config();

const PORT = 5001;

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});
