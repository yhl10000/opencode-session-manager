use crate::monitor::{FrameReader, InstanceData, State, validated_url};
use serde_json::json;

#[test]
fn floating_completed_row_receives_title_when_metadata_arrives_late() {
    let mut data = InstanceData::default();
    data.replace(vec![], &json!({"ses_late":{"type":"running"}}));
    let mut cache = crate::active_overlay::OverlayCache::default();
    cache.reset(Some(1));
    cache.set_tracking(true);
    assert!(cache.update(1, "demo", State::Online, &data.view(State::Online, false)));
    assert!(
        data.apply(&json!({"type":"session.execution.succeeded","data":{"sessionID":"ses_late"}}))
    );
    assert!(cache.update(1, "demo", State::Online, &data.view(State::Online, false)));
    assert_eq!(json!(cache.snapshot())["rows"][0]["status"], "completed");
    assert!(data.apply(
        &json!({"type":"session.renamed","data":{"sessionID":"ses_late","title":"Late title"}})
    ));
    assert!(cache.update(1, "demo", State::Online, &data.view(State::Online, false)));
    let snapshot = json!(cache.snapshot());
    assert_eq!(snapshot["rows"][0]["title"], "Late title");
    assert_eq!(snapshot["rows"][0]["status"], "completed");
    assert_eq!(snapshot["rows"][0]["removable"], true);
}

#[test]
fn fetching_missing_details_does_not_overwrite_runtime_state() {
    let mut data = InstanceData::default();
    data.replace(vec![], &json!({"ses_late":{"type":"running"}}));
    assert_eq!(data.missing_session_details(), ["ses_late"]);
    assert!(
        data.apply(&json!({"type":"session.execution.succeeded","data":{"sessionID":"ses_late"}}))
    );
    assert!(!data.fill_session_details(
        "ses_late",
        &json!({"id":"ses_other","location":{"directory":"C:\\wrong"}})
    ));
    assert!(data.fill_session_details(
        "ses_late",
        &json!({"id":"ses_late","title":"Recovered title","location":{"directory":"C:\\demo"}})
    ));
    assert!(data.missing_session_details().is_empty());
    assert_eq!(data.sessions["ses_late"].status, "idle");
    assert_eq!(
        data.sessions["ses_late"]
            .observed_execution_end
            .map(|(_, state)| state),
        Some("completed")
    );
}

#[test]
fn floating_retains_ended_work_and_hides_dismiss_when_it_reactivates() {
    let mut data = InstanceData::default();
    data.replace(
        vec![json!({"id":"ses_job","title":"Synthetic job","outcome":"succeeded"})],
        &json!({}),
    );
    let mut cache = crate::active_overlay::OverlayCache::default();
    cache.reset(Some(4));
    cache.set_tracking(true);
    for (event, status, removable) in [
        ("session.execution.started", "running", false),
        ("session.execution.succeeded", "completed", true),
        ("session.execution.started", "running", false),
        ("session.idle", "stopped", true),
    ] {
        assert!(data.apply(&json!({"type":event,"data":{"sessionID":"ses_job"}})));
        assert!(cache.update(4, "demo", State::Online, &data.view(State::Online, false)));
        let snapshot = json!(cache.snapshot());
        assert_eq!(snapshot["rows"][0]["status"], status);
        assert_eq!(
            snapshot["rows"][0]["removable"].as_bool().unwrap_or(false),
            removable
        );
        if !removable {
            assert!(!cache.dismiss("demo", "ses_job"));
        }
    }
    assert!(cache.dismiss("demo", "ses_job"));
    assert_eq!(json!(cache.snapshot())["rows"], json!([]));
    assert!(
        data.apply(&json!({"type":"session.execution.started","data":{"sessionID":"ses_job"}}))
    );
    assert!(cache.update(4, "demo", State::Online, &data.view(State::Online, false)));
    assert_eq!(json!(cache.snapshot())["rows"][0]["status"], "running");
    assert!(cache.update(
        4,
        "demo",
        State::Disconnected,
        &data.view(State::Disconnected, false)
    ));
    let offline = json!(cache.snapshot());
    assert_eq!(offline["rows"][0]["status"], "unknown");
    assert!(!cache.dismiss("demo", "ses_job"));
}

#[test]
fn floating_snapshot_shows_only_the_current_tool_name_and_clears_it_after_the_call() {
    let mut data = InstanceData::default();
    data.replace(
        vec![
            json!({"id":"ses_parent"}),
            json!({"id":"ses_child","parentID":"ses_parent"}),
        ],
        &json!({}),
    );
    let mut cache = crate::active_overlay::OverlayCache::default();
    cache.reset(Some(3));
    assert!(
        data.apply(&json!({"type":"session.execution.started","data":{"sessionID":"ses_child"}}))
    );
    assert!(data.apply(&json!({"type":"session.tool.input.started","data":{"sessionID":"ses_child","id":"call_fixture","name":"execute"}})));
    assert!(cache.update(3, "demo", State::Online, &data.view(State::Online, false)));
    assert!(json!(cache.snapshot())["rows"][0]["tool"].is_null());
    assert!(data.apply(&json!({"type":"session.tool.called","data":{
        "sessionID":"ses_child","id":"call_fixture","input":{"command":"private fixture argument"}
    }})));
    assert!(cache.update(3, "demo", State::Online, &data.view(State::Online, false)));
    let running = json!(cache.snapshot());
    assert_eq!(running["rows"][0]["sessionId"], "ses_parent");
    assert_eq!(running["rows"][0]["tool"], "execute");
    assert!(!running.to_string().contains("private fixture argument"));
    assert!(data.apply(&json!({"type":"session.tool.success","data":{
        "sessionID":"ses_child","id":"call_fixture","content":[{"text":"private fixture output"}]
    }})));
    assert!(cache.update(3, "demo", State::Online, &data.view(State::Online, false)));
    let finished = json!(cache.snapshot());
    assert!(finished["rows"][0]["tool"].is_null());
    assert!(!finished.to_string().contains("private fixture output"));
}

#[test]
fn floating_preferences_survive_reopening_and_reject_invalid_appearance()
-> Result<(), Box<dyn std::error::Error>> {
    use crate::active_overlay_preferences::{Appearance, OverlayBounds, OverlayPreferences};
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("config").join("active-overlay.json");
    let preferences = OverlayPreferences::load(Some(path.clone()));
    assert_eq!(
        preferences.appearance()?,
        Appearance {
            opacity: 84,
            color: None,
            show_machine_name: true,
        }
    );
    let appearance = Appearance {
        opacity: 60,
        color: Some("#224466".into()),
        show_machine_name: true,
    };
    let bounds = OverlayBounds {
        x: -1450,
        y: 120,
        width: 470.0,
        height: 255.0,
        manual_size: true,
    };
    preferences.set_appearance(appearance.clone())?;
    preferences.remember(bounds)?;
    assert!(
        preferences
            .set_appearance(Appearance {
                opacity: 26,
                color: Some("red".into()),
                show_machine_name: true,
            })
            .is_err()
    );
    let reopened = OverlayPreferences::load(Some(path));
    assert_eq!(reopened.appearance()?, appearance);
    assert_eq!(reopened.bounds()?, Some(bounds));
    Ok(())
}

#[test]
fn floating_machine_name_defaults_on_and_survives_preference_migration()
-> Result<(), Box<dyn std::error::Error>> {
    use crate::active_overlay_preferences::{Appearance, OverlayPreferences};
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("config").join("active-overlay.json");
    std::fs::create_dir_all(path.parent().unwrap())?;
    std::fs::write(
        &path,
        r##"{"appearance":{"opacity":60,"color":"#224466"}}"##,
    )?;

    let preferences = OverlayPreferences::load(Some(path.clone()));
    let initial = serde_json::to_value(preferences.appearance()?)?;
    assert_eq!(initial["showMachineName"], true);
    assert_eq!(initial["opacity"], 60);
    assert_eq!(initial["color"], "#224466");

    let mut disabled = initial;
    disabled["showMachineName"] = json!(false);
    preferences.set_appearance(serde_json::from_value::<Appearance>(disabled)?)?;

    let reopened = OverlayPreferences::load(Some(path));
    assert_eq!(
        serde_json::to_value(reopened.appearance()?)?["showMachineName"],
        false
    );
    Ok(())
}

#[test]
fn floating_snapshot_includes_host_machine_name() {
    let expected = std::env::var("COMPUTERNAME").unwrap_or_default();
    let snapshot = json!(crate::active_overlay::OverlayCache::default().snapshot());

    assert_eq!(snapshot["machineName"], expected);
}

#[test]
fn floating_snapshot_rolls_up_active_children_without_leaking_shell_commands() {
    let mut data = InstanceData::default();
    data.replace(vec![
        json!({"id":"ses_root","title":"Active project","location":{"directory":"C:\\private\\demo"}}),
        json!({"id":"ses_sub","parentID":"ses_root"}),
        json!({"id":"ses_idle","title":"Idle project"}),
        json!({"id":"ses_orphan","parentID":"ses_missing"}),
    ], &json!({"ses_orphan":{"type":"running"}}));
    assert!(data.apply(
        &json!({"type":"session.shell.started","data":{"sessionID":"ses_sub","shell":{
            "id":"sh_preview","command":"private fixture command","status":"running"
        }}})
    ));
    let mut cache = crate::active_overlay::OverlayCache::default();
    cache.reset(Some(7));
    let online = data.view(State::Online, false);
    assert!(cache.update(7, "instance-a", State::Online, &online));
    let snapshot = json!(cache.snapshot());
    assert_eq!(
        snapshot["rows"],
        json!([{
            "instanceId":"instance-a","sessionId":"ses_root","title":"Active project","worktree":"demo",
            "status":"running","shellRunning":true,"activeChildren":1
        }])
    );
    assert_eq!(snapshot["onlineInstances"], 1);
    assert!(!snapshot.to_string().contains("private"));
    assert!(!cache.update(6, "old", State::Online, &online));
    assert!(cache.update(7, "instance-a", State::Disconnected, &online));
    let offline = json!(cache.snapshot());
    assert_eq!(offline["rows"], json!([]));
    assert_eq!(offline["unavailableInstances"], 1);
    assert!(offline["revision"].as_u64() > snapshot["revision"].as_u64());
}

#[cfg(feature = "desktop")]
#[test]
fn floating_resize_distinguishes_automatic_layout_from_user_size() {
    use crate::active_overlay_preferences::OverlayPreferences;
    use std::sync::atomic::Ordering;
    let preferences = OverlayPreferences::load(None);
    preferences.reset_runtime_size(false);
    preferences.expect_auto_size(350, 200);
    preferences.observe_resize(350, 201);
    assert!(!preferences.manual_resize.load(Ordering::Relaxed));
    preferences.observe_resize(490, 260);
    assert!(preferences.manual_resize.load(Ordering::Relaxed));
}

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

#[test]
fn linked_shell_events_track_one_command_without_including_output() {
    let mut data = InstanceData::default();
    data.replace(vec![json!({"id":"ses_other"})], &json!({}));
    assert!(data.apply(&json!({"type":"session.shell.started","data":{
        "sessionID":"ses_shell","shell":{"id":"sh_example","command":"echo synthetic","status":"running"}
    }})));
    let row = || json!(data.view(State::Online, false));
    assert_eq!(
        row()[1]["shells"][0],
        json!({
            "id":"sh_example","command":"echo synthetic","status":"running","exitCode":null
        })
    );
    assert!(row()[0]["shells"].is_null());
    let offline = json!(data.view(State::Disconnected, false));
    assert_eq!(offline[1]["shells"][0]["status"], "unknown");
    data.replace(vec![json!({"id":"ses_shell"})], &json!({}));
    assert_eq!(
        json!(data.view(State::Online, false))[0]["shells"][0]["status"],
        "unknown"
    );
    assert!(data.apply(&json!({"type":"session.shell.ended","data":{
        "sessionID":"ses_shell","shell":{"id":"sh_example","command":"echo synthetic","status":"exited","exit":7},
        "output":{"output":"private fixture output"}
    }})));
    let result = json!(data.view(State::Online, false));
    assert_eq!(
        result[0]["shells"],
        json!([
            {"id":"sh_example","command":"echo synthetic","status":"exited","exitCode":7}
        ])
    );
    assert!(!result.to_string().contains("private fixture output"));
}

#[test]
fn background_shell_marks_only_its_linked_session_as_running_until_exit() {
    let mut data = InstanceData::default();
    data.replace(
        vec![json!({"id":"ses_linked"}), json!({"id":"ses_other"})],
        &json!({}),
    );
    assert!(!data.apply(&json!({"type":"shell.created","data":{"info":{
        "id":"sh_unlinked","command":"echo synthetic","status":"running","metadata":{}
    }}})));
    assert!(data.apply(&json!({"type":"shell.created","data":{"info":{
        "id":"sh_linked","command":"echo synthetic","status":"running","metadata":{"sessionID":"ses_linked"}
    }}})));
    let online = json!(data.view(State::Online, false));
    assert_eq!(online[0]["status"], "running");
    assert_eq!(online[1]["status"], "idle");
    assert_eq!(
        json!(data.view(State::Disconnected, false))[0]["status"],
        "unknown"
    );
    assert!(data.apply(
        &json!({"type":"shell.exited","data":{"id":"sh_linked","status":"exited","exit":0}})
    ));
    let ended = json!(data.view(State::Online, false));
    assert_eq!(ended[0]["status"], "idle");
    assert_eq!(ended[0]["shells"][0]["exitCode"], 0);
}
