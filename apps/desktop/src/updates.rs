//! Keeps the app up to date from the signed files of its GitHub releases.

use std::{sync::Mutex, time::Duration};

use serde::Serialize;
use tauri::{
    AppHandle, Emitter, Manager,
    utils::{config::BundleType, platform::bundle_type},
};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::server::{Answer, fail};

/// A downloaded update, waiting for a good moment.
#[derive(Default)]
pub struct Ready(Mutex<Option<(Update, Vec<u8>)>>);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    pub current: String,
    pub next: Option<String>,
}

pub fn version(app: &AppHandle) -> Version {
    let ready = app.state::<Ready>();
    let next = ready
        .0
        .lock()
        .unwrap()
        .as_ref()
        .map(|(update, _)| update.version.clone());
    Version {
        current: app.package_info().version.to_string(),
        next,
    }
}

/// Fetches a newer version, but doesn't install it yet.
pub async fn check(app: &AppHandle) -> Answer<Version> {
    let trouble = |_| fail("offline", "Couldn’t check for updates.");
    let found = app
        .updater()
        .map_err(trouble)?
        .check()
        .await
        .map_err(trouble)?;
    if let Some(update) = found
        && version(app).next.as_ref() != Some(&update.version)
    {
        let bytes = update
            .download(|_, _| {}, || {})
            .await
            .map_err(|_| fail("offline", "Couldn’t download the update."))?;
        *app.state::<Ready>().0.lock().unwrap() = Some((update, bytes));
        drop(app.emit("version", version(app)));
        crate::tray(app);
    }
    Ok(version(app))
}

pub fn install(app: &AppHandle) -> Answer<()> {
    let ready = app.state::<Ready>().0.lock().unwrap().take();
    let Some((update, bytes)) = ready else {
        return Err(fail("none", "There’s no update to install."));
    };
    if update.install(&bytes).is_err() {
        *app.state::<Ready>().0.lock().unwrap() = Some((update, bytes));
        return Err(fail("disk", "Couldn’t install the update."));
    }
    app.restart()
}

/// Checks now and then. While nothing is open, updates install by themselves.
pub async fn watch(app: AppHandle) {
    tokio::time::sleep(Duration::from_secs(10)).await;
    loop {
        drop(check(&app).await);
        // A package needs the administrator's password, so that's left to them.
        let asks = matches!(bundle_type(), Some(BundleType::Deb | BundleType::Rpm));
        let open = app
            .webview_windows()
            .values()
            .any(|window| window.is_visible().unwrap_or(true));
        if !asks && !open && version(&app).next.is_some() {
            drop(install(&app));
        }
        tokio::time::sleep(Duration::from_secs(3 * 3600)).await;
    }
}
