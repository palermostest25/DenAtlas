//! What the app remembers between runs.

use std::{fs, path::PathBuf, sync::Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Url};

pub const HOTKEY: &str = "CommandOrControl+Shift+Space";

#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub server: Option<Url>,
    /// Empty when there's no shortcut.
    pub hotkey: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            server: None,
            hotkey: HOTKEY.to_owned(),
        }
    }
}

pub struct Kept(Mutex<Settings>);

fn path(app: &AppHandle) -> PathBuf {
    app.path()
        .app_config_dir()
        .expect("a settings folder")
        .join("settings.json")
}

pub fn load(app: &AppHandle) -> Kept {
    let read = fs::read(path(app)).ok();
    Kept(Mutex::new(
        read.and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default(),
    ))
}

pub fn get(app: &AppHandle) -> Settings {
    app.state::<Kept>().0.lock().unwrap().clone()
}

pub fn server(app: &AppHandle) -> Option<Url> {
    get(app).server
}

pub fn change(app: &AppHandle, edit: impl FnOnce(&mut Settings)) -> std::io::Result<()> {
    let kept = app.state::<Kept>();
    let mut now = kept.0.lock().unwrap();
    let mut next = now.clone();
    edit(&mut next);
    let path = path(app);
    fs::create_dir_all(path.parent().expect("a folder"))?;
    let part = path.with_extension("part");
    fs::write(&part, serde_json::to_vec_pretty(&next)?)?;
    fs::rename(part, path)?;
    *now = next;
    Ok(())
}
