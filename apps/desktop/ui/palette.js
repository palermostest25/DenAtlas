const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);
const words = $("words");

let info = { todos: false, waiting: 0, mac: false };
let records = [];
/** What Enter can do right now, in the order shown. */
let rows = [];
let picked = 0;
let copied = null;
/** The search or question whose answer still counts. */
let turn = 0;
/** After an answer, the question it belongs to. */
let answered = null;
let prior;
let timer;
let pointer = null;

const typed = () => words.value.trim();
const isLink = (text) => /^https?:\/\/\S+$/i.test(text);
const short = (text) => (text.length > 60 ? text.slice(0, 60) + "…" : text);

function host(url) {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

const bare = (url) =>
  url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");

/** An answer without its Markdown. What it lists is shown as results below. */
const plain = (text) =>
  text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/ ?\[\d+\]/g, "")
    .replace(/\*\*|^#+ /gm, "")
    .trim();

function say(text, bad = false) {
  $("note").hidden = !text;
  $("answer").textContent = text ?? "";
  $("answer").className = bad ? "bad" : "";
}

function fit() {
  void invoke("resize", {
    height: document.querySelector("main").offsetHeight,
  });
}

function fromRecord(record) {
  const url = record.url ?? "";
  return {
    title: record.title,
    more: [host(url), record.summary || record.text]
      .filter(Boolean)
      .join(" · ")
      .replace(/\s+/g, " "),
    kind: record.kind,
    run: () =>
      url
        ? invoke("open_link", { target: url })
        : invoke("open_atlas", { words: record.title }),
  };
}

function draw() {
  const text = typed();
  const found = records.map(fromRecord);
  const actions = [];
  if (text && text !== answered && text.length <= 512 && !isLink(text))
    actions.push({
      title: `Ask “${short(text)}”`,
      action: true,
      key: "ask",
      run: ask,
    });
  if (text && text !== answered) {
    actions.push({
      title: isLink(text) ? "Save this link" : `Save “${short(text)}”`,
      action: true,
      key: "save",
      run: save,
    });
    if (info.todos && text.length <= 500)
      actions.push({
        title: "Add to your to-do list",
        action: true,
        key: "todo",
        run: addTodo,
      });
  }
  if (answered)
    actions.push({
      title: "Open in DenAtlas",
      action: true,
      run: () => invoke("open_atlas", { words: answered }),
    });
  if (!text && copied)
    actions.push({
      title: "Save the link you copied",
      more: copied,
      action: true,
      run: () => save(copied),
    });
  // A link or a long text is there to be saved, and a question to be asked.
  const first =
    (isLink(text) && !found.length) ||
    text.length > 200 ||
    text.endsWith("?") ||
    (!text && copied) ||
    !found.length;
  rows = first && !answered ? [...actions, ...found] : [...found, ...actions];
  picked = Math.min(picked, Math.max(rows.length - 1, 0));
  $("list").replaceChildren(
    ...rows.map((row, i) => {
      const li = document.createElement("li");
      li.id = `row-${i}`;
      li.role = "option";
      li.className = row.action ? "action" : "";
      li.ariaSelected = String(i === picked);
      for (const [name, text] of [
        ["title", row.title],
        ["more", row.more],
        ["kind", row.key ? keys[row.key] : row.kind],
      ]) {
        if (!text) continue;
        const part = document.createElement("span");
        part.className = name;
        part.textContent = text;
        li.append(part);
      }
      li.onmousemove = ({ screenX, screenY }) => {
        // The window can appear under a pointer that isn't moving.
        const moved =
          pointer && (pointer.x !== screenX || pointer.y !== screenY);
        pointer = { x: screenX, y: screenY };
        if (moved && i !== picked) pick(i);
      };
      li.onclick = () => void act(row.run);
      return li;
    }),
  );
  pick(picked);
  $("waiting").hidden = !info.waiting;
  $("waiting").textContent = `${info.waiting} waiting to be saved`;
  fit();
}

function pick(i) {
  picked = i;
  for (const [n, li] of [...$("list").children].entries())
    li.ariaSelected = String(n === i);
  const chosen = $("list").children[i];
  chosen?.scrollIntoView({ block: "nearest" });
  words.setAttribute("aria-activedescendant", chosen?.id ?? "");
}

async function act(run) {
  try {
    await run();
  } catch (error) {
    say(error.message, true);
    draw();
  }
}

/** Runs one thing at a time. An older one can't show up over a newer one. */
async function work(job, done) {
  const mine = ++turn;
  $("busy").hidden = false;
  try {
    const value = await job();
    if (mine === turn) done(value);
  } catch (error) {
    if (mine !== turn) return;
    if (error.code === "signin") signIn();
    else say(error.message, true);
  } finally {
    if (mine === turn) {
      $("busy").hidden = true;
      draw();
    }
  }
}

function signIn() {
  say("Sign in to DenAtlas first.", true);
  records = [];
  rows = [];
}

const search = () =>
  work(
    () => invoke("search", { words: typed().slice(0, 500) }),
    (reply) => {
      const link = isLink(typed()) && bare(typed());
      records = reply.records
        .filter((record) => !link || bare(record.url ?? "") === link)
        .slice(0, 6);
      say(link && records.length ? "You already have this one." : null);
    },
  );

function ask() {
  const question = typed();
  if (!question) return;
  clearTimeout(timer);
  const shown = records.map((record) => record.id);
  say("Thinking…");
  picked = 0;
  return work(
    async () => {
      try {
        return await invoke("ask", { question, prior, shown });
      } catch (error) {
        // Nothing there answers it without an AI, so the matches have to do.
        if (error.code !== "refused") throw error;
        return {
          answer:
            "That needs an AI model, which isn’t set up. These are the matches.",
          records,
        };
      }
    },
    (reply) => {
      answered = question;
      prior = reply.kind === "count" ? (reply.id ?? undefined) : undefined;
      const about =
        reply.records ??
        reply.items
          ?.map((row) => row.record ?? row)
          .filter((row) => row.title) ??
        [];
      records = about.slice(0, 8);
      const text = reply.choices?.length
        ? `${reply.answer}\n${reply.choices.map((choice) => `• ${choice.title}`).join("\n")}`
        : reply.answer;
      say(
        plain(text ?? "") ||
          (records.length
            ? "These match best."
            : "Nothing saved matches that."),
      );
    },
  );
}

function save(text = typed()) {
  if (!text) return;
  clearTimeout(timer);
  copied = null;
  say("Saving…");
  records = [];
  return work(
    async () => {
      try {
        return await invoke("save", { words: text });
      } catch (error) {
        if (
          error.code === "disk" ||
          error.code === "setup" ||
          error.code === "invalid"
        )
          throw error;
        // It's written down here and goes out later.
        return {
          later:
            error.code === "signin"
              ? "once you sign in"
              : "when your server can be reached",
        };
      }
    },
    (reply) => {
      words.value = "";
      if (reply.later)
        return say(
          `Kept on this computer. It’s saved to DenAtlas ${reply.later}.`,
        );
      const [record] = reply.records ?? [];
      records = record ? [record] : [];
      say(reply.count > 1 ? `Saved ${reply.count} items.` : "Saved.");
    },
  );
}

function addTodo() {
  const text = typed();
  if (!text) return;
  clearTimeout(timer);
  say("Adding…");
  return work(
    () => invoke("add_todo", { words: text }),
    () => {
      words.value = "";
      records = [];
      say("Added to your to-do list.");
    },
  );
}

const keys = {};
function label() {
  document.body.classList.toggle("mac", info.mac);
  const mod = info.mac ? "⌘" : "Ctrl ";
  Object.assign(keys, { ask: `${mod}↵`, save: `${mod}S`, todo: `${mod}D` });
  const hint = (key, text) => {
    const span = document.createElement("span");
    const kbd = document.createElement("kbd");
    kbd.textContent = key;
    span.append(kbd, text);
    return span;
  };
  $("hints").replaceChildren(
    hint("↵", "Open"),
    hint(keys.ask, "Ask"),
    hint(keys.save, "Save"),
    hint("Esc", "Close"),
  );
}

words.oninput = () => {
  answered = null;
  picked = 0;
  turn++;
  $("busy").hidden = true;
  say(null);
  draw();
  clearTimeout(timer);
  timer = setTimeout(search, 140);
};

addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  const mod = info.mac ? event.metaKey : event.ctrlKey;
  const run = {
    ArrowDown: () => rows.length && pick((picked + 1) % rows.length),
    ArrowUp: () =>
      rows.length && pick((picked + rows.length - 1) % rows.length),
    Enter: () => (mod ? ask() : rows[picked] && act(rows[picked].run)),
    Escape: () => {
      if (!words.value) return invoke("close");
      words.value = "";
      words.oninput();
    },
    s: mod && (() => save()),
    d: mod && info.todos && addTodo,
    ",": mod && (() => invoke("open_settings")),
  }[event.key];
  if (!run) return;
  event.preventDefault();
  void run();
});

$("waiting").onclick = () => invoke("open_settings");

async function appear() {
  pointer = null;
  words.focus();
  words.select();
  copied = await invoke("copied");
  if (!typed() || typed() === answered) draw();
  info = await invoke("about");
  label();
  if (!answered) void search();
  else draw();
}

void listen("shown", appear);
void listen("save", ({ payload }) => {
  words.value = "";
  answered = null;
  void save(payload);
});
void listen("waiting", ({ payload }) => {
  info.waiting = payload;
  draw();
});
label();
draw();
