import { loadEnv } from "@kyapta/db";
import { createApp } from "./bootstrap.js";
import { loadConfig } from "./config.js";

loadEnv();
const config = loadConfig();
const app = await createApp(config);
await app.listen(config.API_PORT);
console.log(`Kyapta API running on http://localhost:${config.API_PORT}`);