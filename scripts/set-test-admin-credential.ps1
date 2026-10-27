$ErrorActionPreference = 'Stop'
# Windows Credential Manager only. No password is written to output or a file.
$null = [Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime]
$vault = New-Object Windows.Security.Credentials.PasswordVault
$first = Read-Host 'Independent BrightPath TEST ADMIN password (8+ characters; no composition requirements)' -AsSecureString
$second = Read-Host 'Confirm TEST ADMIN password' -AsSecureString
$firstPtr = [IntPtr]::Zero
$secondPtr = [IntPtr]::Zero
try {
  $firstPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($first)
  $secondPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($second)
  $password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($firstPtr)
  $confirmation = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($secondPtr)
  if ($password.Length -lt 8 -or $password -match '[\x00\r\n]' -or $password -cne $confirmation) { throw 'Password mismatch or unsafe password; nothing stored.' }
  $credential = New-Object Windows.Security.Credentials.PasswordCredential -ArgumentList 'BrightPath/Test/gglcsbjuctkumorhlqsw','TEST ADMIN',$password
  $vault.Add($credential)
  Write-Output 'TEST_ADMIN_CREDENTIAL_STORED: Windows Credential Manager, dedicated Test project only.'
} finally {
  if ($firstPtr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($firstPtr) }
  if ($secondPtr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secondPtr) }
  $password = $null
  $confirmation = $null
  $credential = $null
  $first.Dispose()
  $second.Dispose()
}
