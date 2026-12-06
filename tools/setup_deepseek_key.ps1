$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$EnvPath = Join-Path $ProjectRoot ".env.local"
$SecureKey = Read-Host "Paste DeepSeek API key for local .env.local" -AsSecureString
$Bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($SecureKey)
try { $PlainKey = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($Bstr) }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($Bstr) }
if ([string]::IsNullOrWhiteSpace($PlainKey)) { throw "No API key provided." }
$Updates = [ordered]@{ DEEPSEEK_API_KEY=$PlainKey; DEEPSEEK_MODEL="deepseek-flash"; DEEPSEEK_BASE_URL="https://api.deepseek.com" }
$Lines = if (Test-Path -LiteralPath $EnvPath) { @(Get-Content -LiteralPath $EnvPath -Encoding UTF8) } else { @() }
$Seen = @{}
$Result = @($Lines | ForEach-Object {
  if ($_ -match '^\s*(DEEPSEEK_API_KEY|DEEPSEEK_MODEL|DEEPSEEK_BASE_URL)\s*=') {
    $Key = $Matches[1]; $Seen[$Key]=$true; "$Key=$($Updates[$Key])"
  } else { $_ }
})
foreach ($Key in $Updates.Keys) { if (-not $Seen[$Key]) { $Result += "$Key=$($Updates[$Key])" } }
$AtomicPath = Join-Path $ProjectRoot (".env.local." + [guid]::NewGuid().ToString("N") + ".tmp")
try {
  $Result | Set-Content -LiteralPath $AtomicPath -Encoding UTF8
  Move-Item -LiteralPath $AtomicPath -Destination $EnvPath -Force
} finally {
  if (Test-Path -LiteralPath $AtomicPath) { Remove-Item -LiteralPath $AtomicPath }
}
$PlainKey = $null
Write-Host "Updated AI fields; preserved other local configuration. Restart Research Daybook."
