# One item per project, your opinions and exact counts

DenAtlas shows a tool you saved as a link, a GitHub star, a to-do and a container as one item. You can say what you think of it, and ask how many of your projects run at home.

## Grouping

Every save is kept as it was. Grouping only decides what is shown together, and can be undone.

- **New saves** join an item automatically when it's certain: the same GitHub repository (also after it's renamed), the same address, or a container image the repository's own README names. Forks, modules in a subfolder and tools that only share a name stay separate.
- **Everything saved before** stays as it is until you say so. Open **Settings → Organisation**, choose **Preview existing library**, look through the list, then **Apply selected**. You can pause and go on later.
- **Uncertain matches**, such as the same name, wait for you. Choose **Same thing** or **Always keep separate**. That choice also holds after importing them again.
- **Undo** under **Recent changes** puts every copy back where it was, and keeps what you edited since. In an item's details, **Take out and keep separate** splits off one source and **Same as another item…** adds one.
- **Tags**: rename one everywhere, always keep it, or never use it. The AI follows these too.

To stop automatic grouping, turn off **Group new saves automatically**.

## GitHub

With **Read more from GitHub** on, DenAtlas reads the description, topics, license and README of public repositories you saved. It asks only for what changed, waits when GitHub's limit is reached and goes on after a restart. Only the repository's name is sent. The text is treated as data: nothing in it is run or followed.

## My take

Open an item's **Details and my take** and choose **Love it**, **Like it**, **Meh** or **Dislike**, or add a note. Or type it in the search box and press Enter:

- “TranscriptionSuite is SOOO good”
- “It's great for local transcription but slow on my laptop”
- “This one's meh”, with its details open
- “The second one is great now”, after an answer
- “I prefer A over B for DJ prep”

DenAtlas keeps your words, what it's about and the date. If it isn't clear which item you mean, it asks and saves nothing until you pick. Questions, quotes and praise in a README are never saved as your opinion. **Undo**, **Clear** and the history are in the details. **Forget everything I said** deletes it for good.

Recommendations put what you love first and leave out what you dislike. Say “include everything” to see it all. Searches and counts always include every match.

Opinions are private to you. They reach your AI model only as part of the items an answer is about, and are never sent to GitHub or used in public lookups.

## Count

Ask in ordinary words. This works without AI:

- “How many homelab related things have I not deployed?”
- “Which monitoring tools are installed but stopped?”
- “How many different apps am I running across all hosts?”, then “How many containers is that?”
- “Which tools did I love but never deploy?”
- “How many projects did I deploy this month?”

Tap a number to see what's behind it, and remove a filter to widen the question. Follow-ups such as “only monitoring tools” keep the rest of the question.

| Status | What it takes |
| --- | --- |
| Running | A connected service saw it running within the last 24 hours. |
| Stopped | It's installed, but wasn't running. |
| Removed | It was seen before and that service later confirmed it's gone. |
| Not deployed | You marked it undeployed. |
| Unknown | Nothing says either way, the service hasn't been read lately, or your mark disagrees with what was seen. |

A star, a Compose file or a ticked-off to-do never counts as deployed. A failed sync never turns something running into undeployed. **Why counted?** shows the evidence, with **Mark undeployed**, **Link existing instance** and **Exclude from homelab** to correct it.

The first time a service is read, everything in it looks new. “This month” therefore only counts what turned up after that first read. Months follow the time zone in your profile, or the server's.

Every number comes from one SQL query over your own library, never from a model or a page of search results. A question never changes anything.

### See the query

The planned question and its counts are available from a session or an API key with `atlas:read`:

```sh
curl -G https://your-address/api/atlas -H "Authorization: Bearer $KEY" \
  --data-urlencode "count=" \
  --data-urlencode "question=how many homelab related things have i not deployed"
```

`plan` in the reply is exactly what was counted. Send it back as `plan=` to count again. The query itself is `countItems` in [atlasCount.ts](../packages/db/atlasCount.ts).

### Try it with made-up data

On a development server, `pnpm seed:atlas` adds 12 projects for the seed user: 5 running, 1 stopped, 1 removed, 3 not deployed and 2 unknown. `pnpm seed:atlas --large` adds 250: 175, 15, 10, 20 and 30. It refuses to touch any other account.

## Where it works

| | |
| --- | --- |
| Web | All of it. |
| Claude, ChatGPT and other MCP apps | `search_atlas` and `get_atlas_item` include opinions, sources and status. `count_atlas` counts. `rate_atlas_item` and `mark_atlas_item` change something only when you ask, need a key that can write and read the result back. |
| “DenAtlas Bridge” | This is only the source name of what ChatGPT saved through the same MCP server. There is no separate bridge to update. An app that keeps an old list of tools has to be reconnected to see the new ones. |
| Arcane, Proxmox, TrueNAS | Containers, virtual machines and apps, with their state. |
| Home Assistant, network discovery | Shown with an item, but never proof that something is deployed. |
| Todoist | Finished to-dos you synced show up as context. Open ones are only read when you ask about them. Nothing here changes a to-do. |

With **Evidence to share** set to personal, connected apps get no homelab data at all, and are told the status can be incomplete. That is decided before anything is grouped, so nothing shows through a shared title, tag or number.

## Backup and going back

Groupings, opinions, marks and rules are in the database, so a copy of the data volume holds all of them. The downloadable ZIP has them too, at the end of `denatlas-captures.jsonl`. **Restore captures** in setup puts them back, on a new server as well.

To go back to 1.2, set the previous image tag. It ignores the new tables, and everything saved stays. Upgrading again brings back your groupings and opinions. To remove them for good, stop DenAtlas, make a copy of the volume and run [0105_atlas_projects.sql](../packages/db/rollback/0105_atlas_projects.sql) on `db.db`.
