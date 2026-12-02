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
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OverlaySnapshot {
    revision: u64,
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

#[derive(Default)]
pub(crate) struct OverlayCache {
    generation: Option<u32>,
    revision: u64,
    instances: BTreeMap<String, OverlayInstance>,
}

impl OverlayCache {
    pub fn reset(&mut self, generation: Option<u32>) {
        self.generation = generation;
        self.instances.clear();
        self.revision += 1;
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
        let instance = OverlayInstance { state, rows };
        if self.instances.get(instance_id) == Some(&instance) {
            return false;
        }
        self.instances.insert(instance_id.to_owned(), instance);
        self.revision += 1;
        true
    }

    pub fn snapshot(&self) -> OverlaySnapshot {
        let mut result = OverlaySnapshot {
            revision: self.revision,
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
        result
    }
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
