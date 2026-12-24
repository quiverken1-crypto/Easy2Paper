$ErrorActionPreference = "Stop"
Write-Host "=== Building Easy2Paper Core + CLI ===" -ForegroundColor Cyan
npm run build:core
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "=== Building Easy2Paper UI ===" -ForegroundColor Cyan
npm run build:ui
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "=== Building Portable Rust WebView2 Shell ===" -ForegroundColor Cyan
cargo build --release --manifest-path shell-rs/Cargo.toml
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Copy-Item -Force "shell-rs\target\release\Easy2Paper.exe" "Easy2Paper.exe"
Write-Host "Done! Launch Easy2Paper.exe or use .\e2p.cmd" -ForegroundColor Green
