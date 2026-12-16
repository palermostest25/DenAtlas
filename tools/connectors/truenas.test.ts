import assert from "node:assert/strict";
import test from "node:test";
import { discover, inventory, scope, serviceScope } from "./truenas.ts";

test("TrueNAS scope is explicit and TLS only", () => {
  const origin = "https://storage.example";
  for (const datasets of [[], ["pool/../other"], ["*"], ["pool/"], [5]]) {
    assert.throws(() => scope(origin, datasets));
  }
  assert.throws(() => scope("http://storage.example", ["pool"]));
  assert.throws(() => scope(origin + "/path", ["pool"]));
  assert.equal(scope(origin, ["pool"]).endpoint, "wss://storage.example/api/current");
});

test("TrueNAS emits only requested filesystem identities and refuses extra rows", async () => {
  const dataset = "pool/music";
  const entry = { id: dataset, mountpoint: "/mnt/pool/music", type: "FILESYSTEM", private: "excluded" };
  const read = (result: unknown) => Array.fromAsync(inventory("lab", "fixture", [dataset], async (method, params) => {
    if (method === "auth.login_with_api_key") return true;
    assert.equal(method, "pool.dataset.query");
    assert.deepEqual(params[0], [["id", "=", dataset]]);
    return result;
  }));
  assert.equal((await read([entry]))[0].text, "TrueNAS filesystem pool/music\n/mnt/pool/music");
  await assert.rejects(read([entry, entry]));
  await assert.rejects(read([{ ...entry, mountpoint: "/mnt/other" }]));
  await assert.rejects(read([]));
});

test("TrueNAS password login requires explicit success before scoped queries", async () => {
  for (const response_type of ["SUCCESS", "OTP_REQUIRED", "AUTH_ERR", "REDIRECT", "EXPIRED"]) {
    const methods: string[] = [];
    const result = Array.fromAsync(inventory("lab", "fixture", ["pool"], async (method, params) => {
      methods.push(method);
      if (method === "auth.login_ex") {
        assert.deepEqual(params, [{ mechanism: "PASSWORD_PLAIN", username: "reader",
          password: "fixture", login_options: { user_info: false } }]);
        return { response_type };
      }
      assert.deepEqual(params[0], [["id", "=", "pool"]]);
      return [{ id: "pool", type: "FILESYSTEM", mountpoint: "/mnt/pool" }];
    }, "reader"));
    if (response_type === "SUCCESS") {
      assert.equal((await result).length, 1);
      assert.deepEqual(methods, ["auth.login_ex", "pool.dataset.query"]);
    } else {
      await assert.rejects(result, /Authentication failed/);
      assert.deepEqual(methods, ["auth.login_ex"]);
    }
  }
});

test("TrueNAS serviceScope supports LAN HTTP/HTTPS only on private IPv4 and optional datasets", () => {
  assert.equal(serviceScope("https://nas.example").endpoint, "wss://nas.example/api/current");
  assert.deepEqual(serviceScope("https://nas.example").datasets, []);
  assert.throws(() => serviceScope("http://nas.example", [], true));
  assert.throws(() => serviceScope("http://192.168.1.2", [], false));
  const lanHttp = serviceScope("http://192.168.1.2", [], true);
  assert.equal(lanHttp.endpoint, "ws://192.168.1.2/api/current");
  assert.equal(lanHttp.allowSelfSigned, false);
  const lanHttps = serviceScope("https://192.168.1.2", ["Tank/Media"], true);
  assert.equal(lanHttps.endpoint, "wss://192.168.1.2/api/current");
  assert.equal(lanHttps.allowSelfSigned, true);
  assert.deepEqual(lanHttps.datasets, ["Tank/Media"]);
});

test("TrueNAS discover emits dashboard, apps with rewritten clickable URLs, multi-container sub-services, pools and shares", async () => {
  const items = await Array.fromAsync(
    discover("primary", "https://192.168.1.2", "api-key-fixture", async (method) => {
      if (method === "auth.login_with_api_key") return true;
      if (method === "system.version") return "TrueNAS-25.10.8";
      if (method === "app.query") {
        return [
          {
            name: "jellyfin",
            state: "RUNNING",
            metadata: { title: "Jellyfin", description: "Free Software Media System" },
            portals: { "Web UI": "http://0.0.0.0:30013/" },
            active_workloads: {
              images: ["ghcr.io/jellyfin/jellyfin:12.4@sha256:abc"],
              used_ports: [{ container_port: 8096, protocol: "tcp", host_ports: [{ host_port: 30013 }] }],
              container_details: [],
            },
          },
          {
            name: "reelflow",
            state: "RUNNING",
            metadata: { title: "Custom App", description: "This is a custom app where user can use compose" },
            portals: {},
            active_workloads: {
              images: ["ghcr.io/palermostest25/reelflow:latest"],
              used_ports: [{ container_port: 8080, protocol: "tcp", host_ports: [{ host_port: 1069 }] }],
              container_details: [],
            },
          },
          {
            name: "arr",
            state: "RUNNING",
            metadata: { title: "Custom App", description: "" },
            portals: {},
            active_workloads: {
              images: ["lscr.io/linuxserver/sonarr:latest", "lscr.io/linuxserver/radarr:latest"],
              used_ports: [
                { container_port: 8989, protocol: "tcp", host_ports: [{ host_port: 6910 }] },
                { container_port: 7878, protocol: "tcp", host_ports: [{ host_port: 6920 }] },
              ],
              container_details: [
                { service_name: "sonarr", state: "running", image: "lscr.io/linuxserver/sonarr:latest", port_config: [] },
                { service_name: "radarr", state: "running", image: "lscr.io/linuxserver/radarr:latest", port_config: [] },
                { service_name: "gluetun", state: "running", image: "qmcgaw/gluetun:latest", port_config: [] },
              ],
            },
          },
        ];
      }
      if (method === "pool.query") {
        return [{ name: "Tank", status: "ONLINE", path: "/mnt/Tank", size: 24e12, free: 4.6e12 }];
      }
      if (method === "sharing.smb.query") {
        return [{ name: "Backups", enabled: true, path: "/mnt/Lake/Backups", comment: "" }];
      }
      if (method === "sharing.nfs.query") {
        return [{ path: "/mnt/Tank/Main", enabled: true, comment: "Tank" }];
      }
      if (method === "service.query") {
        return [{ service: "cifs", state: "RUNNING", enable: true }];
      }
      return [];
    }),
  );

  const byId = new Map(items.map((i) => [i.externalId, i.text]));
  assert.match(byId.get("dashboard:192.168.1.2") ?? "", /https:\/\/192\.168\.1\.2/);
  assert.match(byId.get("app:jellyfin") ?? "", /http:\/\/192\.168\.1\.2:30013\//);
  assert.match(byId.get("app:reelflow") ?? "", /http:\/\/192\.168\.1\.2:1069/);
  assert.doesNotMatch(byId.get("app:reelflow") ?? "", /Custom App/);
  assert.match(byId.get("app:arr:service:sonarr") ?? "", /http:\/\/192\.168\.1\.2:6910/);
  assert.match(byId.get("app:arr:service:radarr") ?? "", /http:\/\/192\.168\.1\.2:6920/);
  assert.equal(byId.has("app:arr:service:gluetun"), false);
  assert.match(byId.get("pool:Tank") ?? "", /24\.0 TB/);
  assert.match(byId.get("smb:Backups") ?? "", /smb:\/\/192\.168\.1\.2\/Backups/);
  assert.match(byId.get("services:192.168.1.2") ?? "", /cifs \(running\)/);
});
