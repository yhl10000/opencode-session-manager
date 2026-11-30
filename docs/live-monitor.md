# Live Monitor / 实时监控

Open **Live Monitor** in the top navigation. A running, locally registered OpenCode V2 shared service is picked up automatically when its registration matches the running service. Several TUI windows can share the same service; an instance in the monitor means a server, not a window. The monitor never starts, stops, or restarts OpenCode for you.

在顶部打开 **实时监视**。已运行且可验证的 V2 共享服务会自动接入；多个 TUI 窗口可能只对应一个服务。独立实例需添加本机地址；没有可连接端点的实例无法监控。

## Add a second local instance

For a service you already run, enter its loopback origin (e.g. `http://127.0.0.1:4096`) and its OpenCode server password if required. The monitor accepts up to 16 manually registered endpoints. The endpoint must use HTTP, a literal loopback address and an explicit port, with no path beyond `/`, query, fragment or credentials in the URL. Only the URL is saved. The monitor stops watching when you leave the tab; re-enter any manual password on return. Do not bind the test service to a public interface.

To test two independent instances, use two separate temporary home/data/state directories and databases, each with its own `OPENCODE_DB` and `OPENCODE_PASSWORD`. In each sandbox run `opencode serve --hostname 127.0.0.1 --port 0`. Add both printed origins and their passwords to Live Monitor. Stop and restart only one of these test services (use the same port for the restart); that instance should go offline and recover without changing the other. The repository's [V2 smoke script](../scripts/v2-native-smoke.ps1) shows the required Windows sandbox environment. Never stop the shared service just to test reconnection.

## What the status means

- **Busy / Retry / Idle** are runtime states, not conclusions about whether your requested work is done. A snapshot can report **Running** without distinguishing Busy from Retry until the next status event. **Unknown** includes stale observations on disconnected endpoints.
- **Succeeded / Failed / Interrupted** describe the last reported execution, independently of its current status. Disappearing from the active list does not mean success.
- Parent IDs show linked child sessions, not proof of agent delegation. A working directory is shown when a matching saved worktree is not available. Tool names and activity reflect what this monitor observed; tool input/output, prompt text, and raw errors are not displayed.
- **Open in OpenCode** is available for sessions on the verified shared local service. A manually added service is not assumed to be the native launcher target; copy its Session ID instead.

## API and limits

The monitor uses `GET /api/info`, paginated `GET /api/session`, `GET /api/session/active`, `GET /api/event` (SSE), and scoped reads for active session metadata and known worktrees. It reopens each stream independently, fetches a fresh snapshot after disconnect, and periodically checks active status. V2 events during a disconnect are not replayed. Each endpoint shows up to 2,500 recent historical sessions plus active sessions. An older active session may have only an ID if its metadata cannot be loaded; use the Sessions tab to browse older local history.

The native contract was checked on V2.4.2. Older V2 versions may lack required capabilities; V1 still works in the existing catalog but is not monitored live. Automatic discovery depends on the local V2 registration format; use manual registration if it does not work. The monitor only connects to loopback services and does not read or write OpenCode's database; the existing history and editing workflows are separate from it.
