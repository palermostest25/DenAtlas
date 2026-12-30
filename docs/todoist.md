# Auto-import from Todoist

Move a to-do into a section such as **Add to Atlas**, or give it a label such as `@denatlas`. DenAtlas saves the app, site or project it's about, with your comments as the note, checks the saved item, and only then ticks off the to-do. It runs inside the server, so no page, chat or other service has to stay open.

## Turn it on

1. Open **DenAtlas setup → Connections → Todoist** and connect with full access.
2. Under **Auto-import to DenAtlas**, check the rules. A section called “Add to Atlas” and a label called `denatlas` are filled in when your account has them.
3. Choose **Preview matches** to see what would happen. A preview never saves or ticks off anything.
4. Turn it on, and choose whether to include the to-dos that match already.

It starts off, and turning it off also stops anything about to be ticked off.

## What it does

- **Rules** match a section, label, priority, words in the title, or a whole project if you choose that on purpose. The first rule that fits decides. Shared projects, repeating to-dos and those with open subtasks are always left alone. If a section, label or project disappears, its rule stops matching.
- **Links** come from the title, description and every comment. Tracking is removed; the rest of the address stays. Search pages, private addresses and links with tokens are never saved by themselves.
- **Names without a link** are looked for in your atlas first, then on Homebrew and GitHub, and on your own SearXNG server if you set one. Only the name is sent. The page has to confirm the match, otherwise you choose under **Review**.
- **AI** only tidies titles, descriptions and tags, with the model chosen in setup. It can't add links. Everything works without it.
- **Passwords**: a to-do that mentions one isn't opened, looked up or shown to a model. It waits under **Review**.

Todoist is checked every two minutes with a small request for what changed, and in full every hour. Its webhooks need an app registered by hand, so they aren't used. Progress is kept in the database for each to-do and link, so a restart continues where it stopped.

**Fix earlier imports**, on the same page, finds older Todoist items without a proper link or name. Only the changes you tick are made, in place, and each can be undone. It never touches Todoist.

## Go back

Turn off the switch to stop. To return to the previous version, restore the previous image tag. The new tables are ignored by it, so the database doesn't need restoring. Saved items stay.
