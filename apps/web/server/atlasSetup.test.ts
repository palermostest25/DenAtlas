import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

it("keeps scoped keys encrypted and requires a new key to change a destination", async () => {
  const dir = mkdtempSync(join(tmpdir(), "atlas-settings-"));
  vi.doMock("@karakeep/shared/config", () => ({
    default: {
      dataDir: dir,
      signingSecret: () => "test only",
      publicUrl: "https://atlas.denby.dev",
      auth: { trustedOrigins: ["*"] },
    },
  }));
  try {
    const { save, settings, publicSettings } = await import("./atlasSetup");
    const entry = {
      origin: "https://fixture.example/v1",
      detail: "fixture",
      key: "synthetic-private",
    };
    save("owner", "assistant", entry);
    expect(settings("owner").assistant).toEqual(entry);
    expect(settings("another")).toEqual({});
    expect(JSON.stringify(publicSettings("owner"))).not.toContain(entry.key);
    expect(
      readFileSync(join(dir, readdirSync(dir)[0])).includes(entry.key),
    ).toBe(false);
    expect(() =>
      save("owner", "assistant", {
        ...entry,
        origin: "https://other.example",
        key: "",
      }),
    ).toThrow();
    expect(() =>
      save("owner", "assistant", { ...entry, origin: "http://other.example" }),
    ).toThrow();
    save("owner", "assistant", {
      ...entry,
      options: {
        home: true,
        expand: true,
        citations: 5,
        timeout: 18,
        tokens: 700,
        style: "brief",
        scope: "personal",
        preference: "quality",
        fallback: true,
        additional: "",
        instructions: "",
      },
    } as Parameters<typeof save>[2]);
    const loaded = settings("owner").assistant;
    expect(loaded?.options?.ingest).toBe(true);
    expect(loaded?.options?.schemaPlanning).toBe(true);
    expect(loaded?.options?.compactContext).toBe(true);
    expect(loaded?.options?.syncHours).toBe(6);
    const { saveOrganizeInstructions } = await import("./atlasSetup");
    expect(
      saveOrganizeInstructions("owner", "Group homelab apps by role"),
    ).toBe(true);
    expect(settings("owner").assistant?.options?.organizeInstructions).toBe(
      "Group homelab apps by role",
    );
    save("owner", "github", {
      origin: "",
      detail: "",
      key: "",
      username: "palermostest25",
      anonymous: true,
    });
    expect(settings("owner").github?.username).toBe("palermostest25");
    save("owner", "proxmox", {
      origin: "https://192.168.1.3:8006",
      detail: "",
      username: "root@pam",
      key: "fixture-pw",
      lan: true,
    });
    expect(settings("owner").proxmox?.origin).toBe("https://192.168.1.3:8006");
    save("owner", "truenas", {
      origin: "https://192.168.1.2",
      detail: "",
      key: "fixture-api-key",
      lan: true,
    });
    expect(settings("owner").truenas?.origin).toBe("https://192.168.1.2");
    save("owner", "network", {
      origin: "192.168.1.0/24",
      detail: "80, 443, 8123",
      key: "",
    });
    expect(settings("owner").network?.origin).toBe("192.168.1.0/24");
    expect(() =>
      save("owner", "network", { origin: "8.8.8.0/24", detail: "", key: "" }),
    ).toThrow();
    save("owner", "github", null);
    save("owner", "proxmox", null);
    save("owner", "truenas", null);
    save("owner", "network", null);
    save("owner", "assistant", null);
    const { isAllowedOrigin } = await import("./atlasSetup");
    expect(
      isAllowedOrigin(
        new Request("https://atlas.denby.dev/api/atlas", {
          headers: {
            origin: "https://atlas.denby.dev",
            host: "atlas.denby.dev",
          },
        }),
      ),
    ).toBe(true);
    expect(
      isAllowedOrigin(
        new Request("http://127.0.0.1:3000/api/atlas", {
          headers: {
            origin: "https://192.168.1.10:8443",
            "x-forwarded-host": "192.168.1.10:8443",
          },
        }),
      ),
    ).toBe(true);
    expect(
      isAllowedOrigin(
        new Request("https://atlas.denby.dev/api/atlas", {
          headers: { origin: "https://evil.example", host: "atlas.denby.dev" },
        }),
      ),
    ).toBe(false);
    expect(settings("owner")).toEqual({});
  } finally {
    vi.doUnmock("@karakeep/shared/config");
    rmSync(dir, { recursive: true, force: true });
  }
});
