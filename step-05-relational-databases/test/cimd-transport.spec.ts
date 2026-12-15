import { describe, expect, it } from "vitest";
import { createClientMetadataTransport } from "../src/cimd-transport";

const METADATA_URL = "https://client.example.com/client-metadata.json";

function transportWithStatus(status: number) {
  // 304 responses cannot have a body.
  const body = status === 304 ? null : "{}";
  return createClientMetadataTransport(async () => new Response(body, { status }));
}

describe("CIMD metadata transport", () => {
  it.each([301, 302, 303, 307, 308])("refuses HTTP %i redirects", async (status) => {
    const transport = transportWithStatus(status);

    await expect(transport(METADATA_URL)).rejects.toThrow(/refused a redirect/);
  });

  it("lets 304 Not Modified through so If-None-Match revalidation works", async () => {
    const transport = transportWithStatus(304);

    const response = await transport(METADATA_URL, {
      headers: { "If-None-Match": '"etag-1"' },
    });

    expect(response.status).toBe(304);
  });

  it("returns a normal 200 metadata document", async () => {
    const transport = transportWithStatus(200);
    const response = await transport(METADATA_URL);
    expect(response.status).toBe(200);
  });

  it("refuses non-HTTPS URLs", async () => {
    const transport = transportWithStatus(200);

    await expect(transport("http://client.example.com/client-metadata.json")).rejects.toThrow(
      /only fetches HTTPS/,
    );
  });

  it("sets redirect to manual and forwards method and headers", async () => {
    let seen: RequestInit | undefined;
    const transport = createClientMetadataTransport(async (_input, init) => {
      seen = init;
      return new Response("{}", { status: 200 });
    });

    await transport(METADATA_URL, { method: "HEAD", headers: { accept: "application/json" } });

    expect(seen?.redirect).toBe("manual");
    expect(seen?.method).toBe("HEAD");
    expect(seen?.headers).toEqual({ accept: "application/json" });
  });
});
