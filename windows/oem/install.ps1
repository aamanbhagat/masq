# Unattended Masq setup executed automatically by dockur/windows at the end of Windows 11 installation.
# Logs to C:\OEM\install.log. Always keeps going safely so Windows login is never blocked.
$ErrorActionPreference = "Stop"

$OemDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $OemDir) { $OemDir = "C:\OEM" }

function Write-Log([string]$Message) {
    $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Write-Output "[$ts] $Message"
}

function Find-MasqExe {
    $candidates = @(
        (Join-Path $env:LOCALAPPDATA "Masq\Masq.exe"),
        (Join-Path $env:ProgramFiles "Masq\Masq.exe"),
        (Join-Path ${env:ProgramFiles(x86)} "Masq\Masq.exe")
    )
    foreach ($c in $candidates) {
        if ($c -and (Test-Path $c)) { return $c }
    }
    $found = Get-ChildItem -Path "C:\Users" -Filter "Masq.exe" -Recurse -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -like "*\AppData\Local\Masq\Masq.exe" } |
        Select-Object -First 1
    if ($found) { return $found.FullName }
    return $null
}

function Ensure-WebView2 {
    $keys = @(
        "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
        "HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
        "HKCU:\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
    )
    foreach ($k in $keys) {
        if (Test-Path $k) {
            $pv = (Get-ItemProperty -Path $k -ErrorAction SilentlyContinue).pv
            if ($pv -and $pv -ne "0.0.0.0") {
                Write-Log "WebView2 Runtime already installed ($pv)."
                return
            }
        }
    }

    Write-Log "WebView2 Runtime missing; downloading Evergreen Bootstrapper..."
    $wvInstaller = Join-Path $env:TEMP "MicrosoftEdgeWebview2Setup.exe"
    try {
        Invoke-WebRequest -Uri "https://go.microsoft.com/fwlink/p/?LinkId=2124703" -OutFile $wvInstaller -UseBasicParsing
        $p = Start-Process -FilePath $wvInstaller -ArgumentList "/silent", "/install" -Wait -PassThru
        Write-Log "WebView2 installer exited with code $($p.ExitCode)."
    } catch {
        Write-Log "WARN: Failed to install WebView2 automatically: $($_.Exception.Message)"
    } finally {
        Remove-Item -Path $wvInstaller -ErrorAction SilentlyContinue
    }
}

function Resolve-Installer {
    # 1. Local installer placed in windows/oem/ before booting the VM.
    $directExe = Join-Path $OemDir "masq-setup.exe"
    if (Test-Path $directExe) { return @{ Path = $directExe; Kind = "exe" } }

    $anyExe = Get-ChildItem -Path $OemDir -Filter "Masq*setup*.exe" -File -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($anyExe) { return @{ Path = $anyExe.FullName; Kind = "exe" } }

    $directMsi = Join-Path $OemDir "masq-setup.msi"
    if (Test-Path $directMsi) { return @{ Path = $directMsi; Kind = "msi" } }

    $anyMsi = Get-ChildItem -Path $OemDir -Filter "Masq*.msi" -File -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($anyMsi) { return @{ Path = $anyMsi.FullName; Kind = "msi" } }

    # 2. Optional explicit URL in C:\OEM\installer-url.txt.
    $urlFile = Join-Path $OemDir "installer-url.txt"
    $downloadUrl = $null
    if (Test-Path $urlFile) {
        $candidate = (Get-Content -Path $urlFile -Raw).Trim()
        if ($candidate) { $downloadUrl = $candidate }
    }

    # 3. Fallback: latest published GitHub release manifest (if published).
    if (-not $downloadUrl) {
        try {
            Write-Log "No local installer in $OemDir; checking GitHub Releases latest.json..."
            $manifest = Invoke-RestMethod -Uri "https://github.com/aamanbhagat/masq/releases/latest/download/latest.json" -UseBasicParsing -TimeoutSec 20
            $winUrl = $manifest.platforms."windows-x86_64".url
            if ($winUrl) { $downloadUrl = [string]$winUrl }
        } catch {
            Write-Log "WARN: Could not read latest GitHub release manifest: $($_.Exception.Message)"
        }
    }

    if (-not $downloadUrl) {
        return $null
    }

    $isMsi = $downloadUrl -match '\.msi(\?|$)'
    $ext = if ($isMsi) { ".msi" } else { ".exe" }
    $dest = Join-Path $env:TEMP "masq-setup$ext"
    Write-Log "Downloading Masq installer from $downloadUrl ..."
    Invoke-WebRequest -Uri $downloadUrl -OutFile $dest -UseBasicParsing -TimeoutSec 300
    return @{ Path = $dest; Kind = $(if ($isMsi) { "msi" } else { "exe" }) }
}

function Set-MasqShortcuts([string]$ExePath) {
    $wsh = New-Object -ComObject WScript.Shell
    $workDir = Split-Path -Parent $ExePath

    $startupDir = [Environment]::GetFolderPath("CommonStartup")
    $desktopDir = [Environment]::GetFolderPath("CommonDesktopDirectory")

    foreach ($dir in @($startupDir, $desktopDir)) {
        if (-not $dir -or -not (Test-Path $dir)) { continue }
        $lnkPath = Join-Path $dir "Masq.lnk"
        $sc = $wsh.CreateShortcut($lnkPath)
        $sc.TargetPath = $ExePath
        $sc.WorkingDirectory = $workDir
        $sc.Description = "Masq Browser Profile Manager"
        $sc.Save()
        Write-Log "Created shortcut: $lnkPath"
    }
}

try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Write-Log "=== Masq unattended setup starting (user: $env:USERNAME) ==="

    Ensure-WebView2

    $masqExe = Find-MasqExe
    if (-not $masqExe) {
        $installer = Resolve-Installer
        if (-not $installer) {
            Write-Log "ERROR: No Masq Windows installer found in $OemDir and no published release URL available."
            Write-Log "Place Masq_<version>_x64-setup.exe into windows/oem/ on the host (or pass --installer / --url to scripts/start-windows.sh)."
            exit 1
        }

        Write-Log "Installing Masq from $($installer.Path) ($($installer.Kind))..."
        if ($installer.Kind -eq "msi") {
            $proc = Start-Process -FilePath "msiexec.exe" -ArgumentList "/i", "`"$($installer.Path)`"", "/qn", "/norestart" -Wait -PassThru
        } else {
            # Tauri NSIS installer supports /S for silent current-user installation.
            $proc = Start-Process -FilePath $installer.Path -ArgumentList "/S" -Wait -PassThru
        }
        Write-Log "Installer exited with code $($proc.ExitCode)."
        Start-Sleep -Seconds 3
        $masqExe = Find-MasqExe
    } else {
        Write-Log "Masq is already installed at $masqExe."
    }

    if (-not $masqExe) {
        Write-Log "ERROR: Installation finished, but Masq.exe could not be found."
        exit 1
    }

    Write-Log "Found Masq executable: $masqExe"
    Set-MasqShortcuts -ExePath $masqExe

    # Launch Masq right away if it isn't already running.
    if (-not (Get-Process -Name "Masq" -ErrorAction SilentlyContinue)) {
        Write-Log "Launching Masq..."
        Start-Process -FilePath $masqExe -WorkingDirectory (Split-Path -Parent $masqExe)
    } else {
        Write-Log "Masq is already running."
    }

    Write-Log "=== Masq unattended setup complete ==="
} catch {
    Write-Log "ERROR: $($_.Exception.Message)"
    exit 1
}
