#!/usr/bin/env bash
#
# install-simulate-liceo.sh — Instala el timer que simula la operativa del liceo de prueba
# (marcas, listas, faltas, suplencias, licencias y justificativos, cada 5 minutos).
#
# Sólo para el servidor con el dataset de seed-liceo-basico: escribe asistencias.
#
#   sudo ./deploy/systemd/install-simulate-liceo.sh
#
# Para llenar los días desde el corte del seed (el timer mira sólo la última semana):
#   set -a; . /etc/edutrack/simulate-liceo.env; set +a
#   edutrack-simulate-liceo.sh --from "$SIM_EPOCH"

set -euo pipefail

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "ERROR: ejecutar como root (sudo $0)" >&2
  exit 1
fi

DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$DIR/../.." && pwd)"

install -m 0755 "$ROOT/scripts/simulate-liceo.sh" /usr/local/bin/edutrack-simulate-liceo.sh
install -m 0644 "$DIR/edutrack-simulate-liceo.service" /etc/systemd/system/
install -m 0644 "$DIR/edutrack-simulate-liceo.timer" /etc/systemd/system/
install -d -m 0755 /etc/edutrack

if [[ ! -f /etc/edutrack/simulate-liceo.env ]]; then
  install -m 0640 "$DIR/simulate-liceo.env.example" /etc/edutrack/simulate-liceo.env
  echo "Creado /etc/edutrack/simulate-liceo.env: revisá SIM_EPOCH (el día después del corte del seed)."
fi

systemctl daemon-reload
systemctl enable --now edutrack-simulate-liceo.timer

echo
echo "Instalado. Estado:"
echo "  systemctl list-timers edutrack-simulate-liceo.timer"
echo "  journalctl -u edutrack-simulate-liceo -n 20 --no-pager"
echo "Pausarlo: SIM_ENABLED=0 en /etc/edutrack/simulate-liceo.env"
