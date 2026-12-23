# Conversation Preview Design

## Goal

Make the selected session's right-side preview read like a conversation, rather than a dump of OpenCode's internal message/event records.

## Evidence from the two reviewed sessions

The current V2 implementation selects the newest 40 `session_message` rows before checking whether each row contains readable text. The UI then renders every row and substitutes “No text content” / “无文本内容” when its text is empty.

- `ses_dd4fff690ffeiOhgH45VGOvIV7`: among the newest 40 records, 30 have no preview text (27 assistant/tool events and 3 idle records). A system tool-catalog notice is also included as a large text block.
- `ses_e276b3e0affevqa4iT176i3P89`: among the newest 40 records, 24 have no preview text. Two synthetic shell-result messages contain about 51K characters each; the preview currently shows up to 4K characters of each, consuming space meant for the conversation.

The problem is presentation only. The session database and original messages remain untouched.

## Behavior

- Show only non-empty plain-text `user` and `assistant` messages.
- Exclude `synthetic`, `system`, `idle`, tool-only assistant events, and any other records without readable conversation text.
- Select the latest 40 eligible messages, then render them in chronological order. Internal records must not consume the 40-message allowance.
- Keep the existing per-message and total character limits. The truncation notice should indicate omitted eligible conversation text/messages, not merely that the session has more internal records than the limit.
- Keep the preview read-only. Do not delete, rewrite, or hide content from OpenCode itself.
- Apply the same user/assistant filtering to both V1 and V2 database formats.

## Data flow and components

`src-tauri/src/preview.rs` will select readable conversation records and assemble their text under the existing budgets. `src-tauri/src/dto.rs` and the Tauri command boundary should change only if accurate eligible-message truncation needs one additional field. `src/components/DetailPanel.tsx` will render only messages returned by this contract and will no longer need a generic empty-message placeholder. Existing metadata, actions, and the OpenCode session remain unchanged.

## Validation

- Rust repository tests cover V2 fixtures containing idle rows, system and synthetic messages, assistant tool-only rows, and user/assistant text; only the text-bearing user/assistant rows appear, in order.
- A limit test verifies internal rows do not consume the 40 displayed-message slots and truncation reflects omitted eligible messages.
- V1 preview coverage verifies the same role/text contract remains intact.
- Frontend tests verify an empty message is not rendered as “No text content” and the preview shows only the returned conversation entries.
- Run focused tests first, then the full frontend and Rust checks as appropriate after the implementation settles.

## Trade-off

Automatic synthetic context and system/idle events will no longer appear in this compact preview. This is intentional: the pane is for reading the conversation, not auditing OpenCode's internal event stream. Those records remain in OpenCode and are not changed by this app.
