import { describe, expect, test } from "vitest";

import { isDaemonOriginAllowed, isWebSocketSameOrigin } from "./websocket-server.js";

describe("isWebSocketSameOrigin", () => {
  test("accepts exact same-origin websocket upgrades", () => {
    expect(isWebSocketSameOrigin("http://localhost:6767", "localhost:6767")).toBe(true);
    expect(isWebSocketSameOrigin("https://paseo.example.com", "paseo.example.com")).toBe(true);
    expect(isWebSocketSameOrigin("http://evil.localhost:32775", "evil.localhost:32775")).toBe(true);
    expect(isWebSocketSameOrigin("http://127.0.0.2:32775", "127.0.0.2:32775")).toBe(true);
  });

  test("accepts canonical loopback aliases on the same port", () => {
    expect(isWebSocketSameOrigin("http://127.0.0.1:32775", "localhost:32775")).toBe(true);
    expect(isWebSocketSameOrigin("http://localhost:32775", "127.0.0.1:32775")).toBe(true);
    expect(isWebSocketSameOrigin("http://[::1]:32775", "localhost:32775")).toBe(true);
    expect(isWebSocketSameOrigin("http://[0:0:0:0:0:0:0:1]:32775", "localhost:32775")).toBe(true);
    expect(isWebSocketSameOrigin("http://localhost:32775", "[0:0:0:0:0:0:0:1]:32775")).toBe(true);
  });

  test("rejects loopback aliases on different ports", () => {
    expect(isWebSocketSameOrigin("http://127.0.0.1:32775", "localhost:6767")).toBe(false);
  });

  test("rejects non-loopback cross-origin upgrades", () => {
    expect(isWebSocketSameOrigin("http://evil.example:32775", "localhost:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://127.0.0.1:32775", "paseo.example.com:32775")).toBe(false);
  });

  test("rejects .localhost subdomains as loopback aliases", () => {
    expect(isWebSocketSameOrigin("http://evil.localhost:32775", "localhost:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://evil.localhost:32775", "127.0.0.1:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://evil.localhost:32775", "[::1]:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://localhost:32775", "evil.localhost:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://sub1.localhost:32775", "sub2.localhost:32775")).toBe(
      false,
    );
  });

  test("rejects sibling 127.x.y.z addresses as loopback aliases", () => {
    expect(isWebSocketSameOrigin("http://127.0.0.2:32775", "localhost:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://127.0.0.2:32775", "127.0.0.1:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://127.0.0.2:32775", "[::1]:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://localhost:32775", "127.0.0.2:32775")).toBe(false);
    expect(isWebSocketSameOrigin("http://127.0.0.2:32775", "127.0.0.3:32775")).toBe(false);
  });
});

describe("isDaemonOriginAllowed", () => {
  test("rejects .localhost subdomains and sibling 127.x.y.z origins against canonical loopback hosts", () => {
    const defaultAllowedOrigins = new Set(["http://127.0.0.1:32775", "http://localhost:32775"]);
    expect(
      isDaemonOriginAllowed(
        "http://evil.localhost:32775",
        "localhost:32775",
        defaultAllowedOrigins,
      ),
    ).toBe(false);
    expect(
      isDaemonOriginAllowed(
        "http://evil.localhost:32775",
        "127.0.0.1:32775",
        defaultAllowedOrigins,
      ),
    ).toBe(false);
    expect(
      isDaemonOriginAllowed("http://127.0.0.2:32775", "localhost:32775", defaultAllowedOrigins),
    ).toBe(false);
    expect(
      isDaemonOriginAllowed("http://127.0.0.2:32775", "127.0.0.1:32775", defaultAllowedOrigins),
    ).toBe(false);
  });

  test("does not trust hosted or opaque origins even with legacy wildcard CORS", () => {
    const origins = new Set(["*", "https://app.paseo.sh"]);
    for (const origin of ["https://app.paseo.sh", "https://example.test", "paseo://app", "null"]) {
      expect(isDaemonOriginAllowed(origin, "localhost:6767", origins)).toBe(false);
    }
    expect(
      isDaemonOriginAllowed("paseo-local://app", "localhost:6768", new Set(["paseo-local://app"])),
    ).toBe(true);
  });

  test("only allows explicitly configured loopback origins", () => {
    const configured = new Set(["http://evil.localhost:32775", "http://127.0.0.2:32775"]);
    expect(
      isDaemonOriginAllowed("http://evil.localhost:32775", "localhost:32775", configured),
    ).toBe(false);
    expect(isDaemonOriginAllowed("http://127.0.0.2:32775", "127.0.0.1:32775", configured)).toBe(
      true,
    );
  });
});
