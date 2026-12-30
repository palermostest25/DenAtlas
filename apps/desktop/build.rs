fn main() {
    // Listing the commands puts them behind the capabilities, so the server's
    // own pages can't call any of them.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "start",
            "connect",
            "search",
            "ask",
            "save",
            "add_todo",
            "about",
            "copied",
            "open_link",
            "open_atlas",
            "open_settings",
            "resize",
            "close",
            "read_settings",
            "change_settings",
            "waiting",
            "retry",
            "discard",
            "check_update",
            "install_update",
            "leave",
        ]),
    ))
    .expect("couldn't prepare the build");
}
