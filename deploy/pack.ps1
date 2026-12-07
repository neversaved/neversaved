# Packs NeverSaved into neversaved.tgz (on your Windows PC) ready to copy to the server.
# Run from anywhere:  powershell -ExecutionPolicy Bypass -File C:\Neversaved\deploy\pack.ps1
$root = Split-Path $PSScriptRoot -Parent
Push-Location $root
try {
  # Make sure shell scripts have Unix line endings, or bash on the server will fail.
  foreach ($f in Get-ChildItem deploy -File) {
    $t = [IO.File]::ReadAllText($f.FullName)
    if ($t.Contains("`r`n")) { [IO.File]::WriteAllText($f.FullName, $t.Replace("`r`n", "`n")) }
  }
  if (Test-Path neversaved.tgz) { Remove-Item neversaved.tgz }
  tar -czf neversaved.tgz --exclude=agent/node_modules --exclude=agent/data --exclude=agent/test server.js package.json package-lock.json public deploy agent
  Write-Output "Created $root\neversaved.tgz"
} finally { Pop-Location }
