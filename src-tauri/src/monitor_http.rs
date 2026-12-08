use crate::{
    active_overlay::{OverlayCache, OverlaySnapshot},
    active_overlay_window,
    discovery::{executable, is_v2, metadata_output},
    grouping::normalized_directory,
    launcher::validate_session_id,
    monitor::{FrameReader, InstanceData, Session, State, now, validated_url},
};
use reqwest::{Client, Response, StatusCode, Url, redirect::Policy};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU32, Ordering},
    },
    time::Duration,
};
use tauri::ipc::Channel;
use tokio::{
    task::JoinSet,
    time::{Instant, MissedTickBehavior, interval, interval_at, sleep, timeout, timeout_at},
};

#[cfg(test)]
#[path = "monitor_http_tests.rs"]
mod tests;

const REQUEST_TIME: Duration = Duration::from_secs(8);
const MAX_RESPONSE: usize = 8 * 1024 * 1024;
const EVENT_TYPES: &[&str] = &[
    "session.created",
    "session.deleted",
    "session.renamed",
    "session.moved",
    "session.agent.selected",
    "session.model.selected",
    "session.status",
    "session.idle",
    "session.retry.scheduled",
    "session.execution.started",
    "session.execution.succeeded",
    "session.execution.failed",
    "session.execution.interrupted",
    "session.step.started",
    "session.tool.input.started",
    "session.tool.called",
    "session.tool.success",
    "session.tool.failed",
    "session.shell.started",
    "session.shell.ended",
    "shell.created",
    "shell.exited",
    "shell.deleted",
    "worktree.updated",
    "worktree.resolved",
];

#[derive(Deserialize)]
pub(crate) struct EndpointInput {
    url: String,
    password: Option<String>,
}

#[derive(Clone, PartialEq, Eq)]
struct Endpoint {
    url: Url,
    password: Option<String>,
    registered_pid: Option<u64>,
}

impl Endpoint {
    fn id(&self) -> String {
        if self.registered_pid.is_some() {
            "shared".into()
        } else {
            self.url.as_str().trim_end_matches('/').into()
        }
    }

    fn label(&self) -> String {
        self.url.as_str().trim_end_matches('/').into()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Instance {
    id: String,
    label: String,
    state: State,
    updated_at: Option<u64>,
}

#[derive(Serialize)]
pub(crate) struct Update {
    instance: Instance,
    sessions: Vec<Session>,
}

type UpdateSink = Arc<dyn Fn(Update) -> bool + Send + Sync>;

#[derive(Default)]
pub(crate) struct Monitor {
    next: AtomicU32,
    current: Mutex<Option<(u32, tauri::async_runtime::JoinHandle<()>)>>,
    overlay: Arc<Mutex<OverlayCache>>,
}

impl Monitor {
    pub fn start(
        &self,
        inputs: Vec<EndpointInput>,
        sink: Channel<Update>,
        app: tauri::AppHandle,
    ) -> Result<u32, &'static str> {
        if inputs.len() > 16 {
            return Err("Too many local monitor endpoints");
        }
        let mut endpoints = BTreeMap::new();
        for input in inputs {
            let url = validated_url(&input.url).ok_or("Invalid loopback monitor endpoint")?;
            let password = input.password.filter(|value| !value.is_empty());
            if password.as_ref().is_some_and(|value| value.len() > 4096) {
                return Err("Invalid monitor password");
            }
            endpoints.insert(
                url.to_string(),
                Endpoint {
                    url,
                    password,
                    registered_pid: None,
                },
            );
        }
        let client = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(2))
            .build()
            .map_err(|_| "Cannot initialize monitor connections")?;
        let mut current = self
            .current
            .lock()
            .map_err(|_| "Cannot access monitor state")?;
        if let Some((_, old)) = current.take() {
            old.abort();
        }
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        self.overlay
            .lock()
            .map_err(|_| "Cannot access monitor overlay")?
            .reset(Some(id));
        let overlay = Arc::clone(&self.overlay);
        let forward: UpdateSink = Arc::new(move |update| {
            let snapshot = overlay.lock().ok().and_then(|mut cache| {
                cache
                    .update(
                        id,
                        &update.instance.id,
                        update.instance.state,
                        &update.sessions,
                    )
                    .then(|| cache.snapshot())
            });
            if let Some(snapshot) = snapshot {
                active_overlay_window::publish(&app, &snapshot);
            }
            sink.send(update).is_ok()
        });
        *current = Some((
            id,
            tauri::async_runtime::spawn(supervise(client, endpoints, forward)),
        ));
        Ok(id)
    }

    pub fn stop(&self, id: u32) -> Result<(), &'static str> {
        let mut current = self
            .current
            .lock()
            .map_err(|_| "Cannot access monitor state")?;
        if current.as_ref().is_some_and(|(active, _)| *active == id)
            && let Some((_, task)) = current.take()
        {
            task.abort();
            self.overlay
                .lock()
                .map_err(|_| "Cannot access monitor overlay")?
                .reset(None);
        }
        Ok(())
    }

    pub fn overlay_snapshot(&self) -> Result<OverlaySnapshot, &'static str> {
        self.overlay
            .lock()
            .map(|cache| cache.snapshot())
            .map_err(|_| "Cannot access monitor overlay")
    }

    pub fn set_overlay_tracking(&self, tracking: bool) -> Result<(), &'static str> {
        self.overlay
            .lock()
            .map_err(|_| "Cannot access monitor overlay")?
            .set_tracking(tracking);
        Ok(())
    }

    pub fn dismiss_overlay_row(
        &self,
        instance_id: &str,
        session_id: &str,
    ) -> Result<OverlaySnapshot, &'static str> {
        let mut overlay = self
            .overlay
            .lock()
            .map_err(|_| "Cannot access monitor overlay")?;
        if !overlay.dismiss(instance_id, session_id) {
            return Err("Only ended overlay sessions can be removed");
        }
        Ok(overlay.snapshot())
    }
}

fn registry_path() -> Option<PathBuf> {
    let program = executable("opencode").ok()?;
    if !is_v2(&metadata_output(&program, &["--version"]).ok()?) {
        return None;
    }
    let state = PathBuf::from(metadata_output(&program, &["debug", "paths", "state"]).ok()?);
    state.is_absolute().then(|| state.join("service.json"))
}

fn read_registry(path: &Path) -> Option<Endpoint> {
    #[derive(Deserialize)]
    struct Registration {
        version: String,
        url: String,
        password: String,
        pid: u64,
    }
    let entry: Registration = serde_json::from_reader(File::open(path).ok()?.take(16_384)).ok()?;
    if !is_v2(&entry.version)
        || entry.pid == 0
        || entry.password.is_empty()
        || entry.password.len() > 4096
    {
        return None;
    }
    Some(Endpoint {
        url: validated_url(&entry.url)?,
        password: Some(entry.password),
        registered_pid: Some(entry.pid),
    })
}

async fn supervise(client: Client, endpoints: BTreeMap<String, Endpoint>, sink: UpdateSink) {
    let mut manual = JoinSet::new();
    let manual_urls: BTreeSet<_> = endpoints.keys().cloned().collect();
    for endpoint in endpoints.into_values() {
        manual.spawn(watch(client.clone(), endpoint, sink.clone()));
    }
    let mut registry = JoinSet::new();
    let Some(path) = tokio::task::spawn_blocking(registry_path)
        .await
        .ok()
        .flatten()
    else {
        while manual.join_next().await.is_some() {}
        return;
    };
    let mut previous: Option<Endpoint> = None;
    loop {
        let path = path.clone();
        let found = tokio::task::spawn_blocking(move || read_registry(&path))
            .await
            .ok()
            .flatten()
            .filter(|target| !manual_urls.contains(target.url.as_str()));
        if found != previous {
            registry.shutdown().await;
            if let Some(target) = found.clone() {
                registry.spawn(watch(client.clone(), target, sink.clone()));
            } else if let Some(old) = &previous {
                publish(
                    &sink,
                    old,
                    State::Disconnected,
                    None,
                    &InstanceData::default(),
                    false,
                );
            }
            previous = found;
        }
        sleep(Duration::from_secs(4)).await;
    }
}

fn publish(
    sink: &UpdateSink,
    endpoint: &Endpoint,
    state: State,
    updated_at: Option<u64>,
    data: &InstanceData,
    local: bool,
) -> bool {
    sink(Update {
        instance: Instance {
            id: endpoint.id(),
            label: endpoint.label(),
            state,
            updated_at,
        },
        sessions: data.view(state, local),
    })
}

fn request(
    client: &Client,
    endpoint: &Endpoint,
    path: &str,
    query: &[(&str, &str)],
) -> reqwest::RequestBuilder {
    let mut url = endpoint.url.clone();
    url.set_path(path);
    if !query.is_empty() {
        url.query_pairs_mut().extend_pairs(query);
    }
    let request = client.get(url);
    if let Some(password) = &endpoint.password {
        request.basic_auth("opencode", Some(password))
    } else {
        request
    }
}

fn checked(response: Response) -> Result<Response, State> {
    match response.status() {
        status if status.is_success() => Ok(response),
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err(State::Unauthorized),
        StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED => Err(State::Unsupported),
        _ => Err(State::Disconnected),
    }
}

async fn json_response(request: reqwest::RequestBuilder) -> Result<Value, State> {
    timeout(REQUEST_TIME, async {
        let mut response = checked(request.send().await.map_err(|_| State::Disconnected)?)?;
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| State::Disconnected)? {
            if bytes.len() + chunk.len() > MAX_RESPONSE {
                return Err(State::Unsupported);
            }
            bytes.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&bytes).map_err(|_| State::Unsupported)
    })
    .await
    .map_err(|_| State::Disconnected)?
}

async fn active(client: &Client, endpoint: &Endpoint) -> Result<Value, State> {
    let response = json_response(request(client, endpoint, "/api/session/active", &[])).await?;
    response
        .get("data")
        .filter(|data| data.is_object())
        .cloned()
        .ok_or(State::Unsupported)
}

async fn sessions(client: &Client, endpoint: &Endpoint) -> Result<Vec<Value>, State> {
    let mut rows = Vec::new();
    let mut cursor: Option<String> = None;
    // shortcut: browse a bounded recent history; fetch older active sessions by ID below.
    for _ in 0..50 {
        let query = cursor
            .as_deref()
            .map_or(("limit", "50"), |cursor| ("cursor", cursor));
        let response = json_response(request(client, endpoint, "/api/session", &[query])).await?;
        rows.extend(
            response["data"]
                .as_array()
                .ok_or(State::Unsupported)?
                .iter()
                .take(2500usize.saturating_sub(rows.len()))
                .cloned(),
        );
        let next = response["cursor"]["next"].as_str().map(str::to_owned);
        if rows.len() == 2500 || next.is_none() || next == cursor {
            break;
        }
        cursor = next;
    }
    Ok(rows)
}

async fn supplement_active(
    client: &Client,
    endpoint: &Endpoint,
    rows: &mut Vec<Value>,
    running: &Value,
) {
    if let Some(running) = running.as_object() {
        let loaded: BTreeSet<_> = rows
            .iter()
            .filter_map(|row| row["id"].as_str().map(str::to_owned))
            .collect();
        for id in running
            .keys()
            .filter(|id| !loaded.contains(*id) && validate_session_id(id).is_ok())
            .take(64)
        {
            if let Ok(value) = json_response(request(
                client,
                endpoint,
                &format!("/api/session/{id}"),
                &[],
            ))
            .await
                && value["data"]["id"] == id.as_str()
            {
                rows.push(value["data"].clone());
            }
        }
    }
}

async fn worktrees(client: &Client, endpoint: &Endpoint, project: &str) -> Option<Vec<String>> {
    let value = json_response(request(
        client,
        endpoint,
        "/api/worktree",
        &[("projectID", project)],
    ))
    .await
    .ok()?;
    Some(
        value
            .as_array()?
            .iter()
            .filter_map(|item| item["directory"].as_str().map(str::to_owned))
            .collect(),
    )
}

fn recent_shell_locations(rows: &[Value]) -> Vec<String> {
    let mut candidates: Vec<_> = rows
        .iter()
        .filter_map(|row| {
            let directory = row["location"]["directory"]
                .as_str()
                .filter(|dir| !dir.is_empty())?;
            Some((row["time"]["updated"].as_u64().unwrap_or(0), directory))
        })
        .collect();
    candidates.sort_unstable_by_key(|&(updated, _)| std::cmp::Reverse(updated));
    let mut seen = BTreeSet::new();
    // shortcut: the Shell list is location-scoped; warm only recent locations to bound startup work.
    candidates
        .into_iter()
        .map(|(_, directory)| directory)
        .filter(|directory| seen.insert(normalized_directory(directory)))
        .take(16)
        .map(str::to_owned)
        .collect()
}

async fn recover_shells(
    client: &Client,
    endpoint: &Endpoint,
    locations: Vec<String>,
    data: &mut InstanceData,
) {
    let mut pending = JoinSet::new();
    for location in locations {
        let request = request(
            client,
            endpoint,
            "/api/shell",
            &[("location[directory]", &location)],
        );
        pending.spawn(json_response(request));
    }
    let deadline = Instant::now() + Duration::from_secs(3);
    while let Ok(Some(result)) = timeout_at(deadline, pending.join_next()).await {
        if let Ok(Ok(response)) = result
            && let Some(entries) = response["data"].as_array()
        {
            for entry in entries.iter().filter(|entry| entry["status"] == "running") {
                data.observe_linked_shell(entry);
            }
        }
    }
}

async fn watch(client: Client, endpoint: Endpoint, sink: UpdateSink) {
    let mut data = InstanceData::default();
    let mut updated = None;
    if !publish(&sink, &endpoint, State::Connecting, updated, &data, false) {
        return;
    }
    let mut backoff = 1;
    loop {
        let start = Instant::now();
        match connected(&client, &endpoint, &sink, &mut data, &mut updated).await {
            Ok(()) => return,
            Err(state) => {
                if !publish(&sink, &endpoint, state, updated, &data, false) {
                    return;
                }
                if start.elapsed() >= Duration::from_secs(15) {
                    backoff = 1;
                }
            }
        }
        sleep(Duration::from_secs(backoff)).await;
        backoff = (backoff * 2).min(30);
    }
}

async fn connected(
    client: &Client,
    endpoint: &Endpoint,
    sink: &UpdateSink,
    data: &mut InstanceData,
    updated: &mut Option<u64>,
) -> Result<(), State> {
    let info = json_response(request(client, endpoint, "/api/info", &[])).await?;
    if !info["version"].as_str().is_some_and(is_v2) {
        return Err(State::Unsupported);
    }
    let local =
        endpoint.registered_pid.is_some() && endpoint.registered_pid == info["pid"].as_u64();
    if endpoint.registered_pid.is_some() && !local {
        return Err(State::Disconnected);
    }
    let query: Vec<_> = EVENT_TYPES.iter().map(|kind| ("types", *kind)).collect();
    let mut stream = checked(
        timeout(
            REQUEST_TIME,
            request(client, endpoint, "/api/event", &query)
                .header(reqwest::header::ACCEPT, "text/event-stream")
                .send(),
        )
        .await
        .map_err(|_| State::Disconnected)?
        .map_err(|_| State::Disconnected)?,
    )?;
    if !stream
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with("text/event-stream"))
    {
        return Err(State::Unsupported);
    }
    let mut rows = sessions(client, endpoint).await?;
    let running = active(client, endpoint).await?;
    supplement_active(client, endpoint, &mut rows, &running).await;
    let projects: BTreeSet<_> = rows
        .iter()
        .filter_map(|row| row["projectID"].as_str().map(str::to_owned))
        .collect();
    let shell_locations = recent_shell_locations(&rows);
    data.replace(rows, &running);
    data.worktrees.clear();
    recover_shells(client, endpoint, shell_locations, data).await;
    *updated = Some(now());
    if !publish(sink, endpoint, State::Online, *updated, data, local) {
        return Ok(());
    }

    let mut inventory = JoinSet::new();
    let mut detail_requests = JoinSet::<(String, Result<Value, State>)>::new();
    let mut pending = BTreeSet::new();
    for project in projects.into_iter().take(32) {
        lookup_worktree(&mut inventory, &mut pending, client, endpoint, project);
    }
    let mut reader = FrameReader::default();
    let mut tick = interval(Duration::from_millis(150));
    tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let period = Duration::from_secs(30);
    let mut consistency = interval_at(Instant::now() + period, period);
    consistency.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut dirty = false;
    loop {
        tokio::select! {
            chunk = stream.chunk() => {
                let chunk = chunk.map_err(|_| State::Disconnected)?.ok_or(State::Disconnected)?;
                for event in reader.feed(&chunk) {
                    if matches!(event["type"].as_str(), Some("worktree.updated" | "worktree.resolved" | "session.created" | "session.moved"))
                        && let Some(project) = event["data"]["projectID"].as_str()
                    {
                        lookup_worktree(&mut inventory, &mut pending, client, endpoint, project.to_owned());
                    }
                    if data.apply(&event) { *updated = Some(now()); dirty = true; }
                }
            }
            result = inventory.join_next(), if !inventory.is_empty() => {
                if let Some(Ok((project, paths))) = result {
                    pending.remove(&project);
                    if let Some(paths) = paths { data.worktrees.insert(project, paths); dirty = true; }
                }
            }
            result = detail_requests.join_next(), if !detail_requests.is_empty() => {
                if let Some(Ok((id, Ok(info)))) = result
                    && data.fill_session_details(&id, &info["data"])
                {
                    dirty = true;
                    if let Some(project) = info["data"]["projectID"].as_str()
                        && !data.worktrees.contains_key(project)
                    {
                        lookup_worktree(&mut inventory, &mut pending, client, endpoint, project.to_owned());
                    }
                }
            }
            _ = consistency.tick() => {
                let running = active(client, endpoint).await?;
                if data.reconcile_active(&running) { *updated = Some(now()); dirty = true; }
                if detail_requests.is_empty() {
                    for id in data.missing_session_details() {
                        let lookup = request(client, endpoint, &format!("/api/session/{id}"), &[]);
                        detail_requests.spawn(async move { (id, json_response(lookup).await) });
                    }
                }
            }
            _ = tick.tick() => {
                if dirty && !publish(sink, endpoint, State::Online, *updated, data, local) { return Ok(()); }
                dirty = false;
            }
        }
    }
}

fn lookup_worktree(
    inventory: &mut JoinSet<(String, Option<Vec<String>>)>,
    pending: &mut BTreeSet<String>,
    client: &Client,
    endpoint: &Endpoint,
    project: String,
) {
    if pending.len() >= 32 || !pending.insert(project.clone()) {
        return;
    }
    let client = client.clone();
    let endpoint = endpoint.clone();
    inventory.spawn(async move {
        let result = worktrees(&client, &endpoint, &project).await;
        (project, result)
    });
}
