#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod server;
mod settings;
mod updates;

use std::{
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde_json::{Value, json};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, RunEvent, Url, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, WindowEvent,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::{DownloadEvent, NewWindowResponse},
};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_window_state::StateFlags;

use server::{Answer, Server, Waiting, fail, link};

const HOME: &str = "/dashboard/bookmarks";
const PALETTE_WIDTH: f64 = 680.0;

/// Browser keys that not every system's web view has, and links to other
/// sites, which belong in the browser.
const PAGE_SCRIPT: &str = r#"
addEventListener("keydown", (event) => {
  const command = event.ctrlKey || event.metaKey;
  if (event.key === "F5" || (command && event.key.toLowerCase() === "r")) { event.preventDefault(); location.reload(); }
  else if (event.altKey && !command && event.key === "ArrowLeft") { event.preventDefault(); history.back(); }
  else if (event.altKey && !command && event.key === "ArrowRight") { event.preventDefault(); history.forward(); }
});
addEventListener("click", (event) => {
  const link = event.target instanceof Element && event.target.closest("a[href]");
  if (!link || event.defaultPrevented || link.target === "_blank" || !/^https?:$/.test(link.protocol) || link.origin === location.origin) return;
  event.preventDefault();
  window.open(link.href, "_blank", "noopener");
});
"#;

/// When the palette last appeared, in milliseconds.
static SHOWN: AtomicU64 = AtomicU64::new(0);

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_millis() as u64)
}

fn main_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(window) = app.get_webview_window("main") {
        return Ok(window);
    }
    let (opener, downloads) = (app.clone(), app.clone());
    WebviewWindowBuilder::new(app, "main", WebviewUrl::App("start.html".into()))
        .title("DenAtlas")
        .inner_size(1240.0, 820.0)
        .min_inner_size(380.0, 480.0)
        .center()
        .visible(false)
        .zoom_hotkeys_enabled(true)
        // The web app takes dropped files itself.
        .disable_drag_drop_handler()
        .initialization_script(PAGE_SCRIPT)
        .on_new_window(move |url, _| {
            let ours =
                settings::server(&opener).is_some_and(|server| server.origin() == url.origin());
            if ours {
                show(&opener, Some(url));
            } else if matches!(url.scheme(), "http" | "https" | "mailto") {
                drop(opener.opener().open_url(url, None::<&str>));
            }
            NewWindowResponse::Deny
        })
        .on_download(move |_, event| {
            if let DownloadEvent::Requested { destination, .. } = event
                && let (Ok(folder), Some(name)) =
                    (downloads.path().download_dir(), destination.file_name())
            {
                *destination = unused(folder.join(name));
            }
            true
        })
        .build()
}

/// Doesn't overwrite an earlier download.
fn unused(wanted: std::path::PathBuf) -> std::path::PathBuf {
    let stem = wanted
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let kind = wanted
        .extension()
        .map(|kind| format!(".{}", kind.to_string_lossy()))
        .unwrap_or_default();
    (0..)
        .map(|n| match n {
            0 => wanted.clone(),
            n => wanted.with_file_name(format!("{stem} ({n}){kind}")),
        })
        .find(|path| !path.exists())
        .expect("a free name")
}

/// Brings the main window up, at another page if there's one to go to.
fn show(app: &AppHandle, page: Option<Url>) {
    let Ok(window) = main_window(app) else { return };
    if let Some(url) = page {
        drop(window.navigate(url));
    }
    drop(window.show());
    drop(window.unminimize());
    drop(window.set_focus());
}

fn palette(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(window) = app.get_webview_window("palette") {
        return Ok(window);
    }
    WebviewWindowBuilder::new(app, "palette", WebviewUrl::App("palette.html".into()))
        .title("DenAtlas quick search")
        // It grows from here, but some systems never let it get smaller.
        .inner_size(PALETTE_WIDTH, 100.0)
        .decorations(false)
        .transparent(cfg!(target_os = "macos"))
        .shadow(true)
        .resizable(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .visible(false)
        .build()
}

fn hide_palette(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("palette") {
        drop(window.hide());
    }
    // Gives the focus back to whatever was in front before.
    #[cfg(target_os = "macos")]
    if !app
        .get_webview_window("main")
        .is_some_and(|window| window.is_visible().unwrap_or(false))
    {
        drop(app.hide());
    }
}

fn toggle_palette(app: &AppHandle) {
    let Ok(window) = palette(app) else { return };
    if window.is_visible().unwrap_or(false) {
        return hide_palette(app);
    }
    if settings::server(app).is_none() {
        return show(app, None);
    }
    // In the upper part of the screen the pointer is on.
    let screen = app
        .cursor_position()
        .ok()
        .and_then(|at| app.monitor_from_point(at.x, at.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    if let Some(screen) = screen {
        let scale = screen.scale_factor();
        let (at, size) = (
            screen.position().to_logical::<f64>(scale),
            screen.size().to_logical::<f64>(scale),
        );
        drop(window.set_position(LogicalPosition::new(
            at.x + (size.width - PALETTE_WIDTH) / 2.0,
            at.y + size.height * 0.2,
        )));
    }
    SHOWN.store(now(), Ordering::Relaxed);
    drop(window.show());
    drop(window.set_focus());
    drop(window.emit("shown", ()));
    let app = app.clone();
    tauri::async_runtime::spawn(async move { app.state::<Server>().flush(&app, false).await });
}

fn settings_window(app: &AppHandle) {
    let window = app.get_webview_window("settings").map_or_else(
        || {
            WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("settings.html".into()))
                .title("DenAtlas settings")
                .inner_size(520.0, 620.0)
                .min_inner_size(380.0, 400.0)
                .center()
                .build()
        },
        Ok,
    );
    if let Ok(window) = window {
        drop(window.show());
        drop(window.set_focus());
    }
}

/// Uses the shortcut from the settings, or says why it can't.
fn set_hotkey(app: &AppHandle, hotkey: &str) -> Answer<()> {
    let keys = app.global_shortcut();
    drop(keys.unregister_all());
    if hotkey.is_empty() {
        return Ok(());
    }
    keys.on_shortcut(hotkey, |app, _, event| {
        if event.state == ShortcutState::Pressed {
            toggle_palette(app);
        }
    })
    .map_err(|_| {
        fail(
            "hotkey",
            "That shortcut can’t be used. Another app may have it.",
        )
    })
}

/// Draws the tray menu again, as an update adds an entry.
fn tray(app: &AppHandle) {
    let menu = || -> tauri::Result<Menu<tauri::Wry>> {
        let item = |id: &str, name: &str| MenuItem::with_id(app, id, name, true, None::<&str>);
        let menu = Menu::with_items(
            app,
            &[
                &item("palette", "Quick search")?,
                &item("copied", "Save copied text")?,
                &item("open", "Open DenAtlas")?,
                &PredefinedMenuItem::separator(app)?,
                &item("settings", "Settings…")?,
            ],
        )?;
        if let Some(next) = updates::version(app).next {
            menu.append(&item("update", &format!("Restart to update to {next}"))?)?;
        }
        menu.append(&item("quit", "Quit")?)?;
        Ok(menu)
    };
    let Ok(menu) = menu() else { return };
    if let Some(icon) = app.tray_by_id("tray") {
        drop(icon.set_menu(Some(menu)));
        return;
    }
    let icon = TrayIconBuilder::with_id("tray");
    let icon = if cfg!(target_os = "macos") {
        icon.icon_templated(tauri::include_image!("icons/tray-mac.png"))
    } else {
        icon.icon(tauri::include_image!("icons/tray.png"))
    };
    let icon = icon
        .tooltip("DenAtlas")
        .menu(&menu)
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app, event| match event.id().as_ref() {
            "palette" => toggle_palette(app),
            "copied" => save_copied(app.clone()),
            "open" => show(app, None),
            "settings" => settings_window(app),
            "update" => drop(updates::install(app)),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|icon, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
                && !cfg!(target_os = "macos")
            {
                show(icon.app_handle(), None);
            }
        })
        .build(app);
    drop(icon);
}

fn save_copied(app: AppHandle) {
    let words = app.clipboard().read_text().unwrap_or_default();
    let words = words.trim().to_owned();
    if words.is_empty() {
        return;
    }
    toggle_if_hidden(&app);
    drop(app.emit_to("palette", "save", words));
}

fn toggle_if_hidden(app: &AppHandle) {
    let hidden = !app
        .get_webview_window("palette")
        .is_some_and(|window| window.is_visible().unwrap_or(false));
    if hidden {
        toggle_palette(app);
    }
}

// ---------------------------------------------------------------- the first page

/// The saved server, and what's wrong if it can't be opened right now.
#[tauri::command]
async fn start(app: AppHandle) -> Value {
    let Some(server) = settings::server(&app) else {
        return json!({});
    };
    let name = server.host_str().unwrap_or_default().to_owned();
    match app.state::<Server>().reach(&server).await {
        Ok(()) => {
            if let Some(window) = app.get_webview_window("main") {
                drop(window.navigate(server.join(HOME).expect("valid path")));
            }
            let sender = app.clone();
            tauri::async_runtime::spawn(async move {
                sender.state::<Server>().flush(&sender, false).await;
            });
            json!({ "server": name })
        }
        Err(error) => json!({ "server": name, "error": error.message }),
    }
}

#[tauri::command]
async fn connect(app: AppHandle, address: String, autostart: bool) -> Answer<()> {
    let url = server::origin(&address)?;
    app.state::<Server>().reach(&url).await?;
    settings::change(&app, |kept| kept.server = Some(url.clone()))
        .map_err(|_| fail("disk", "Couldn’t write to this computer’s disk."))?;
    let login = app.autolaunch();
    drop(if autostart {
        login.enable()
    } else {
        login.disable()
    });
    if let Some(window) = app.get_webview_window("main") {
        drop(window.navigate(url.join(HOME).expect("valid path")));
    }
    Ok(())
}

// ---------------------------------------------------------------- the palette

#[tauri::command]
async fn search(app: AppHandle, words: String) -> Answer<Value> {
    app.state::<Server>().search(&app, &words).await
}

#[tauri::command]
async fn ask(
    app: AppHandle,
    question: String,
    prior: Option<String>,
    shown: Vec<String>,
) -> Answer<Value> {
    let mut body = json!({
        "question": question,
        "requestId": uuid::Uuid::new_v4().to_string(),
        "shown": shown,
    });
    if let Some(prior) = prior {
        body["prior"] = prior.into();
    }
    app.state::<Server>().ask(&app, body).await
}

#[tauri::command]
async fn save(app: AppHandle, words: String) -> Answer<Value> {
    let server = app.state::<Server>();
    let item = server.keep(&app, words.trim())?;
    server.send(&app, &item).await
}

#[tauri::command]
async fn add_todo(app: AppHandle, words: String) -> Answer<Value> {
    app.state::<Server>().add_todo(&app, words.trim()).await
}

#[tauri::command]
async fn about(app: AppHandle) -> Value {
    let info = app.state::<Server>().about(&app).await.unwrap_or_default();
    json!({
        "todos": info["todos"] == true,
        "waiting": server::waiting(&app).len(),
        "mac": cfg!(target_os = "macos"),
    })
}

/// A copied web address, to offer it for saving. It isn't sent anywhere.
#[tauri::command]
async fn copied(app: AppHandle) -> Option<String> {
    let words = app.clipboard().read_text().ok()?;
    let words = words.trim();
    let url = Url::parse(words).ok()?;
    (words.len() <= 2000 && matches!(url.scheme(), "http" | "https") && url.password().is_none())
        .then(|| words.to_owned())
}

#[tauri::command]
async fn open_link(app: AppHandle, target: String) -> Answer<()> {
    let server =
        settings::server(&app).ok_or_else(|| fail("setup", "Connect to your server first."))?;
    let url =
        link(&server, &target).ok_or_else(|| fail("address", "That link can’t be opened."))?;
    hide_palette(&app);
    if url.origin() == server.origin() {
        show(&app, Some(url));
        return Ok(());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|_| fail("address", "Couldn’t open your browser."))
}

/// Carries on in the main window with these words in its search.
#[tauri::command]
async fn open_atlas(app: AppHandle, words: String) {
    hide_palette(&app);
    let page = settings::server(&app).and_then(|server| {
        let mut url = server.join(HOME).ok()?;
        if !words.is_empty() {
            url.query_pairs_mut().append_pair("q", &words);
        }
        Some(url)
    });
    show(&app, page);
}

#[tauri::command]
async fn open_settings(app: AppHandle) {
    hide_palette(&app);
    settings_window(&app);
}

#[tauri::command]
async fn resize(window: WebviewWindow, height: f64) {
    drop(window.set_size(LogicalSize::new(PALETTE_WIDTH, height.clamp(60.0, 640.0))));
}

#[tauri::command]
async fn close(app: AppHandle) {
    hide_palette(&app);
}

// ---------------------------------------------------------------- the settings

#[tauri::command]
async fn read_settings(app: AppHandle) -> Value {
    let kept = settings::get(&app);
    json!({
        "server": kept.server.map(|url| url.origin().ascii_serialization()),
        "hotkey": kept.hotkey,
        "hotkeyWorks": kept.hotkey.is_empty() || app.global_shortcut().is_registered(kept.hotkey.as_str()),
        "autostart": app.autolaunch().is_enabled().unwrap_or(false),
        "version": updates::version(&app),
        "mac": cfg!(target_os = "macos"),
    })
}

#[tauri::command]
async fn change_settings(
    app: AppHandle,
    hotkey: Option<String>,
    autostart: Option<bool>,
) -> Answer<()> {
    if let Some(hotkey) = hotkey {
        if let Err(error) = set_hotkey(&app, &hotkey) {
            drop(set_hotkey(&app, &settings::get(&app).hotkey));
            return Err(error);
        }
        settings::change(&app, |kept| kept.hotkey = hotkey)
            .map_err(|_| fail("disk", "Couldn’t write to this computer’s disk."))?;
    }
    if let Some(on) = autostart {
        let login = app.autolaunch();
        if on { login.enable() } else { login.disable() }
            .map_err(|_| fail("disk", "Couldn’t change what starts with this computer."))?;
    }
    Ok(())
}

#[tauri::command]
async fn waiting(app: AppHandle) -> Vec<Waiting> {
    server::waiting(&app)
}

#[tauri::command]
async fn retry(app: AppHandle) -> Vec<Waiting> {
    app.state::<Server>().flush(&app, true).await;
    server::waiting(&app)
}

#[tauri::command]
async fn discard(app: AppHandle, id: String) -> Vec<Waiting> {
    server::discard(&app, &id);
    server::waiting(&app)
}

#[tauri::command]
async fn check_update(app: AppHandle) -> Answer<updates::Version> {
    updates::check(&app).await
}

#[tauri::command]
async fn install_update(app: AppHandle) -> Answer<()> {
    updates::install(&app)
}

/// Back to the first page, to connect to another server.
#[tauri::command]
async fn leave(app: AppHandle) -> Answer<()> {
    settings::change(&app, |kept| kept.server = None)
        .map_err(|_| fail("disk", "Couldn’t write to this computer’s disk."))?;
    // Signs out here as well, as the sign-in lives in the window's data.
    if let Some(window) = app.get_webview_window("main") {
        drop(window.clear_all_browsing_data());
        drop(window.destroy());
    }
    tokio::time::sleep(Duration::from_millis(300)).await;
    show(&app, None);
    Ok(())
}

fn main() {
    let keep = StateFlags::all() & !StateFlags::VISIBLE;
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            // `denatlas --quick` is for a shortcut set in the desktop's own settings.
            if args.iter().any(|arg| arg == "--quick") {
                toggle_palette(app);
            } else {
                show(app, None);
            }
        }))
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .arg("--hidden")
                .app_name("DenAtlas")
                .build(),
        )
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        // Its own handling of links needs a permission the server's pages don't get.
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(keep)
                .with_denylist(&["palette", "settings"])
                .build(),
        )
        .manage(Server::new())
        .manage(updates::Ready::default())
        .invoke_handler(tauri::generate_handler![
            start,
            connect,
            search,
            ask,
            save,
            add_todo,
            about,
            copied,
            open_link,
            open_atlas,
            open_settings,
            resize,
            close,
            read_settings,
            change_settings,
            waiting,
            retry,
            discard,
            check_update,
            install_update,
            leave,
        ])
        .setup(|app| {
            let app = app.handle();
            app.manage(settings::load(app));
            let window = main_window(app)?;
            palette(app)?;
            tray(app);
            drop(set_hotkey(app, &settings::get(app).hotkey));
            let args: Vec<String> = std::env::args().collect();
            let has = |flag: &str| args.iter().any(|arg| arg == flag);
            if has("--quick") && settings::server(app).is_some() {
                toggle_palette(app);
            } else if !has("--hidden") || settings::server(app).is_none() {
                window.show()?;
                window.set_focus()?;
            }
            let sender = app.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(60)).await;
                    if !server::waiting(&sender).is_empty() {
                        sender.state::<Server>().flush(&sender, false).await;
                    }
                }
            });
            if !cfg!(debug_assertions) {
                tauri::async_runtime::spawn(updates::watch(app.clone()));
            }
            Ok(())
        })
        .on_window_event(|window, event| match (window.label(), event) {
            // Closing leaves it in the tray, where the shortcut keeps working.
            ("main", WindowEvent::CloseRequested { api, .. })
                if window.app_handle().tray_by_id("tray").is_some() =>
            {
                api.prevent_close();
                drop(window.hide());
            }
            // Some systems report a loss of focus while it's still appearing.
            ("palette", WindowEvent::Focused(false))
                if now() - SHOWN.load(Ordering::Relaxed) > 250 =>
            {
                hide_palette(window.app_handle());
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("couldn't start DenAtlas")
        .run(|_app, event| match event {
            RunEvent::ExitRequested {
                api, code: None, ..
            } => api.prevent_exit(),
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => show(_app, None),
            _ => {}
        });
}
