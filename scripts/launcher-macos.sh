#!/bin/bash
# launcher-macos.sh
# Platform-specific launcher for the packaged Claude Workbench app on macOS.
# Uses 'open -a' to launch the .app bundle and forwards all arguments.

open -a "Claude Workbench" --args --cwd="$(pwd)" "$@"
