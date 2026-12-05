use crate::{
    dto::SessionSummary,
    error::{BackendError, Result},
    rename_process::Credentials,
};
use reqwest::{Method, blocking::Client, redirect::Policy};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    net::{IpAddr, Ipv4Addr},
    path::Path,
    time::Duration,
};

#[cfg(test)]
#[path = "rename_api_tests.rs"]
mod tests;

pub(crate) struct RenameApi {
    client: Client,
    base: reqwest::Url,
    credentials: Credentials,
    directory: String,
    pub(crate) v2: bool,
}

#[derive(Deserialize)]
struct ApiTime {
    created: i64,
}

#[derive(Deserialize)]
struct ApiSession {
    id: String,
    #[serde(rename = "projectID")]
    project_id: String,
    directory: String,
    title: String,
    time: ApiTime,
}

#[derive(Deserialize)]
struct ApiPath {
    directory: String,
}

pub(crate) fn parse_endpoint(line: &str) -> Result<reqwest::Url> {
    let line = line.trim();
    let url = line
        .strip_prefix("opencode server listening on ")
        .or_else(|| line.strip_prefix("server listening on "))
        .and_then(|text| reqwest::Url::parse(text).ok())
        .ok_or_else(|| BackendError::Rename("Unexpected OpenCode server startup output".into()))?;
    if url.scheme() != "http"
        || url.host_str() != Some("127.0.0.1")
        || url.port().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(BackendError::Rename(
            "Server did not bind an ephemeral IPv4 loopback endpoint".into(),
        ));
    }
    Ok(url)
}

impl RenameApi {
    pub fn new(base: reqwest::Url, credentials: Credentials, directory: &str) -> Result<Self> {
        let client = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(2))
            .timeout(Duration::from_secs(10))
            .local_address(IpAddr::V4(Ipv4Addr::LOCALHOST))
            .build()
            .map_err(|_| BackendError::Rename("Cannot initialize loopback HTTP client".into()))?;
        Ok(Self {
            client,
            base,
            credentials,
            directory: directory.into(),
            v2: false,
        })
    }

    fn request<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<T> {
        let response = self.send(method, path, body)?;
        let bytes = std::io::Read::take(response, 65537);
        serde_json::from_reader(bytes)
            .map_err(|_| BackendError::Rename("Invalid or oversized loopback API response".into()))
    }

    fn send(
        &self,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<reqwest::blocking::Response> {
        let mut url = self
            .base
            .join(path)
            .map_err(|_| BackendError::Rename("Invalid API path".into()))?;
        url.query_pairs_mut().append_pair(
            if self.v2 {
                "location[directory]"
            } else {
                "directory"
            },
            &self.directory,
        );
        let is_fork = method == Method::POST && path.ends_with("/fork");
        let mut request = self
            .client
            .request(method, url)
            .basic_auth(&self.credentials.username, Some(&self.credentials.password));
        if let Some(body) = body {
            request = request.json(body);
        }
        if is_fork {
            request = request.timeout(Duration::from_secs(60));
        }
        let response = request.send().map_err(|_| {
            if is_fork {
                return BackendError::ForkUnconfirmed;
            }
            BackendError::Rename(
                "Loopback API request failed or timed out; refresh before retrying".into(),
            )
        })?;
        if !response.status().is_success() {
            return Err(BackendError::Rename(format!(
                "Loopback API returned HTTP {}",
                response.status().as_u16()
            )));
        }
        Ok(response)
    }

    fn session(&self, id: &str) -> Result<ApiSession> {
        if !self.v2 {
            return self.request(Method::GET, &format!("/session/{id}"), None);
        }
        #[derive(Deserialize)]
        struct Envelope {
            data: V2Session,
        }
        #[derive(Deserialize)]
        struct V2Session {
            id: String,
            #[serde(rename = "projectID")]
            project_id: String,
            location: ApiPath,
            #[serde(default)]
            title: String,
            time: ApiTime,
        }
        let remote: Envelope = self.request(Method::GET, &format!("/api/session/{id}"), None)?;
        Ok(ApiSession {
            id: remote.data.id,
            project_id: remote.data.project_id,
            directory: remote.data.location.directory,
            title: remote.data.title,
            time: remote.data.time,
        })
    }

    pub fn verify_session(&self, session: &SessionSummary) -> Result<()> {
        if !self.v2 {
            let path: ApiPath = self.request(Method::GET, "/path", None)?;
            if Path::new(&path.directory).canonicalize()?
                != Path::new(&session.directory).canonicalize()?
            {
                return Err(BackendError::Rename(
                    "Server project directory differs from selected session".into(),
                ));
            }
        }
        let remote = self.session(&session.id)?;
        if remote.id != session.id
            || remote.project_id != session.project_id
            || Path::new(&remote.directory).canonicalize()?
                != Path::new(&session.directory).canonicalize()?
            || remote.time.created != session.created_at
            || remote.title != session.title
        {
            return Err(BackendError::Rename(
                "Server session differs from catalog; refresh before retrying".into(),
            ));
        }
        Ok(())
    }

    pub fn update(&self, id: &str, title: &str) -> Result<()> {
        let body = json!({"title":title});
        if self.v2 {
            let response = self.send(Method::PATCH, &format!("/api/session/{id}"), Some(&body))?;
            if response.status() != reqwest::StatusCode::NO_CONTENT {
                return Err(BackendError::Rename(
                    "Unexpected session update status; refresh before retrying".into(),
                ));
            }
            // The caller verifies the persisted title in the selected database after stopping the server.
            return Ok(());
        }
        let remote: ApiSession =
            self.request(Method::PATCH, &format!("/session/{id}"), Some(&body))?;
        if remote.id != id || remote.title != title {
            return Err(BackendError::Rename(
                "OpenCode did not acknowledge the requested title; refresh before retrying".into(),
            ));
        }
        Ok(())
    }

    pub fn fork(&self, id: &str, before: Option<&str>) -> Result<String> {
        #[derive(Deserialize)]
        struct Source {
            #[serde(rename = "sessionID")]
            session_id: String,
        }
        #[derive(Deserialize)]
        struct Forked {
            id: String,
            fork: Source,
        }
        #[derive(Deserialize)]
        struct Envelope {
            data: Forked,
        }
        let body = before.map_or_else(|| json!({}), |message| json!({"before":message}));
        let response: Envelope = self.request(
            Method::POST,
            &format!("/api/session/{id}/fork"),
            Some(&body),
        )?;
        let forked = response.data;
        if forked.id == id
            || forked.fork.session_id != id
            || crate::launcher::validate_session_id(&forked.id).is_err()
        {
            return Err(BackendError::Fork("OpenCode did not acknowledge a fork of the selected session; refresh before retrying".into()));
        }
        Ok(forked.id)
    }
}
