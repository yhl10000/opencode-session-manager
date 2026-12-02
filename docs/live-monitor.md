# Live Monitor / 实时监控

Open **Live Monitor** in the top navigation. A running, locally registered OpenCode V2 shared service is picked up automatically when its registration matches the running service. Several TUI windows can share the same service; an instance in the monitor means a server, not a window. The monitor never starts, stops, or restarts OpenCode for you.

在顶部打开 **实时监视**。已运行且可验证的 V2 共享服务会自动接入；多个 TUI 窗口可能只对应一个服务。独立实例需添加本机地址；没有可连接端点的实例无法监控。

Branches with running or retrying sessions expand by default. When nothing is running, the monitor opens the most recently used project and worktree so you can still see sessions. Opening an idle project also shows its most recent worktree without another click. Idle rows are loaded 20 at a time; active rows are not limited. Running and retrying rows are highlighted separately. Manual expand/collapse choices take precedence, and search can still reveal matching sessions inside collapsed branches.

有运行中或重试中会话时，默认展开活动路径；全部空闲时，默认展开最近使用的项目和工作树。手动打开空闲项目也会直接显示其最近工作树中的会话。空闲会话每次显示 20 条，活动会话不受此限制。运行和重试分别高亮；手动展开或折叠优先，搜索仍可显示折叠分支里的匹配会话。

Click a count card to filter the tree without clearing your search. **Running** keeps the parent paths and child branches of running sessions visible without adding context rows to the running count. **Total sessions** resets the filter; **Active instances** limits the tree to online or connecting services.

**Latest activity** orders the visible instances, projects, worktrees, and sibling session branches by their newest displayed activity without flattening the tree.

点击顶部数字卡可直接筛选，不会清空搜索。「运行中」保留运行会话的上级路径和子会话，方便查看上下文，计数仍只包含正在运行的会话。「会话总数」恢复全量，「活动实例」仅显示在线或正在连接的服务。

## Desktop overlay / 桌面浮窗

Use the **Desktop overlay** switch in the main navigation to show an always-on-top window. It starts off each time the app launches. Active child sessions contribute to their root's status and count, not separate rows. Once a session has appeared as active in the overlay, it stays listed after its work ends. **Remove** dismisses an ended row only in the overlay; it does not delete the session. If the session becomes active again, Remove disappears and the row returns to the active list. Disconnection does not imply completion. These rows are kept in memory, not across application restarts. The overlay shows the most recently observed running tool name in each branch, but never receives command text, arguments, output, or credential data. Drag it by the header, select a row to go to its session in Live Monitor, or close it with the top-right button. It shares the main app's monitor even while the main window is minimized or showing Sessions. The overlay draws its adjustable translucent background without a separate Acrylic backplate.

主导航栏的「桌面浮窗」开关每次启动默认关闭。子会话的活动汇总到主会话，不单独列行。已出现的会话结束工作后仍会保留；「移除」只清除浮窗这一行，不删除会话。会话重新运行时会回到活动列表并隐藏移除按钮。断线不等于完成，结束记录仅保存在本次运行的内存中。浮窗与主程序共用监控，切回「会话」页或最小化主窗口仍可使用。拖动标题栏可移动窗口，点会话回到实时监视，不会执行命令。

Use the gear beside the switch to change the background opacity and color, or return to the theme color. Drag the lower-right corner to resize. Appearance, position, and manual size are saved locally; if the saved monitor is unavailable, the window opens in the visible work area.

用开关旁的齿轮调整背景不透明度、颜色，或恢复跟随主题。拖动右下角可调整大小。外观、位置和手动调整的尺寸会保存；原显示器不可用时，窗口会回到当前可见区域。

## Add a second local instance

For a service you already run, enter its loopback origin (e.g. `http://127.0.0.1:4096`) and its OpenCode server password if required. The monitor accepts up to 16 manually registered endpoints. The endpoint must use HTTP, a literal loopback address and an explicit port, with no path beyond `/`, query, fragment or credentials in the URL. Only the URL is saved. Watching stops when both Live Monitor and the desktop overlay are closed; re-enter any manual password next time. Do not bind the test service to a public interface.

To test two independent instances, use two separate temporary home/data/state directories and databases, each with its own `OPENCODE_DB` and `OPENCODE_PASSWORD`. In each sandbox run `opencode serve --hostname 127.0.0.1 --port 0`. Add both printed origins and their passwords to Live Monitor. Stop and restart only one of these test services (use the same port for the restart); that instance should go offline and recover without changing the other. The repository's [V2 smoke script](../scripts/v2-native-smoke.ps1) shows the required Windows sandbox environment. Never stop the shared service just to test reconnection.

## What the status means

- **Busy / Retry / Idle** are runtime states, not conclusions about whether your requested work is done. A snapshot can report **Running** without distinguishing Busy from Retry until the next status event. **Unknown** includes stale observations on disconnected endpoints.
- **Succeeded / Failed / Interrupted** describe the last reported execution, independently of its current status. Disappearing from the active list does not mean success.
- Parent IDs show linked child sessions, not proof of agent delegation. A working directory is shown when a matching saved worktree is not available. Tool names and activity reflect what this monitor observed; tool input/output, prompt text, and raw errors are not displayed.
- **Open in OpenCode** is available for sessions on the verified shared local service. A manually added service is not assumed to be the native launcher target; copy its Session ID instead.
- **Shell** in the session details shows up to 12 observed commands (abbreviated if long), their state, and exit code when available. Linked background Shell commands also count as Running when the agent would otherwise be Idle or Unknown. On connection, the monitor looks for already-running Shell commands in up to 16 recently used locations and accepts only records with an explicit Session ID. It does not retrieve command output, attach to a terminal, or restore unobserved Shell history. Command arguments may contain sensitive data; check screenshots before sharing them.

## API and limits

The monitor uses `GET /api/info`, paginated `GET /api/session`, `GET /api/session/active`, `GET /api/event` (SSE), and scoped reads for active session metadata and known worktrees. It reopens each stream independently, fetches a fresh snapshot after disconnect, and periodically checks active status. V2 events during a disconnect are not replayed. Each endpoint shows up to 2,500 recent historical sessions plus active sessions. An older active session may have only an ID if its metadata cannot be loaded; use the Sessions tab to browse older local history.

The native contract was checked on V2.4.2. Older V2 versions may lack required capabilities; V1 still works in the existing catalog but is not monitored live. Automatic discovery depends on the local V2 registration format; use manual registration if it does not work. The monitor only connects to loopback services and does not read or write OpenCode's database; the existing history and editing workflows are separate from it.
