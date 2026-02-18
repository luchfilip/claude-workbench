#!/bin/bash
# launcher-linux.sh
# Platform-specific launcher for the packaged Claude Workbench app on Linux.
# Invokes the installed binary directly and forwards all arguments.

claude-workbench --cwd="$(pwd)" "$@"
