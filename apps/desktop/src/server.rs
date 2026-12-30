//! Talks to the user's DenAtlas server with the sign-in of the main window.

use std::{fs, io::Write, path::PathBuf, time::Duration};

use reqwest::{Client, Method, StatusCode, redirect::Policy};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, Url};
use tokio::sync::Mutex;

use crate::settings;

/// Why something didn't work. `code` is for the page, `message` for people.
#[derive(Clone, Debug, Serialize)]
pub struct Fail {
    pub code: &'static str,
    pub message: String,
}

pub type Answer<T> = Result<T, Fail>;

pub fn fail(code: &'static str, message: impl Into<String>) -> Fail {
    Fail {
        code,
        message: message.into(),
    }
}

/// Only the home network may go without encryption.
fn is_home(host: &str) -> bool {
    host == "localhost"
        || host.ends_with(".local")
        || host
            .parse::<std::net::Ipv4Addr>()
            .is_ok_and(|ip| ip.is_private() || ip.is_loopback())
}

/// Turns what someone typed into the server's origin.
pub fn origin(typed: &str) -> Answer<Url> {
    let typed = typed.trim();
    let full = if typed.contains("://") {
        typed.to_owned()
    } else {
        format!("https://{typed}")
    };
    let bad = || fail("address", "That doesn’t look like a web address.");
    let url = Url::parse(&full).map_err(|_| bad())?;
    let host = url.host_str().ok_or_else(bad)?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(bad());
    }
    match url.scheme() {
        "https" => {}
        "http" if is_home(host) => {}
        "http" => {
            return Err(fail(
                "address",
                "Use https:// for a server outside your home network.",
            ));
        }
        _ => return Err(bad()),
    }
    Url::parse(&url.origin().ascii_serialization()).map_err(|_| bad())
}

fn text(url: &Url) -> String {
    url.origin().ascii_serialization()
}

/// A web address, or a page of the server itself.
pub fn link(server: &Url, target: &str) -> Option<Url> {
    let url = server.join(target).ok()?;
    matches!(url.scheme(), "http" | "https").then_some(url)
}

pub struct Server {
    client: Client,
    sending: Mutex<()>,
}

/// Something to save that the server hasn't confirmed yet.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Waiting {
    pub request_id: String,
    pub text: String,
    /// Kept for the server it was meant for.
    server: String,
    /// The server turned it down, so trying again won't help by itself.
    #[serde(default)]
    pub refused: Option<String>,
}

impl Server {
    pub fn new() -> Self {
        Self {
            client: Client::builder()
                .connect_timeout(Duration::from_secs(8))
                .redirect(Policy::none())
                .build()
                .expect("no TLS"),
            sending: Mutex::new(()),
        }
    }

    /// Whether a DenAtlas server answers there.
    pub async fn reach(&self, server: &Url) -> Answer<()> {
        let unreachable = |error: reqwest::Error| {
            fail(
                "offline",
                if error.is_connect() && format!("{error:?}").contains("ertificate") {
                    "That server’s certificate isn’t trusted by this computer."
                } else {
                    "Can’t reach that server. Check the address and your connection."
                },
            )
        };
        let response = self
            .client
            .get(server.join("/api/atlas?limit=1").expect("valid path"))
            .timeout(Duration::from_secs(12))
            .send()
            .await
            .map_err(unreachable)?;
        let status = response.status();
        if status.is_server_error() {
            return Err(fail("offline", "The server is starting or having trouble."));
        }
        let body: Value = response.json().await.unwrap_or_default();
        // Without a sign-in it says so in its own words.
        if status == StatusCode::UNAUTHORIZED && body["error"].is_string() {
            return Ok(());
        }
        Err(fail(
            "address",
            "There’s no DenAtlas server at that address.",
        ))
    }

    async fn call(
        &self,
        app: &AppHandle,
        method: Method,
        query: &str,
        body: Option<Value>,
        patience: u64,
    ) -> Answer<Value> {
        let server =
            settings::server(app).ok_or_else(|| fail("setup", "Connect to your server first."))?;
        let mut url = server.join("/api/atlas").expect("valid path");
        url.set_query(Some(query));
        // The main window holds the sign-in. Nothing else is stored for it.
        let cookies = app
            .get_webview_window("main")
            .and_then(|window| window.cookies_for_url(url.clone()).ok())
            .unwrap_or_default()
            .iter()
            .map(|cookie| format!("{}={}", cookie.name(), cookie.value()))
            .collect::<Vec<_>>()
            .join("; ");
        let mut request = self
            .client
            .request(method, url)
            .timeout(Duration::from_secs(patience))
            .header("Cookie", cookies)
            .header("Origin", text(&server));
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request
            .send()
            .await
            .map_err(|_| fail("offline", "Can’t reach your server."))?;
        let status = response.status();
        let body: Value = response.json().await.unwrap_or_default();
        if status.is_success() {
            return Ok(body);
        }
        let code = match status.as_u16() {
            401 => "signin",
            403 | 408 | 409 | 425 | 429 => "refused",
            400..=499 => "invalid",
            _ => "offline",
        };
        let said = body["error"].as_str().map(str::to_owned);
        Err(fail(
            code,
            match code {
                "signin" => "Sign in to DenAtlas first.".to_owned(),
                _ => said.unwrap_or_else(|| {
                    format!("The server answered with error {}.", status.as_u16())
                }),
            },
        ))
    }

    pub async fn search(&self, app: &AppHandle, words: &str) -> Answer<Value> {
        let query = tauri::Url::parse_with_params("x:/", [("q", words), ("limit", "12")])
            .expect("valid query");
        self.call(
            app,
            Method::GET,
            query.query().unwrap_or_default(),
            None,
            20,
        )
        .await
    }

    pub async fn ask(&self, app: &AppHandle, body: Value) -> Answer<Value> {
        self.call(app, Method::POST, "ask", Some(body), 95).await
    }

    pub async fn about(&self, app: &AppHandle) -> Answer<Value> {
        self.call(app, Method::GET, "ask", None, 20).await
    }

    pub async fn add_todo(&self, app: &AppHandle, content: &str) -> Answer<Value> {
        self.call(
            app,
            Method::POST,
            "todos",
            Some(json!({ "content": content })),
            30,
        )
        .await
    }

    /// Writes it down here first, so nothing is lost without a connection.
    pub fn keep(&self, app: &AppHandle, words: &str) -> Answer<Waiting> {
        let server =
            settings::server(app).ok_or_else(|| fail("setup", "Connect to your server first."))?;
        let item = Waiting {
            request_id: uuid::Uuid::new_v4().to_string(),
            text: words.to_owned(),
            server: text(&server),
            refused: None,
        };
        write(app, &item).map_err(|_| fail("disk", "Couldn’t write to this computer’s disk."))?;
        Ok(item)
    }

    /// Sends one kept item. The server ignores repeats of the same request.
    async fn deliver(&self, app: &AppHandle, item: &Waiting) -> Answer<Value> {
        let body = json!({ "requestId": item.request_id, "text": item.text });
        let sent = match self.call(app, Method::POST, "", Some(body), 60).await {
            Ok(receipt) if receipt["receiptId"].is_string() => Ok(receipt),
            Ok(_) => Err(fail("offline", "The server didn’t confirm it.")),
            Err(error) => Err(error),
        };
        match &sent {
            Ok(_) => drop(fs::remove_file(file(app, &item.request_id))),
            Err(error) if error.code == "invalid" => {
                let refused = Some(error.message.clone());
                drop(write(
                    app,
                    &Waiting {
                        refused,
                        ..item.clone()
                    },
                ));
            }
            Err(_) => {}
        }
        sent
    }

    pub async fn send(&self, app: &AppHandle, item: &Waiting) -> Answer<Value> {
        let _one_at_a_time = self.sending.lock().await;
        let sent = self.deliver(app, item).await;
        drop(app.emit("waiting", waiting(app).len()));
        sent
    }

    /// Sends what's still waiting, until the server can't be reached.
    pub async fn flush(&self, app: &AppHandle, refused_too: bool) {
        let Some(server) = settings::server(app).map(|url| text(&url)) else {
            return;
        };
        let _one_at_a_time = self.sending.lock().await;
        for item in waiting(app) {
            if item.server != server || (item.refused.is_some() && !refused_too) {
                continue;
            }
            if let Err(error) = self.deliver(app, &item).await
                && error.code != "invalid"
            {
                break;
            }
        }
        drop(app.emit("waiting", waiting(app).len()));
    }
}

fn folder(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("a data folder")
        .join("waiting")
}

fn file(app: &AppHandle, id: &str) -> PathBuf {
    folder(app).join(format!("{id}.json"))
}

fn write(app: &AppHandle, item: &Waiting) -> std::io::Result<()> {
    let folder = folder(app);
    fs::create_dir_all(&folder)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o700))?;
    }
    // Written aside and moved into place, so a crash can't leave half a note.
    let part = folder.join(format!("{}.part", item.request_id));
    let mut out = fs::File::create(&part)?;
    out.write_all(&serde_json::to_vec(item)?)?;
    out.sync_all()?;
    fs::rename(part, file(app, &item.request_id))
}

/// What's still on this computer only, oldest first.
pub fn waiting(app: &AppHandle) -> Vec<Waiting> {
    let mut found: Vec<_> = fs::read_dir(folder(app))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.path().extension().is_some_and(|kind| kind == "json"))
        .filter_map(|entry| {
            let item: Waiting = serde_json::from_slice(&fs::read(entry.path()).ok()?).ok()?;
            Some((entry.metadata().ok()?.modified().ok()?, item))
        })
        .collect();
    found.sort_by_key(|(at, _)| *at);
    found.into_iter().map(|(_, item)| item).collect()
}

pub fn discard(app: &AppHandle, id: &str) {
    if uuid::Uuid::parse_str(id).is_ok() {
        drop(fs::remove_file(file(app, id)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_address_people_type() {
        let ok = |typed: &str| origin(typed).unwrap().to_string();
        assert_eq!(ok(" atlas.example.com "), "https://atlas.example.com/");
        assert_eq!(
            ok("https://atlas.example.com/dashboard?x=1"),
            "https://atlas.example.com/"
        );
        assert_eq!(ok("http://192.168.1.10:3000"), "http://192.168.1.10:3000/");
        assert_eq!(ok("http://localhost:3100"), "http://localhost:3100/");
        for typed in [
            "",
            "http://atlas.example.com",
            "ftp://a.b",
            "https://me:pw@a.b",
            "http://8.8.8.8",
        ] {
            assert!(origin(typed).is_err(), "{typed}");
        }
    }

    #[test]
    fn only_follows_web_links() {
        let server = origin("atlas.example.com").unwrap();
        assert_eq!(
            link(&server, "/dashboard").unwrap().as_str(),
            "https://atlas.example.com/dashboard"
        );
        assert!(link(&server, "https://github.com/a/b").is_some());
        for target in ["file:///etc/passwd", "javascript:alert(1)", "ssh://host"] {
            assert!(link(&server, target).is_none(), "{target}");
        }
    }
}
