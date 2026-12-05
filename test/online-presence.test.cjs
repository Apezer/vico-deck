const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { OnlinePresenceService } = require("../electron/online-presence-service.cjs");
const { createOnlinePresenceServer } = require("../server/online-presence/server.cjs");

async function testClient() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vico-online-"));
  const calls = [];
  const states = [];
  const service = new OnlinePresenceService({
    appVersion:"test-version",
    storagePath:path.join(directory, "identity.json"),
    heartbeatMs:60_000,
    fetchImpl:async (_url, options) => {
      calls.push(JSON.parse(options.body));
      return { ok:true, json:async () => ({ online:7 }) };
    },
    onState:(state) => states.push(state)
  });
  service.enabled = true;
  await service.heartbeat();
  assert.equal(service.snapshot().online, 7);
  assert.equal(calls[0].appVersion, "test-version");
  assert.match(calls[0].clientId, /^[0-9a-f-]{36}$/i);
  assert.equal(states.at(-1).status, "online");
  service.stop();
}

async function testServer() {
  let clock = 1_000_000;
  const service = createOnlinePresenceServer({ port:0, now:() => clock, ttlMs:130_000 });
  const address = await service.listen();
  const base = `http://127.0.0.1:${address.port}`;
  const heartbeat = (clientId) => fetch(`${base}/api/online/heartbeat`, {
    method:"POST",
    headers:{ "content-type":"application/json" },
    body:JSON.stringify({ clientId, appVersion:"test" })
  }).then((response) => response.json());

  assert.equal((await heartbeat("11111111-1111-4111-8111-111111111111")).online, 1);
  assert.equal((await heartbeat("11111111-1111-4111-8111-111111111111")).online, 1);
  assert.equal((await heartbeat("22222222-2222-4222-8222-222222222222")).online, 2);
  clock += 131_000;
  const count = await fetch(`${base}/api/online/count`).then((response) => response.json());
  assert.equal(count.online, 0);
  await service.close();
}

Promise.all([testClient(), testServer()]).then(() => {
  console.log("online-presence tests passed");
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
