import assert from "node:assert/strict";
import { test } from "node:test";
import { syncProxmox, validateProxmox } from "./proxmox.ts";

test("Proxmox validates canonical HTTPS origin and restricts self-signed override to private IPv4", () => {
  assert.equal(
    validateProxmox({
      account: "lab",
      origin: "https://192.168.1.3:8006",
      username: "root@pam",
      token: "pw",
      allowInsecureLan: true,
    }),
    "https://192.168.1.3:8006",
  );
  assert.throws(() =>
    validateProxmox({
      account: "lab",
      origin: "http://192.168.1.3:8006",
      token: "pw",
    }),
  );
  assert.throws(() =>
    validateProxmox({
      account: "lab",
      origin: "https://example.org:8006",
      token: "pw",
      allowInsecureLan: true,
    }),
  );
});

test("Proxmox ticket login discovers nodes, VMs, and LXCs with clickable URLs and IPs", async () => {
  const items = await Array.fromAsync(
    syncProxmox(
      {
        account: "primary",
        origin: "https://192.168.1.3:8006",
        username: "root@pam",
        token: "fixture-secret",
        allowInsecureLan: true,
      },
      async (method, path, headers) => {
        if (path === "/api2/json/access/ticket") {
          assert.equal(method, "POST");
          return { status: 200, json: { data: { ticket: "PVE:fixture-ticket" } } };
        }
        assert.equal(headers.Cookie, "PVEAuthCookie=PVE:fixture-ticket");
        if (path === "/api2/json/cluster/resources") {
          return {
            status: 200,
            json: {
              data: [
                { type: "node", node: "pve", status: "online" },
                { type: "lxc", vmid: 124, node: "pve", name: "Authentik", status: "running", maxmem: 2 * 1024 ** 3 },
                { type: "qemu", vmid: 103, node: "pve", name: "HomeAssistant", status: "running", maxmem: 4 * 1024 ** 3 },
              ],
            },
          };
        }
        if (path === "/api2/json/nodes/pve/lxc/124/interfaces") {
          return { status: 200, json: { data: [{ name: "eth0", inet: "192.168.1.253/24" }] } };
        }
        return { status: 500, json: null };
      },
    ),
  );
  assert.equal(items.length, 3);
  assert.match(items[0].text, /https:\/\/192\.168\.1\.3:8006/);
  assert.match(items[1].text, /http:\/\/192\.168\.1\.253:9000/);
  assert.match(items[1].text, /192\.168\.1\.253/);
  assert.match(items[2].text, /https:\/\/192\.168\.1\.3:8006\/#v1:0:=qemu\/103/);
});
