# Riesgo aceptado: lector biométrico ADMS con IP dinámica

**Fecha:** 15/11/2026  
**Responsable:** [Infraestructura / Seguridad]  
**Revisión:** 15/12/2026  
**Estado:** aceptado temporalmente, con monitoreo compensatorio

## Contexto

El ZKTeco F22 del liceo entrega fichadas por iClock/ADMS en HTTP. La institución está detrás de CGNAT, no puede abrir puertos en el router y la IP pública cambia. Por eso hoy:

- el firewall del droplet abre el puerto **80** según `/etc/edutrack/adms-allow.conf`;
- ese archivo contiene `0.0.0.0/0`;
- el lector `F22` (`SRN5260500102`) tiene `allowedIps = {*}`;
- nginx deja pasar por el 80 sólo las rutas del reloj;
- el backend acepta el lector por número de serie, que está impreso en el equipo y no es secreto.

## Riesgo

Un tercero que conozca el número de serie y un PIN mapeado podría enviar un `ATTLOG` desde cualquier IP y registrar una fichada. El rate limit (20 pedidos/minuto, burst 5) reduce floods, pero no autentica al lector. La IP dinámica y el CGNAT hacen que una allowlist por IP sea débil.

## Controles compensatorios

- Sólo se exponen por el 80 las rutas `/iclock/*`, `/cdata`, `/getrequest`, `/registry` y `/devicecmd`.
- Rate limit `reloj`: 20 r/m, burst 5, 10 conexiones por IP.
- El backend exige lector activo, SN registrado, IP/DDNS permitida y PIN mapeado.
- Límite de 256 KB por cuerpo y 500 registros ATTLOG por pedido.
- Se rechazan marcas con fecha futura mayor a 5 minutos o anteriores a 30 días.
- Wazuh registra y alerta eventos de SN desconocido, IP no permitida, PIN sin mapeo, ATTLOG desde IP nueva, volumen alto, fuera de horario, errores DDNS y config drift.
- El firewall mantiene el 443 sólo para Cloudflare; el 80 directo es la excepción documentada.

## Condiciones de aceptación

- El monitoreo Wazuh debe estar activo y con Telegram para eventos críticos.
- Cualquier cambio de `allowedIps`, de `adms-allow.conf` o del firewall debe quedar registrado y justificado.
- Si aparece una IP nueva con ATTLOG, se revisa el mismo día.
- No se habilita active response contra el lector: bloquearlo interrumpe el fichaje.

## Salida del riesgo

La aceptación termina cuando se implemente una de estas opciones:

1. Cloudflare Tunnel con un conector en la red del liceo.
2. Tailscale/WireGuard en un gateway local.
3. Un proxy local que agregue un secreto o mTLS y permita cerrar el 80 público.
4. Una IP fija/DDNS con firewall que sólo permita esa IP y autenticación de dispositivo.

## Evidencia

- `BiometricDevice.allowedIps = {*}`.
- `adms-allow.conf` con `0.0.0.0/0` en 80.
- Logs `[zkteco-iclock]` estructurados en `/var/log/edutrack-wazuh/auth.log`.
- Reglas Wazuh `100250`–`100278`.
- Baseline de auditoría: `/etc/edutrack/biometric-audit.baseline`.
