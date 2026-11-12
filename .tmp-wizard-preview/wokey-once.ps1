param(
  [Parameter(Mandatory=$true)][string]$PromptFile,
  [Parameter(Mandatory=$true)][string]$RawOut
)
$ErrorActionPreference = 'Stop'
$endpoint = 'https://api.wokey.ai/v1/images/generations'
$model = 'gpt-image-2.6'
$keyFile = 'C:\Users\Patri\AppData\Local\ClawClash\imagegen\wokey-key.dpapi'
$secure = $null
$bstr = [IntPtr]::Zero
$token = $null
try {
  if (-not (Test-Path -LiteralPath $keyFile)) { throw 'KEY_MISSING' }
  $secure = ConvertTo-SecureString -String (Get-Content -LiteralPath $keyFile -Raw)
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  $prompt = (Get-Content -LiteralPath $PromptFile -Raw).Trim()
  $body = @{ model=$model; prompt=$prompt; n=1; size='1024x1024'; quality='auto'; output_format='png' } | ConvertTo-Json -Compress
  $headers = @{ Authorization = ('Bearer ' + $token) }
  $resp = Invoke-RestMethod -Uri $endpoint -Method Post -Headers $headers -ContentType 'application/json' -Body $body -TimeoutSec 600
  if ($null -eq $resp.data -or $resp.data.Count -lt 1) { throw 'RESPONSE_SHAPE' }
  $item = $resp.data[0]
  [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($RawOut)) | Out-Null
  if ($item.b64_json) {
    [IO.File]::WriteAllBytes($RawOut, [Convert]::FromBase64String([string]$item.b64_json))
  } elseif ($item.url) {
    Invoke-WebRequest -Uri ([string]$item.url) -OutFile $RawOut -TimeoutSec 600
  } else { throw 'IMAGE_PAYLOAD_MISSING' }
  $size = (Get-Item -LiteralPath $RawOut).Length
  if ($size -le 8) { throw 'IMAGE_EMPTY' }
  [pscustomobject]@{ success=$true; httpStatus=200; bytes=$size; model=$model; endpoint=$endpoint } | ConvertTo-Json -Compress
}
catch {
  [pscustomobject]@{ success=$false; httpStatus=0; errorCode=$_.Exception.GetType().Name } | ConvertTo-Json -Compress
  exit 2
}
finally {
  if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
  if ($null -ne $secure) { $secure.Dispose() }
  $token = $null
}
