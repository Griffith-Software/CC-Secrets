#!/bin/sh
# Starts a CC Secrets script with Node.js, for the hooks.
#
#   sh run-node.sh [--quiet] [--if-option NAME] script.js
#
# Uses the plugin's "Node.js path" option when it is set (Claude Code exports
# it as CLAUDE_PLUGIN_OPTION_NODE_PATH), otherwise the node on PATH. If neither
# works, it tells the user how to fix it instead of failing the session;
# --quiet skips that message (the per-message and per-command hooks use it, so
# the problem is reported once, at chat start).
#
# --if-option NAME runs the script only when the plugin option NAME is switched
# on (CLAUDE_PLUGIN_OPTION_<NAME> is true, 1, yes or on). Otherwise it stops
# here, before Node starts, so a switched-off hook costs next to nothing.

quiet=
while :; do
  case "$1" in
    --quiet)
      quiet=1
      shift
      ;;
    --if-option)
      eval "switch=\${CLAUDE_PLUGIN_OPTION_$2:-}"
      case "$switch" in
        true | TRUE | True | 1 | yes | on) ;;
        *) exit 0 ;;
      esac
      shift 2
      ;;
    *) break ;;
  esac
done

say() {
  # Hook output with a message for the user. Messages are fixed text, so
  # nothing needs escaping.
  [ -n "$quiet" ] || printf '{"systemMessage":"CC Secrets: %s"}\n' "$1"
  exit 0
}

node_bin=${CLAUDE_PLUGIN_OPTION_NODE_PATH:-}
if [ -n "$node_bin" ]; then
  # A folder is fine too: look for node inside it.
  if [ -d "$node_bin" ]; then
    for name in node.exe node; do
      if [ -f "$node_bin/$name" ]; then
        node_bin="$node_bin/$name"
        break
      fi
    done
  fi
  [ -f "$node_bin" ] || say "the plugin's Node.js path doesn't point to node, so secrets are not loaded. Fix it with: claude plugin configure cc-secrets@cc-secrets"
else
  node_bin=$(command -v node 2>/dev/null) || node_bin=
  [ -n "$node_bin" ] || say "Node.js wasn't found, so secrets are not loaded. Set the plugin's Node.js path (claude plugin configure cc-secrets@cc-secrets) or put node on PATH."
fi

exec "$node_bin" "$@"
