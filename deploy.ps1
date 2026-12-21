#Requires -Version 5.1
$ErrorActionPreference = 'Stop'

function Invoke-DeployGit {
    & git @args
    if ($LASTEXITCODE -ne 0) { throw "Falló git $($args[0]). Se detuvo el despliegue." }
}

$mutex = [System.Threading.Mutex]::new($false, 'develsoft-backend-msi-deploy')
$locked = $false
Push-Location -LiteralPath $PSScriptRoot
try {
    try {
        $locked = $mutex.WaitOne(0)
    } catch [System.Threading.AbandonedMutexException] {
        $locked = $true
    }
    if (-not $locked) { throw 'Ya hay un despliegue de Develsoft en curso.' }
    if (-not (Test-Path -LiteralPath '.env' -PathType Leaf)) { throw 'Falta el .env del servidor.' }
    if ((Invoke-DeployGit branch --show-current) -ne 'main') {
        throw 'Ejecuta el despliegue desde main. Revisa git status antes de cambiar de rama.'
    }
    if (Invoke-DeployGit status --porcelain) {
        throw 'Hay cambios locales. Revísalos con git status antes de desplegar.'
    }

    Write-Host 'Actualizando main desde GitHub...'
    Invoke-DeployGit fetch origin
    & git merge-base --is-ancestor HEAD origin/main
    if ($LASTEXITCODE -ne 0) {
        throw 'La rama local tiene commits fuera de origin/main. Revisa el historial antes de desplegar.'
    }
    Invoke-DeployGit merge --ff-only origin/main
    Invoke-DeployGit log -1 --oneline

    # Cargar la versión recién descargada del procedimiento de despliegue.
    & (Join-Path $PSScriptRoot 'scripts/deploy-msi.ps1')
} finally {
    Pop-Location
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
