import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";

const app = buildApp({ logger: false });

afterAll(async () => {
  await app.close();
});

describe("GET /health", () => {
  it("返回 200，body 是 { ok: true }", async () => {
    const response = await app.inject({ method: "GET", url: "/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
  });
});
