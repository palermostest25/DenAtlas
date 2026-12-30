const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);
const HELP = "Works in every app. Click it and press the keys you want.";
let mac = false;
let recording = false;
let hotkey = "";

/** "CommandOrControl+Shift+Space" the way this system writes it. */
const pretty = (keys) =>
  keys
    .split("+")
    .map(
      (key) =>
        ({
          CommandOrControl: mac ? "⌘" : "Ctrl",
          Super: mac ? "⌘" : "Win",
          Control: mac ? "⌃" : "Ctrl",
          Alt: mac ? "⌥" : "Alt",
          Shift: mac ? "⇧" : "Shift",
        })[key] ?? key.replace(/^(Key|Digit)/, ""),
    )
    .join(mac ? " " : " + ");

function showHotkey(help = HELP, bad = false) {
  recording = false;
  $("hotkey").textContent = hotkey ? pretty(hotkey) : "Off";
  $("hotkey-clear").hidden = !hotkey;
  $("hotkey-help").textContent = help;
  $("hotkey-help").className = bad ? "bad" : "muted";
}

async function setHotkey(keys) {
  try {
    await invoke("change_settings", { hotkey: keys });
    hotkey = keys;
    showHotkey();
  } catch (error) {
    showHotkey(error.message, true);
  }
}

$("hotkey").onclick = () => {
  recording = true;
  $("hotkey").textContent = "Press the keys…";
};
$("hotkey").onblur = () => recording && showHotkey();
$("hotkey-clear").onclick = () => setHotkey("");
addEventListener("keydown", (event) => {
  if (!recording) return;
  event.preventDefault();
  if (event.key === "Escape") return showHotkey();
  if (["Control", "Shift", "Alt", "Meta"].includes(event.key)) return;
  const held = [
    event.ctrlKey && "Control",
    event.metaKey && "Super",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
  ].filter(Boolean);
  // A letter by itself would stop working everywhere else.
  if (!held.some((key) => key !== "Shift") && !/^F\d+$/.test(event.code))
    return showHotkey("Hold Ctrl, Alt or ⌘ as well.", true);
  void setHotkey([...held, event.code].join("+"));
});

$("autostart").onchange = async ({ target }) => {
  try {
    await invoke("change_settings", { autostart: target.checked });
  } catch {
    target.checked = !target.checked;
  }
};

function showWaiting(items) {
  $("kept").hidden = !items.length;
  $("waiting").replaceChildren(
    ...items.map((item) => {
      const li = document.createElement("li");
      const what = document.createElement("div");
      const text = document.createElement("p");
      text.textContent = item.text;
      what.append(text);
      if (item.refused) {
        const why = document.createElement("p");
        why.className = "bad";
        why.textContent = item.refused;
        what.append(why);
      }
      const drop = document.createElement("button");
      drop.className = "button";
      drop.textContent = "Delete";
      drop.onclick = async () => {
        if (drop.dataset.sure)
          return showWaiting(await invoke("discard", { id: item.requestId }));
        drop.dataset.sure = "yes";
        drop.textContent = "Really delete?";
      };
      li.append(what, drop);
      return li;
    }),
  );
}
$("retry").onclick = async () => {
  $("retry").disabled = true;
  showWaiting(await invoke("retry"));
  $("retry").disabled = false;
};

$("leave").onclick = async () => {
  if (!$("leave").dataset.sure) {
    $("leave").dataset.sure = "yes";
    $("leave").textContent = "Sign out and switch?";
    return;
  }
  await invoke("leave");
  $("server").textContent = "Not connected";
  $("leave").hidden = true;
};

function showVersion({ current, next }) {
  $("version").textContent = next
    ? `${next} is ready. You have ${current}.`
    : `DenAtlas ${current}`;
  $("update").textContent = next ? "Restart to update" : "Check for updates";
  $("update").className = next ? "button main" : "button";
  $("update").onclick = async () => {
    $("update").disabled = true;
    try {
      if (next) return await invoke("install_update");
      $("version").textContent = "Checking…";
      const found = await invoke("check_update");
      showVersion(found);
      if (!found.next)
        $("version").textContent =
          `DenAtlas ${found.current} is the newest version.`;
    } catch (error) {
      $("version").textContent = error.message;
    } finally {
      $("update").disabled = false;
    }
  };
}

async function open() {
  const now = await invoke("read_settings");
  mac = now.mac;
  hotkey = now.hotkey;
  showHotkey(
    ...(now.hotkeyWorks
      ? []
      : ["This shortcut isn’t working. Another app may have it.", true]),
  );
  $("autostart").checked = now.autostart;
  $("server").textContent = now.server ?? "Not connected";
  $("leave").hidden = !now.server;
  showVersion(now.version);
  showWaiting(await invoke("waiting"));
}
void listen("waiting", async () => showWaiting(await invoke("waiting")));
void listen("version", ({ payload }) => showVersion(payload));
void open();
