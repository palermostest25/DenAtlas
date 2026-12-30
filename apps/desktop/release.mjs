// Names the built files for a release and writes what the app's updater reads.
// Usage: node release.mjs <folder with the workflow's artifacts> <output folder>
import fs from "node:fs";
import path from "node:path";

const [from, to] = process.argv.slice(2);
const { version } = /^version = "(?<version>[^"]+)"$/m.exec(
  fs.readFileSync(new URL("Cargo.toml", import.meta.url), "utf8"),
).groups;
const files = fs
  .readdirSync(from, { recursive: true })
  .map((name) => path.join(from, name));
const kinds = [
  [".AppImage", "DenAtlas-linux.AppImage", ["linux-x86_64"]],
  [".deb", "DenAtlas-linux.deb", ["linux-x86_64-deb"]],
  ["-setup.exe", "DenAtlas-windows-setup.exe", ["windows-x86_64"]],
  [".dmg", "DenAtlas-mac.dmg", []],
  [
    ".app.tar.gz",
    "DenAtlas-mac-update.tar.gz",
    ["darwin-aarch64", "darwin-x86_64"],
  ],
];

const platforms = {};
fs.mkdirSync(to, { recursive: true });
for (const [ending, name, targets] of kinds) {
  const [file, ...others] = files.filter((candidate) =>
    candidate.endsWith(ending),
  );
  if (!file || others.length) throw new Error(`Expected one ${ending} file`);
  if (!targets.length || file.includes(version) || ending === ".app.tar.gz")
    fs.copyFileSync(file, path.join(to, name));
  else throw new Error(`${file} isn't version ${version}`);
  for (const target of targets)
    platforms[target] = {
      signature: fs.readFileSync(`${file}.sig`, "utf8").trim(),
      url: `https://github.com/palermostest25/DenAtlas/releases/download/v${version}/${name}`,
    };
}
fs.writeFileSync(
  new URL("latest.json", import.meta.url),
  JSON.stringify(
    { version, pub_date: new Date().toISOString(), platforms },
    null,
    2,
  ) + "\n",
);
