#!/usr/bin/env bash
set -euo pipefail
[[ $(uname -m) == x86_64 && -x $1/DenAtlas && -d $1/_internal ]]
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir -p "$root"/{DEBIAN,opt/denatlas,usr/bin,usr/share/applications,usr/share/doc/denatlas}
cp -a "$1/." "$root/opt/denatlas/"
ln -s /opt/denatlas/DenAtlas "$root/usr/bin/denatlas-desktop"
cp LICENSE "$root/usr/share/doc/denatlas/copyright"
cp apps/desktop/README.md "$root/usr/share/doc/denatlas/"
cat > "$root/DEBIAN/control" <<'EOF'
Package: denatlas-desktop
Version: 0.1.0~beta.1
Section: utils
Priority: optional
Architecture: amd64
Maintainer: DenAtlas <117061771+palermostest25@users.noreply.github.com>
Depends: libc6 (>= 2.41), libx11-6, libxft2, libxss1, libxext6, libxrender1, libfontconfig1, libdbus-1-3
Recommends: gnome-keyring
Description: DenAtlas desktop capture and recall preview
EOF
cat > "$root/usr/share/applications/denatlas.desktop" <<'EOF'
[Desktop Entry]
Name=DenAtlas
Comment=Capture and search personal knowledge
Exec=/usr/bin/denatlas-desktop
Type=Application
Categories=Office;Utility;
Terminal=false
EOF
chmod 755 "$root" "$root/DEBIAN"
dpkg-deb -Zgzip --root-owner-group --build "$root" "$2"
