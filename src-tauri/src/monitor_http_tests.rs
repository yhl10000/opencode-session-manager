use super::{Endpoint, Update, UpdateSink, watch};
use reqwest::{Client, Url};
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Write},
    net::{TcpListener, TcpStream},
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    thread,
    time::Duration,
};
use tauri::ipc::{Channel, InvokeResponseBody};

fn mock_server(reconnect: bool) -> std::io::Result<Url> {
    let server = TcpListener::bind("127.0.0.1:0")?;
    let address = server.local_addr()?;
    let connections = Arc::new(AtomicUsize::new(0));
    thread::spawn(move || {
        for socket in server
            .incoming()
            .take(6 + usize::from(reconnect) * 4)
            .flatten()
        {
            let connections = connections.clone();
            thread::spawn(move || {
                let _ = respond(socket, reconnect, &connections);
            });
        }
    });
    Url::parse(&format!("http://{address}")).map_err(std::io::Error::other)
}

fn respond(mut socket: TcpStream, reconnect: bool, streams: &AtomicUsize) -> std::io::Result<()> {
    socket.set_read_timeout(Some(Duration::from_secs(8)))?;
    let mut reader = BufReader::new(&socket);
    let mut request = String::new();
    reader.read_line(&mut request)?;
    let path = request.split_whitespace().nth(1).unwrap_or_default();
    let mut authorized = false;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 || line.trim().is_empty() {
            break;
        }
        authorized |= line.trim() == "authorization: Basic b3BlbmNvZGU6ZHVtbXk=";
    }
    if !authorized {
        return write!(
            socket,
            "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n"
        );
    }
    if path.starts_with("/api/event?") {
        let first = streams.fetch_add(1, Ordering::SeqCst) == 0;
        write!(
            socket,
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {{\"type\":\"server.connected\",\"data\":{{}}}}\n\n"
        )?;
        if reconnect && first {
            write!(
                socket,
                "event: session.status\ndata: {{\"type\":\"session.status\",\"data\":{{\"sessionID\":\"ses_common\",\"status\":{{\"type\":\"retry\",\"message\":\"private fixture\"}}}}}}\n\n"
            )?;
            thread::sleep(Duration::from_millis(650));
        } else if !reconnect && first {
            thread::sleep(Duration::from_millis(650));
            write!(
                socket,
                "event: shell.exited\ndata: {{\"type\":\"shell.exited\",\"data\":{{\"id\":\"sh_fixture\",\"status\":\"exited\",\"exit\":0}}}}\n\n"
            )?;
            thread::sleep(Duration::from_secs(6));
        } else {
            thread::sleep(Duration::from_secs(6));
        }
        return Ok(());
    }
    let active = reconnect && streams.load(Ordering::SeqCst) == 1;
    let body = if path == "/api/info" {
        json!({"version":"2.4.2","pid":42})
    } else if path.starts_with("/api/session?") {
        let tags = if reconnect { "left" } else { "right" };
        json!({"data":[{"id":"ses_common","title":tags,"location":{"directory":"C:\\work"}},
          {"id":"ses_common","title":tags,"location":{"directory":"C:\\work"}}],"cursor":{"next":null}})
    } else if path == "/api/session/active" {
        json!({"data":if active { json!({"ses_common":{"type":"running"}}) } else { json!({}) }})
    } else if path == "/api/shell?location%5Bdirectory%5D=C%3A%5Cwork" {
        json!({"data":if reconnect {json!([])} else {json!([{"id":"sh_fixture","command":"echo synthetic","status":"running","metadata":{"sessionID":"ses_common"}}])}})
    } else {
        return write!(socket, "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
    }.to_string();
    write!(
        socket,
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

#[tokio::test]
async fn two_endpoints_keep_independent_status_and_recover_with_a_fresh_snapshot()
-> Result<(), Box<dyn std::error::Error>> {
    let left = mock_server(true)?;
    let right = mock_server(false)?;
    let client = Client::builder().no_proxy().build()?;
    let (send, mut receive) = tokio::sync::mpsc::unbounded_channel::<Value>();
    let sink = Channel::<Update>::new(move |message| {
        if let InvokeResponseBody::Json(body) = message {
            assert!(!body.contains("private fixture") && !body.contains("dummy"));
            if let Ok(value) = serde_json::from_str(&body) {
                let _ = send.send(value);
            }
        }
        Ok(())
    });
    let sink: UpdateSink = Arc::new(move |update| sink.send(update).is_ok());
    let mut workers = tokio::task::JoinSet::new();
    for url in [left.clone(), right.clone()] {
        workers.spawn(watch(
            client.clone(),
            Endpoint {
                url,
                password: Some("dummy".into()),
                registered_pid: None,
            },
            sink.clone(),
        ));
    }
    tokio::time::timeout(Duration::from_secs(5), async {
        let mut saw_retry = false;
        let mut saw_stale = false;
        let mut saw_recovered = false;
        let mut saw_other_running_shell = false;
        let mut saw_other_exited_shell = false;
        while let Some(value) = receive.recv().await {
            if let Some(rows) = value["sessions"].as_array().filter(|rows| !rows.is_empty()) {
                assert_eq!(rows.len(), 1);
                let state = value["instance"]["state"].as_str();
                let phase = rows[0]["status"].as_str();
                let instance = value["instance"]["id"].as_str();
                if instance == Some(left.as_str().trim_end_matches('/')) {
                    assert_eq!(rows[0]["title"], "left");
                    match (state, phase) {
                        (Some("online"), Some("retry")) => saw_retry = true,
                        (Some("disconnected"), Some("unknown")) => saw_stale = true,
                        (Some("online"), Some("idle")) if saw_stale => saw_recovered = true,
                        _ => (),
                    }
                } else if instance == Some(right.as_str().trim_end_matches('/')) {
                    assert_eq!(rows[0]["title"], "right");
                    match (state, phase) {
                        (Some("online"), Some("running")) => {
                            assert_eq!(rows[0]["shells"][0]["id"], "sh_fixture");
                            saw_other_running_shell = true;
                        }
                        (Some("online"), Some("idle")) if saw_other_running_shell => {
                            assert_eq!(rows[0]["shells"][0]["exitCode"], 0);
                            saw_other_exited_shell = true;
                        }
                        _ => (),
                    }
                }
            }
            if saw_retry && saw_stale && saw_recovered && saw_other_exited_shell {
                break;
            }
        }
        assert!(saw_retry && saw_stale && saw_recovered && saw_other_exited_shell);
    })
    .await?;
    workers.shutdown().await;
    Ok(())
}
