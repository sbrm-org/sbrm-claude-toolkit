#!/usr/bin/env bash
# SBRM toolkit: makes Claude Code ASK the person before the Teams tabs tool changes anything.
#
# A PreToolUse hook on Bash and PowerShell. A command that runs teams-tabs with a write verb (install-app,
# update-app, add-tab, rename-tab, remove-tab) is answered with Claude Code's "ask", in every permission mode that asks.
# Everything else (the read verbs, every unrelated command) passes untouched: the hook prints nothing.
# Nothing newer than bash 3.2, which is what a Mac runs (no case-changing expansion).
# Bash builtins only, no node and no helper processes, so it runs fast before every command and cannot fail
# to start for want of node.

INPUT=""
while IFS= read -r -d '' CHUNK; do INPUT+="$CHUNK"; done
INPUT+="$CHUNK"

shopt -s nocasematch
# The hook reads the command as JSON text: a quote arrives as \", a new line as \n, a tab as \t. Between the script
# and the verb allow any run of spaces, quotes, backslashes, backticks (PowerShell's line continuation) and those.
Q="'"
GAP='([[:space:]\\"`'"$Q"']|\\[nrt])+'
RX='teams-tabs(\.js)?'"$GAP"'(install-app|update-app|add-tab|rename-tab|remove-tab)([[:space:]\\"`'"$Q"']|$)'
if [[ "$INPUT" =~ $RX ]]; then
  VERB="${BASH_REMATCH[3]}"
  printf '%s' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"Teams tabs: this '"$VERB"' changes a Teams channel. Approve only if it matches what you asked for."}}'
fi
exit 0
