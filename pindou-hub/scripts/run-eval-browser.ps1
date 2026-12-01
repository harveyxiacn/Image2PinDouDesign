# Build to a temp dir (does not touch web/dist or dist), then run eval-browser.mjs in real headless Edge; it starts/stops its own temp hub + browser.
# Usage: powershell scripts\run-eval-browser.ps1 [-Out path.json] [-Only keyword] [-Resume] [-SkipBuild]
param(
  [string]$Out = "$env:TEMP\pd-eval-browser.json",
  [string]$Only = "",
  [int]$TimeoutMs = 240000,
  [string]$Hd = "",
  [string]$Dump = "",
  [string]$Ocr = "",
  [switch]$Resume,
  [switch]$SkipBuild
)
Set-Location (Split-Path -Parent $PSScriptRoot)
$dist = Join-Path $env:TEMP "pd-eval-browser-dist"
if (-not $SkipBuild) {
  cmd /c "node node_modules/vite/bin/vite.js build --config web/vite.config.ts --outDir `"$dist`" --emptyOutDir > %TEMP%\pd-eval-browser-build.log 2>&1"
  if ($LASTEXITCODE -ne 0) { Get-Content "$env:TEMP\pd-eval-browser-build.log" -Tail 40; exit $LASTEXITCODE }
  "build ok"
}
$a = @("scripts/eval-browser.mjs", "--dist", $dist, "--out", $Out, "--timeout", "$TimeoutMs")
if ($Only) { $a += @("--only", $Only) }
if ($Hd) { $a += @("--hd", $Hd) }
if ($Dump) { $a += @("--dump-pixels", $Dump) }
if ($Ocr) { $a += @("--ocr", $Ocr) }
if ($Resume) { $a += "--resume" }
& node @a
exit $LASTEXITCODE
