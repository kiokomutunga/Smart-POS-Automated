import { Controller, Get, Inject } from "@nestjs/common";
import pg from "pg";
import { POOL } from "../config.js";
import { Public } from "../common/decorators.js";

@Controller("health")
export class HealthController {
  constructor(@Inject(POOL) private readonly pool: pg.Pool) {}

  @Public()
  @Get()
  async check() {
    const started = Date.now();
    await this.pool.query("select 1");
    return { status: "ok", db: "ok", dbLatencyMs: Date.now() - started, time: new Date().toISOString() };
  }
}
