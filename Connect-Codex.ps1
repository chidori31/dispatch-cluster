$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$node = (Get-Command node.exe).Source
$bridge = Join-Path $PSScriptRoot 'mcp.mjs'
& $node (Join-Path $PSScriptRoot 'mcp-check.mjs')
if ($LASTEXITCODE -ne 0) { throw 'Start TITAN first and check local agents.' }
$list = (& codex mcp list | Out-String)
if ($LASTEXITCODE -ne 0) { throw 'Codex CLI unavailable.' }
if ($list -notmatch '(?m)^\s*dispatch-cluster\s') {
    $config = Join-Path $env:USERPROFILE '.codex\config.toml'
    if (Test-Path $config) { Copy-Item $config "$config.dispatch-$(Get-Date -Format yyyyMMdd-HHmmss).bak" }
    & codex mcp add dispatch-cluster -- $node $bridge
    if ($LASTEXITCODE -ne 0) { throw 'MCP registration failed.' }
} else { Write-Host 'dispatch-cluster already registered. Verify its path if moved.' }
Write-Host 'MCP registration complete. Restart the Codex app and start a new conversation.'
