import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

it("keeps scoped keys encrypted and requires a new key to change a destination", async () => {
  const dir = mkdtempSync(join(tmpdir(), "atlas-settings-"));
  vi.doMock("@karakeep/shared/config", () => ({
    default: { dataDir: dir, signingSecret: () => "test only" },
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
    save("owner", "assistant", null);
    expect(settings("owner")).toEqual({});
  } finally {
    vi.doUnmock("@karakeep/shared/config");
    rmSync(dir, { recursive: true, force: true });
  }
});
