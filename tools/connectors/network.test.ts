import assert from "node:assert/strict";
import test from "node:test";
import { discoverNetwork, expandLanTargets } from "./network.ts";
import { extractHtmlMetadata, isPrivateLanIpv4, parsePortList } from "./probe.ts";

test("probe validates RFC1918 private LAN IPs and extracts HTML metadata", () => {
  assert.equal(isPrivateLanIpv4("192.168.1.10"), true);
  assert.equal(isPrivateLanIpv4("10.0.0.5"), true);
  assert.equal(isPrivateLanIpv4("172.20.1.4"), true);
  assert.equal(isPrivateLanIpv4("127.0.0.1"), false);
  assert.equal(isPrivateLanIpv4("169.254.169.254"), false);
  assert.equal(isPrivateLanIpv4("8.8.8.8"), false);
  assert.equal(isPrivateLanIpv4("example.com"), false);

  const meta = extractHtmlMetadata(
    '<html><head><title>Stirling PDF &amp; Tools</title><meta name="description" content="Locally hosted PDF toolkit"></head></html>',
  );
  assert.equal(meta.title, "Stirling PDF & Tools");
  assert.equal(meta.description, "Locally hosted PDF toolkit");
  assert.deepEqual(parsePortList("80, 443, 22, 8123"), [80, 443, 8123]);
});

test("network expandLanTargets accepts private LAN CIDRs and rejects public or oversized ranges", () => {
  assert.deepEqual(expandLanTargets("192.168.1.10, 192.168.1.2"), [
    "192.168.1.10",
    "192.168.1.2",
  ]);
  const slash29 = expandLanTargets("192.168.1.0/29");
  assert.equal(slash29.length, 6);
  assert.equal(slash29[0], "192.168.1.1");
  assert.equal(slash29[5], "192.168.1.6");
  assert.throws(() => expandLanTargets("8.8.8.0/24"));
  assert.throws(() => expandLanTargets("127.0.0.1"));
  assert.throws(() => expandLanTargets("10.0.0.0/16"));
});

test("network discovery finds open LAN web services and deduplicates http->https redirects", async () => {
  const items = await Array.fromAsync(
    discoverNetwork("primary", "192.168.1.253,192.168.1.250", "80,443,9000", {
      tcp: async (host, port) =>
        (host === "192.168.1.253" && port === 9000) ||
        (host === "192.168.1.250" && (port === 80 || port === 443)),
      probe: async (host, port) => {
        if (host === "192.168.1.253" && port === 9000) {
          return {
            url: "http://192.168.1.253:9000",
            finalUrl: "http://192.168.1.253:9000/",
            scheme: "http",
            host,
            port: 9000,
            status: 200,
            title: "authentik",
            description: "Identity provider",
            server: "",
          };
        }
        return {
          url: "https://192.168.1.250",
          finalUrl: "https://192.168.1.250/admin/",
          scheme: "https",
          host,
          port: 443,
          status: 200,
          title: "Pi-hole Admin",
          description: "",
          server: "lighttpd",
        };
      },
    }),
  );

  assert.equal(items.length, 2);
  assert.match(items[0].text, /authentik/);
  assert.match(items[0].text, /http:\/\/192\.168\.1\.253:9000/);
  assert.match(items[1].text, /Pi-hole Admin/);
  assert.match(items[1].text, /https:\/\/192\.168\.1\.250/);
});
