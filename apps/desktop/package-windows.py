"""Run in a staging directory containing the DenAtlas PyInstaller folder."""

from pathlib import Path
import shutil
import subprocess


root = Path(__file__).resolve().parent
bundle = Path("DenAtlas")
if not (bundle / "DenAtlas.exe").is_file() or not (bundle / "_internal").is_dir():
    raise SystemExit("Missing Windows build")
shutil.copyfile(root / "windows.nsi", "installer.nsi")
shutil.copyfile(root.parents[1] / "LICENSE", "LICENSE")
with Path("remove-payload.nsh").open("x", encoding="utf-8-sig") as output:
    for item in sorted(bundle.rglob("*"), reverse=True):
        name = str(item.relative_to(bundle)).replace("/", "\\")
        if item.is_symlink() or any(c in name for c in '"$\r\n*?'):
            raise ValueError("Unexpected payload path")
        operation = "RMDir" if item.is_dir() else "Delete"
        print(f'{operation} "$INSTDIR\\{name}"', file=output)
subprocess.run(["makensis", "installer.nsi"], check=True)
