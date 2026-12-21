#Requires -Version 5.1
# Invocado desde deploy.ps1 con la raíz del repositorio como directorio actual.
$ErrorActionPreference = 'Stop'

# El directorio de la MSI se llama backend. El proyecto de órdenes tiene otro nombre.
$msiProject = 'develsoft-orders-prod'

function Invoke-DevelsoftCompose {
    & docker compose --project-name $msiProject --env-file .env -f compose.yaml -f compose.msi.yaml --profile https @args
    if ($LASTEXITCODE -ne 0) {
        throw "Falló Docker Compose ($($args[0]), código $LASTEXITCODE)."
    }
}

function Backup-DevelsoftOrders {
    $name = 'orders-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '.dump'
    $file = Join-Path 'backups' $name
    New-Item -ItemType Directory -Force -Path 'backups' | Out-Null
    # Nunca redirigir el volcado binario por la consola de Windows PowerShell.
    try {
        $dump = 'umask 077; export PGUSER=$POSTGRES_USER PGDATABASE=$POSTGRES_DB; pg_dump -Fc -f /tmp/{0}; pg_restore -f /dev/null /tmp/{0}; sha256sum /tmp/{0}' -f $name
        $checksum = Invoke-DevelsoftCompose exec -T postgres sh -ec $dump
        Invoke-DevelsoftCompose cp "postgres:/tmp/$name" "$file.part"
        $local = Get-FileHash -Algorithm SHA256 -LiteralPath "$file.part"
        if ($local.Hash -ne ($checksum -split '\s+')[0]) { throw 'La copia del respaldo no coincide con el original.' }
        Move-Item -LiteralPath "$file.part" -Destination $file
        Write-Host "Respaldo verificado: $file"
    } finally {
        Invoke-DevelsoftCompose exec -T postgres rm -f "/tmp/$name"
    }
}

Write-Host "Validando PostgreSQL y el certificado de la MSI en $msiProject..."
Invoke-DevelsoftCompose config --quiet
$postgresIds = @(Invoke-DevelsoftCompose ps --all --quiet postgres)
if ($postgresIds.Count -ne 1) {
    & docker compose ls --all | Out-Host
    throw "Se esperaba un único contenedor postgres en $msiProject. Revisa docker compose -p $msiProject ps -a. No se creará otra base."
}
if (-not (Invoke-DevelsoftCompose ps --quiet postgres)) {
    Write-Host 'Iniciando el contenedor existente de PostgreSQL...'
    Invoke-DevelsoftCompose start --wait --wait-timeout 120 postgres
}
Invoke-DevelsoftCompose exec -T postgres sh -ec 'export PGUSER=$POSTGRES_USER PGDATABASE=$POSTGRES_DB; pg_isready'
Invoke-DevelsoftCompose run --rm -T --no-deps proxy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile

Write-Host 'Construyendo la imagen compartida por la API, el worker y las migraciones...'
Invoke-DevelsoftCompose build migrate
Backup-DevelsoftOrders

Write-Host 'Aplicando migraciones...'
$previous = @(Invoke-DevelsoftCompose ps -q api worker)
try {
    Invoke-DevelsoftCompose stop api worker
    Invoke-DevelsoftCompose run --rm -T --no-deps migrate
} catch {
    # Las migraciones se ejecutan en una transacción. Conservar los contenedores anteriores.
    Write-Warning 'Falló la preparación o la migración. Intentando reiniciar los servicios anteriores.'
    if ($previous.Count) {
        # Usar los IDs originales para no ejecutar de nuevo el servicio migrate.
        & docker start @previous
        if ($LASTEXITCODE -ne 0) { throw 'No se pudieron iniciar los contenedores anteriores. Revisa docker compose ps -a.' }
        $deadline = (Get-Date).AddSeconds(120)
        do {
            Start-Sleep -Seconds 2
            $states = @(& docker inspect --format '{{.State.Health.Status}}' @previous)
            if ($LASTEXITCODE -ne 0) { throw 'No se pudo comprobar la recuperación de los contenedores.' }
            if ($states.Count -eq $previous.Count -and (@($states -ne 'healthy')).Count -eq 0) {
                Write-Host 'Servicios anteriores recuperados. El despliegue sigue pendiente.'
                break
            }
            if ((Get-Date) -ge $deadline) { throw 'No se confirmó la recuperación. Revisa docker compose ps -a.' }
        } while ($true)
    }
    throw
}

Write-Host 'Iniciando y verificando los servicios...'
Invoke-DevelsoftCompose up -d --no-deps --force-recreate --wait --wait-timeout 180 api worker
Invoke-DevelsoftCompose up -d --no-deps --wait --wait-timeout 60 proxy
Invoke-DevelsoftCompose exec -T proxy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
Invoke-DevelsoftCompose ps
$localHealth = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/health/ready' -TimeoutSec 10
if ($localHealth.ok -ne $true) { throw 'La API local no confirmó acceso a PostgreSQL.' }
Write-Host 'Despliegue local verificado. API, PostgreSQL y worker disponibles.'
try {
    $publicHealth = Invoke-RestMethod -Uri 'https://api.develsoft.dev/health/ready' -TimeoutSec 15
    if ($publicHealth.ok -ne $true) { throw 'Respuesta inesperada.' }
    Write-Host 'Comprobación HTTPS correcta en api.develsoft.dev.'
} catch {
    Write-Warning 'No se pudo verificar el acceso público desde la MSI. Comprueba https://api.develsoft.dev/health/ready desde otra red.'
}
