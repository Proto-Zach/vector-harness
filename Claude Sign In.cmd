@echo off
setlocal
cd /d "%~dp0"
set ANTHROPIC_API_KEY=
set ANTHROPIC_AUTH_TOKEN=
set ANTHROPIC_BASE_URL=
set CLAUDE_CODE_OAUTH_TOKEN=
call ".\node_modules\.bin\claude.cmd" auth login
echo Return to Vector and click Refresh in Connections.
pause
