import { beforeEach, describe, expect, test, vi } from "vitest";

import { BookmarkTypes } from "@karakeep/shared/types/bookmarks";

import type { CustomTestContext } from "../testUtils";
import { defaultBeforeEach } from "../testUtils";

vi.mock("@karakeep/shared/search", async (original) => ({
  ...(await original<typeof import("@karakeep/shared/search")>()),
  getSearchClient: vi.fn(async () => null),
}));

beforeEach<CustomTestContext>(defaultBeforeEach(true));

describe("search without a search server", () => {
  test<CustomTestContext>("finds the user's own bookmarks by every word", async ({
    apiCallers: [mine, other],
  }) => {
    const add = async (api: typeof mine, text: string, title?: string) => {
      const { id } = await api.bookmarks.createBookmark({
        type: BookmarkTypes.TEXT,
        text,
        title,
      });
      return id;
    };
    const search = async (
      text: string,
      extra: { limit?: number; cursor?: never } = {},
    ) =>
      (
        await mine.bookmarks.searchBookmarks({
          text,
          searchMode: "fts",
          ...extra,
        })
      ).bookmarks.map((b) => b.id);

    const titled = await add(mine, "Runs virtual machines", "Proxmox");
    const mentioned = await add(mine, "Backups for proxmox, 100% automatic");
    const tagged = await add(mine, "Nothing to see");
    await add(other, "Someone else's Proxmox");
    await mine.bookmarks.updateTags({
      bookmarkId: tagged,
      attach: [{ tagName: "homelab" }],
      detach: [],
    });

    // A match in the title comes first.
    expect(await search("proxmox")).toEqual([titled, mentioned]);
    expect(await search("PROXMOX backups")).toEqual([mentioned]);
    expect(await search("homelab")).toEqual([tagged]);
    expect(await search("#homelab")).toEqual([tagged]);
    expect(await search("100%")).toEqual([mentioned]);
    expect(await search("1_0")).toEqual([]);
    expect(await search("' OR 1=1 --")).toEqual([]);

    const first = await mine.bookmarks.searchBookmarks({
      text: "",
      searchMode: "fts",
      limit: 2,
    });
    const rest = await mine.bookmarks.searchBookmarks({
      text: "",
      searchMode: "fts",
      limit: 2,
      cursor: first.nextCursor,
    });
    expect(
      [...first.bookmarks, ...rest.bookmarks].map((b) => b.id).sort(),
    ).toEqual([titled, mentioned, tagged].sort());
    expect(rest.nextCursor).toBeNull();
  });
});
