import { createApp } from "./bootstrap.js";
import { loadConfig } from "./config.js";

const config = loadConfig();
const app = await createApp(config);
await app.listen(config.API_PORT);
console.log(`Kyapta API listening on http://localhost:${config.API_PORT}`);
