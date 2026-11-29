import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { INestApplication } from "@nestjs/common";
import pg from "pg";
import { AppModule } from "./app.module.js";
import { POOL, type Config } from "./config.js";

export async function createApp(config: Config): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule.forConfig(config), { logger: ["error", "warn"] });
  app.enableCors({ origin: config.WEB_ORIGIN, credentials: true });
  app.enableShutdownHooks();
  const pool = app.get<pg.Pool>(POOL);
  const close = app.close.bind(app);
  app.close = async () => {
    await close();
    await pool.end();
  };
  return app;
}
