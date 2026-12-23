$ErrorActionPreference = 'Stop'

$rootWin = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$drive = $rootWin.Substring(0, 1).ToLowerInvariant()
$rest = $rootWin.Substring(2) -replace '\\', '/'
$rootWsl = "/mnt/$drive$rest"

# Ensure build-wasm.sh has LF line endings before executing in WSL2
$shPath = Join-Path $PSScriptRoot 'build-wasm.sh'
$raw = [System.IO.File]::ReadAllText($shPath)
if ($raw.Contains("`r`n")) {
    [System.IO.File]::WriteAllText($shPath, ($raw -replace "`r`n", "`n"))
}

wsl -d Ubuntu-24.04 bash -lc "bash '$rootWsl/scripts/build-wasm.sh'"
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}
