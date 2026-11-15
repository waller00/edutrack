#!/usr/bin/env bash
#
# simulate-liceo.sh — La operativa diaria del liceo de prueba (backend/prisma/simulate-liceo.ts):
# marcas del reloj, listas, faltas, suplencias, licencias y justificativos.
#
# La corre el timer edutrack-simulate-liceo cada 5 minutos (deploy/systemd/install-simulate-liceo.sh).
# Sólo agrega lo que ya "pasó" y es idempotente. Sólo para el servidor con el dataset de
# seed-liceo-basico: escribe asistencias.
#
# Variables (/etc/edutrack/simulate-liceo.env):
#   EDUTRACK_ROOT  carpeta del repo en el servidor (default /root/edutrack)
#   SIM_EPOCH      primer día simulado: el día después del corte del seed (obligatoria)
#   SIM_ENABLED    0 para pausarlo sin desinstalar el timer
#   SIM_SCRIPT     (opcional) otra versión del simulador, montada en un contenedor aparte, para
#                  probarla sin deploy
#
# Argumentos extra van al simulador: `--dry-run`, `--from YYYY-MM-DD`, `--verbose`.

set -euo pipefail

if [[ "${SIM_ENABLED:-1}" == "0" ]]; then
  echo "[sim] pausado (SIM_ENABLED=0)"
  exit 0
fi
if [[ -z "${SIM_EPOCH:-}" ]]; then
  echo "ERROR: falta SIM_EPOCH (el día después del corte del seed) en /etc/edutrack/simulate-liceo.env" >&2
  exit 1
fi

cd "${EDUTRACK_ROOT:-/root/edutrack}"
envs=(-e SIM_CONFIRM=liceo-de-prueba -e "SIM_EPOCH=$SIM_EPOCH")
cmd=(./node_modules/.bin/tsx prisma/simulate-liceo.ts "$@")

if [[ -n "${SIM_SCRIPT:-}" ]]; then
  exec ./scripts/dc-cloud.sh run --rm --no-deps -T --entrypoint "" "${envs[@]}" \
    -v "$SIM_SCRIPT:/app/prisma/simulate-liceo.ts:ro" auth "${cmd[@]}"
fi
exec ./scripts/dc-cloud.sh exec -T "${envs[@]}" auth "${cmd[@]}"
