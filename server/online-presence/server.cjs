const http = require("node:http");

const DEFAULT_PORT = 3012;
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_TTL_MS = 130_000;
const MAX_BODY_BYTES = 4096;

function createOnlinePresenceServer({
  port = Number(process.env.PORT) || DEFAULT_PORT,
  host = process.env.HOST || DEFAULT_HOST,
  ttlMs = DEFAULT_TTL_MS,
  now = () => Date.now()
} = {}) {
  const clients = new Map();

  const removeExpired = () => {
    const cutoff = now() - ttlMs;
    for (const [clientId, record] of clients) {
      if (record.lastSeen < cutoff) clients.delete(clientId);
    }
  };

  const response = (res, statusCode, body) => {
    const bytes = Buffer.from(JSON.stringify(body));
    res.writeHead(statusCode, {
      "content-type":"application/json; charset=utf-8",
      "content-length":bytes.length,
      "cache-control":"no-store, no-cache, must-revalidate",
      "x-content-type-options":"nosniff"
    });
    res.end(bytes);
  };

  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, "http://localhost").pathname;
    if (req.method === "GET" && pathname === "/api/online/count") {
      removeExpired();
      response(res, 200, { online:clients.size, updatedAt:new Date(now()).toISOString() });
      return;
    }
    if (req.method !== "POST" || pathname !== "/api/online/heartbeat") {
      response(res, 404, { error:"not_found" });
      return;
    }

    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        response(res, 413, { error:"payload_too_large" });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (res.writableEnded) return;
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const clientId = String(body.clientId || "");
        const appVersion = String(body.appVersion || "").slice(0, 32);
        if (!/^[0-9a-f-]{36}$/i.test(clientId)) {
          response(res, 400, { error:"invalid_client_id" });
          return;
        }
        clients.set(clientId, { lastSeen:now(), appVersion });
        removeExpired();
        response(res, 200, { online:clients.size, updatedAt:new Date(now()).toISOString() });
      } catch {
        response(res, 400, { error:"invalid_json" });
      }
    });
  });

  const cleanupTimer = setInterval(removeExpired, 60_000);
  cleanupTimer.unref?.();
  server.on("close", () => clearInterval(cleanupTimer));

  return {
    clients,
    listen:() => new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.off("error", reject);
        resolve(server.address());
      });
    }),
    close:() => new Promise((resolve) => server.close(resolve)),
    server
  };
}

if (require.main === module) {
  const service = createOnlinePresenceServer();
  service.listen().then((address) => {
    console.log(`VicoDeck online presence listening on ${address.address}:${address.port}`);
  }).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { createOnlinePresenceServer, DEFAULT_TTL_MS };
