use crate::monitor::{Session, State};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OverlayRow {
    pub instance_id: String,
    pub session_id: String,
    title: String,
    worktree: String,
    status: &'static str,
    shell_running: bool,
    active_children: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    tool: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    removable: Option<bool>,
    #[serde(skip)]
    execution_end: Option<u64>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OverlaySnapshot {
    revision: u64,
    pub machine_name: String,
    pub rows: Vec<OverlayRow>,
    online_instances: usize,
    connecting_instances: usize,
    unavailable_instances: usize,
}

#[derive(PartialEq, Eq)]
struct OverlayInstance {
    state: State,
    rows: Vec<OverlayRow>,
}

struct TrackedRow {
    row: OverlayRow,
    baseline_end: Option<u64>,
}

#[derive(Default)]
pub(crate) struct OverlayCache {
    generation: Option<u32>,
    revision: u64,
    instances: BTreeMap<String, OverlayInstance>,
    retained: BTreeMap<String, BTreeMap<String, TrackedRow>>,
    tracking: bool,
}

impl OverlayCache {
    pub fn reset(&mut self, generation: Option<u32>) {
        self.generation = generation;
        self.instances.clear();
        for row in self
            .retained
            .values_mut()
            .flat_map(|rows| rows.values_mut())
        {
            if row.row.removable != Some(true) {
                settle_row(&mut row.row, "unknown");
            }
        }
        self.revision += 1;
    }

    pub fn set_tracking(&mut self, tracking: bool) {
        self.tracking = tracking;
        if tracking {
            for (id, instance) in &self.instances {
                let tracked = self.retained.entry(id.clone()).or_default();
                for row in &instance.rows {
                    remember_active(tracked, row, true);
                }
            }
        }
    }

    pub fn dismiss(&mut self, instance_id: &str, session_id: &str) -> bool {
        let Some(rows) = self.retained.get_mut(instance_id) else {
            return false;
        };
        if rows
            .get(session_id)
            .is_none_or(|row| row.row.removable != Some(true))
        {
            return false;
        }
        rows.remove(session_id);
        if rows.is_empty() {
            self.retained.remove(instance_id);
        }
        self.revision += 1;
        true
    }

    pub fn update(
        &mut self,
        generation: u32,
        instance_id: &str,
        state: State,
        sessions: &[Session],
    ) -> bool {
        if self.generation != Some(generation) {
            return false;
        }
        let rows = if state == State::Online {
            rows_for_instance(instance_id, sessions)
        } else {
            Vec::new()
        };
        let mut history_changed = false;
        if self.tracking || self.retained.contains_key(instance_id) {
            let tracked = self.retained.entry(instance_id.into()).or_default();
            for row in &rows {
                history_changed |= remember_active(tracked, row, self.tracking);
            }
            let active_ids: BTreeSet<_> = rows.iter().map(|row| row.session_id.as_str()).collect();
            let known: BTreeMap<_, _> = if state == State::Online {
                sessions
                    .iter()
                    .map(|session| (session.id.as_str(), session))
                    .collect()
            } else {
                BTreeMap::new()
            };
            for tracked in tracked.values_mut() {
                let session = known.get(tracked.row.session_id.as_str());
                if let Some(session) = session {
                    let (title, worktree) = session.overlay_labels();
                    if !title.trim().is_empty() && title != tracked.row.title {
                        tracked.row.title = title;
                        history_changed = true;
                    }
                    if !worktree.is_empty() && worktree != tracked.row.worktree {
                        tracked.row.worktree = worktree;
                        history_changed = true;
                    }
                }
                if tracked.row.removable == Some(true)
                    || active_ids.contains(tracked.row.session_id.as_str())
                {
                    continue;
                }
                let status = session.map_or("unknown", |session| {
                    if let Some((id, status)) = session.observed_execution_end
                        && Some(id) != tracked.baseline_end
                    {
                        status
                    } else if session.status == "idle" {
                        "stopped"
                    } else {
                        "unknown"
                    }
                });
                if tracked.row.status != status {
                    settle_row(&mut tracked.row, status);
                    history_changed = true;
                }
            }
        }
        let instance = OverlayInstance { state, rows };
        if !history_changed && self.instances.get(instance_id) == Some(&instance) {
            return false;
        }
        self.instances.insert(instance_id.to_owned(), instance);
        self.revision += 1;
        true
    }

    pub fn snapshot(&self) -> OverlaySnapshot {
        let mut result = OverlaySnapshot {
            revision: self.revision,
            machine_name: std::env::var("COMPUTERNAME")
                .unwrap_or_default()
                .trim()
                .to_owned(),
            ..OverlaySnapshot::default()
        };
        for instance in self.instances.values() {
            match instance.state {
                State::Online => result.online_instances += 1,
                State::Connecting => result.connecting_instances += 1,
                State::Disconnected | State::Unauthorized | State::Unsupported => {
                    result.unavailable_instances += 1
                }
            }
            result.rows.extend(instance.rows.iter().cloned());
        }
        result.rows.extend(
            self.retained
                .values()
                .flat_map(|rows| rows.values())
                .filter(|tracked| !matches!(tracked.row.status, "running" | "retry"))
                .map(|tracked| tracked.row.clone()),
        );
        result
    }
}

fn remember_active(
    tracked: &mut BTreeMap<String, TrackedRow>,
    active: &OverlayRow,
    add_new: bool,
) -> bool {
    if let Some(previous) = tracked.get_mut(&active.session_id) {
        if previous.row == *active {
            return false;
        }
        if previous.row.removable == Some(true) {
            previous.baseline_end = active.execution_end;
        }
        previous.row = active.clone();
        true
    } else if add_new {
        tracked.insert(
            active.session_id.clone(),
            TrackedRow {
                row: active.clone(),
                baseline_end: active.execution_end,
            },
        );
        true
    } else {
        false
    }
}

fn settle_row(row: &mut OverlayRow, status: &'static str) {
    row.status = status;
    row.removable = (status != "unknown").then_some(true);
    row.shell_running = false;
    row.active_children = 0;
    row.tool = None;
}

fn rows_for_instance(instance_id: &str, sessions: &[Session]) -> Vec<OverlayRow> {
    let index: BTreeMap<_, _> = sessions
        .iter()
        .map(|session| (session.id.as_str(), session))
        .collect();
    let mut groups = BTreeMap::<&str, (OverlayRow, u64)>::new();
    for session in sessions {
        let shell_running = session.has_running_shell();
        let running = shell_running || matches!(session.status, "busy" | "running");
        if !running && session.status != "retry" {
            continue;
        }
        let Some(root) = root_of(session, &index) else {
            continue;
        };
        let (row, tool_updated_at) = groups.entry(&root.id).or_insert_with(|| {
            let (title, worktree) = root.overlay_labels();
            (
                OverlayRow {
                    instance_id: instance_id.into(),
                    session_id: root.id.clone(),
                    title,
                    worktree,
                    status: "retry",
                    shell_running: false,
                    active_children: 0,
                    tool: None,
                    removable: None,
                    execution_end: root.observed_execution_end.map(|(id, _)| id),
                },
                0,
            )
        });
        if running {
            row.status = "running";
        }
        row.shell_running |= shell_running;
        row.active_children += usize::from(root.id != session.id);
        if let Some((tool, updated_at)) = session.executing_tool()
            && (row.tool.is_none() || updated_at > *tool_updated_at)
        {
            row.tool = Some(tool.to_owned());
            *tool_updated_at = updated_at;
        }
    }
    groups.into_values().map(|(row, _)| row).collect()
}

fn root_of<'a>(mut row: &'a Session, index: &BTreeMap<&str, &'a Session>) -> Option<&'a Session> {
    let mut seen = BTreeSet::new();
    while let Some(parent) = row.parent_id.as_deref() {
        if !seen.insert(row.id.as_str()) {
            return None;
        }
        row = index.get(parent)?;
    }
    Some(row)
}
