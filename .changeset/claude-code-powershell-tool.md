---
"@gendigital/sage-claude-code": patch
---

Guard Claude Code's `PowerShell` tool. Commands run through it previously bypassed Sage entirely, because the hook matcher and handler only covered `Bash`. They now get the same command, URL, package, AMSI and output checks as `Bash`, and appear in the audit log as `Bash`.
