# Scratch

- Use `scratch/<stage>/<topic>/` for a short check or exploratory question. Reuse the topic for the same question. Give every execution a fresh `runs/<run-id>/` with its own writable outputs, logs, and metadata.
- Follow the project compute policy. Use the approved persistent workspace on the execution host and share official inputs read-only.
- Report the command, scope, outcome, and evidence path. Keep scratch runs until the user requests cleanup. Promote reproducible evidence to `experiments/<stage>/<topic>/` when it warrants retention.
- Track this guide in Git and ignore generated scratch contents.
