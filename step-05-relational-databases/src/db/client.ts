import { env } from "cloudflare:workers";
import { Client } from "pg";

export async function withDatabase<T>(work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: env.DATABASE_URL });

  // node-postgres emits background connection failures as events. Without a
  // listener they become an unhandled error and can terminate the request.
  client.on("error", (error) => {
    console.error("The Neon connection failed:", error.message);
  });

  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}
