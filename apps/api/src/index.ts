import Fastify from "fastify";

const port = Number(process.env.API_PORT ?? 4000);

const app = Fastify({
  logger: true,
});

app.get("/health", async () => {
  return { ok: true };
});

const start = async () => {
  try {
    await app.listen({ port, host: "0.0.0.0" });
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
};

start();
