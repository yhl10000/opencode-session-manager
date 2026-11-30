use crate::monitor::{FrameReader, InstanceData, State, validated_url};
use serde_json::json;

#[test]
fn endpoint_validation_does_not_accept_credentials_or_non_loopback_hosts() {
    assert!(validated_url("http://127.0.0.1:4096").is_some());
    assert!(validated_url("http://[::1]:4096/").is_some());
    for rejected in [
        "http://name:secret@127.0.0.1:4096",
        "http://localhost:4096",
        "http://127.0.0.1:4096/api",
        "http://127.0.0.1:4096/?token=secret",
        "http://192.168.0.1:4096",
    ] {
        assert!(validated_url(rejected).is_none());
    }
}

#[test]
fn fragmented_sse_frames_are_parsed_and_keepalives_ignored() {
    let mut reader = FrameReader::default();
    assert!(
        reader
            .feed(b": heartbeat\r\n\r\nevent: session.status\r\nda")
            .is_empty()
    );
    let frames = reader.feed(b"ta: {\"type\":\"session.status\",\r\ndata: \"data\":{}}\r\n\r\n");
    assert_eq!(frames.len(), 1);
    assert_eq!(frames[0]["type"], "session.status");
    assert_eq!(frames[0]["data"], json!({}));
}

#[test]
fn snapshot_and_events_keep_execution_outcome_distinct_from_current_status() {
    let mut data = InstanceData::default();
    data.replace(
        vec![json!({"id":"ses_parent","location":{"directory":"C:\\work"},"outcome":"succeeded"})],
        &json!({"ses_parent":{"type":"running"}}),
    );
    assert_eq!(data.sessions["ses_parent"].status, "running");
    assert_eq!(
        data.sessions["ses_parent"].outcome.as_deref(),
        Some("succeeded")
    );
    data.apply(&json!({"type":"session.status","data":{"sessionID":"ses_parent","status":{"type":"retry","message":"private"}}}));
    assert_eq!(data.sessions["ses_parent"].status, "retry");
    assert!(!data.apply(&json!({"type":"session.future","data":{"sessionID":"ses_parent"}})));
    data.apply(&json!({"type":"session.created","data":{"sessionID":"ses_child","parentID":"ses_parent","location":{"directory":"C:\\work"}}}));
    assert_eq!(
        data.sessions["ses_child"].parent_id.as_deref(),
        Some("ses_parent")
    );
    assert!(!data.sessions["ses_child"].delegated);
    data.apply(&json!({"type":"session.execution.failed","data":{"sessionID":"ses_parent","error":"private"}}));
    assert_eq!(data.sessions["ses_parent"].status, "idle");
    assert_eq!(
        data.sessions["ses_parent"].outcome.as_deref(),
        Some("failed")
    );
    let stale = data.view(State::Disconnected, false);
    assert!(
        stale
            .iter()
            .all(|session| session.status == "unknown" && !session.can_open)
    );
    data.replace(
        vec![json!({"id":"ses_child","location":{"directory":"C:\\work"}})],
        &json!({}),
    );
    assert!(!data.sessions.contains_key("ses_parent"));
    assert_eq!(data.sessions["ses_child"].status, "idle");
    assert_eq!(data.sessions["ses_child"].outcome, None);
}

#[test]
fn consistency_snapshot_preserves_a_known_retry_while_active_then_expires_it() {
    let active = json!({"ses_retry":{"type":"running"}});
    let mut instance = InstanceData::default();
    instance.replace(vec![], &active);
    instance.apply(&json!({"type":"session.status","data":{"sessionID":"ses_retry","status":{"type":"retry"}}}));
    assert!(!instance.reconcile_active(&active));
    assert_eq!(instance.sessions["ses_retry"].status, "retry");
    assert!(instance.reconcile_active(&json!({})));
    assert_eq!(instance.sessions["ses_retry"].status, "idle");
    assert_eq!(instance.sessions["ses_retry"].outcome, None);
}
