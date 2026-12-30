const { invoke } = window.__TAURI__.core;
const $ = (id) => document.getElementById(id);
let timer;

function askForServer(address = "") {
  clearTimeout(timer);
  $("heading").textContent = "Connect to DenAtlas";
  $("problem").textContent = "You sign in on the next page.";
  $("problem").className = "muted";
  $("again").hidden = true;
  $("form").hidden = false;
  $("address").value = address;
  $("address").focus();
}

async function open() {
  clearTimeout(timer);
  $("retry").disabled = true;
  // On success the window moves on to the server by itself.
  const { server, error } = await invoke("start");
  $("retry").disabled = false;
  if (!server) return askForServer();
  if (!error) return;
  $("heading").textContent = `Can’t open ${server}`;
  $("problem").textContent = error;
  $("again").hidden = false;
  $("other").onclick = () => askForServer(server);
  timer = setTimeout(open, 10_000);
}

$("retry").onclick = open;
$("form").onsubmit = async (event) => {
  event.preventDefault();
  $("connect").disabled = true;
  $("problem").textContent = "Connecting…";
  $("problem").className = "muted";
  try {
    await invoke("connect", {
      address: $("address").value,
      autostart: $("autostart").checked,
    });
  } catch (error) {
    $("problem").textContent = error.message;
    $("problem").className = "bad";
    $("connect").disabled = false;
  }
};
void open();
