# Agent HQ

A live office floor of your coding agents: who is working, who needs you, and what each one is on.
It works with plain **Claude Code** (via hooks) and with the **Herdr** desktop app. You can use either or both.

## Run it

Needs Node 18 or newer. No `npm install`.

```
node server.js
```

Open http://localhost:8270. It only accepts connections from this computer.

## Claude Code setup (no Herdr)

Add this to `~/.claude/settings.json` (on Windows: `C:\Users\<you>\.claude\settings.json`).
If the file already has a `"hooks"` section, merge these events into it.

```json
{
  "hooks": {
    "SessionStart":     [{ "hooks": [{ "type": "command", "command": "curl -s -m 2 -H \"Content-Type: application/json\" --data-binary @- http://127.0.0.1:8270/hook" }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "curl -s -m 2 -H \"Content-Type: application/json\" --data-binary @- http://127.0.0.1:8270/hook" }] }],
    "PreToolUse":       [{ "matcher": "*", "hooks": [{ "type": "command", "command": "curl -s -m 2 -H \"Content-Type: application/json\" --data-binary @- http://127.0.0.1:8270/hook" }] }],
    "Notification":     [{ "hooks": [{ "type": "command", "command": "curl -s -m 2 -H \"Content-Type: application/json\" --data-binary @- http://127.0.0.1:8270/hook" }] }],
    "Stop":             [{ "hooks": [{ "type": "command", "command": "curl -s -m 2 -H \"Content-Type: application/json\" --data-binary @- http://127.0.0.1:8270/hook" }] }],
    "SessionEnd":       [{ "hooks": [{ "type": "command", "command": "curl -s -m 2 -H \"Content-Type: application/json\" --data-binary @- http://127.0.0.1:8270/hook" }] }]
  }
}
```

Sessions you start after this get a desk. Each project folder is a room. Click a person to see their prompt, the tool they are running, and the conversation.

For Claude Code sessions the office is view only. Stop, Resume and messaging need Herdr, which can type into the terminal.
If the office isn't running, the hooks fail quietly and Claude Code carries on as normal.

## Subagents

When an agent starts subagents (the Agent / Task tool), they sit in a small dashed "team" office under its desk,
each with its type, its task and what it is doing right now. Click one to read its own conversation.
Finished subagents stay for 10 minutes. This needs no setup: they are read from the `subagents` folder
Claude Code keeps next to each session transcript.

## Running and finished

The **Running and finished** tab lists everyone working right now, subagents included, and a card for each agent
that finished since you last looked. Opening an agent marks it as read; if it works and finishes again, it comes back.
Read state is kept in your browser.

## Herdr

If `hc` (herdr-core) is installed, its agents show up automatically. You can open, stop, resume and message them from the drawer.
Don't add the hooks on a machine where your Claude sessions already run inside Herdr, or each one gets two desks.
