import { Router } from "express";
import { DateTime } from "luxon";
import {
  attlogStatusToPunchType,
  buildIclockOptionsAllResponse,
  parseAttlogBody,
} from "../integrations/zkteco/iclock-parser.js";
import { prisma } from "../db/prisma.js";
import {
  findBiometricDeviceByAdmsSn,
  processBiometricIngest,
} from "../services/biometric-ingest-core.js";
import { tryCaptureBiometricLinkPunch } from "../services/biometric-link.js";
import { clientIp } from "../lib/client-ip.js";
import { isSourceAllowed } from "../lib/allowed-sources.js";

const r = Router();
const MAX_ATTLOG_RECORDS = 500;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
const MAX_ATTLOG_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const ICLOCK_FIELDS = [
  "event", "path", "method", "sn", "srcip", "table", "records",
  "processed", "rejected", "result", "reason", "pin", "hour", "options",
  "new_source_ip", "previous_ip",
] as const;

/** Log de una sola línea y campos estables para el decoder de Wazuh. */
function logIclock(event: string, fields: Record<string, string | number | undefined> = {}) {
  const values: Record<string, string | number | undefined> = { event, ...fields };
  const line = ICLOCK_FIELDS
    .map((key) => `${key}=${String(values[key] ?? "-").replace(/\s+/g, "_")}`)
    .join(" ");
  console.info(`[zkteco-iclock] ${line}`);
}

/** IP real del reloj: es lo que se compara contra `allowedIps`, así que no puede venir del cliente. */
function resolveRequestIp(req: { ip?: string }) {
  return clientIp(req) ?? "";
}

function getSerialNumber(req: { query: Record<string, unknown> }): string {
  const sn = String(req.query.SN || req.query.sn || "").trim();
  return sn;
}

const ADMS_PATHS = new Set(["/cdata", "/getrequest", "/registry", "/devicecmd"]);

/** Log solo peticiones ADMS (diagnóstico: IP real del reloj). */
r.use((req, _res, next) => {
  if (!ADMS_PATHS.has(req.path)) {
    next();
    return;
  }
  logIclock("request", {
    path: req.path,
    method: req.method,
    sn: getSerialNumber(req) || undefined,
    srcip: resolveRequestIp(req) || undefined,
    table: String(req.query.table || "") || undefined,
    options: String(req.query.options || "") || undefined,
  });
  next();
});

function touchDeviceSeen(deviceId: string, sn: string, srcip: string, attlog = false) {
  // Las consultas de Prisma son perezosas: sin `.then`/`.catch` no se mandan nunca.
  void prisma.biometricDevice
    .update({
      where: { id: deviceId },
      data: {
        lastSeenAt: new Date(),
        lastSourceIp: srcip,
        ...(attlog ? { lastAttlogSourceIp: srcip } : {}),
      },
    })
    .catch(() => logIclock("lastseen_error", { sn, srcip, result: "error", reason: "prisma" }));
}

/**
 * El protocolo iClock no autentica al reloj: lo único que lo distingue es la IP desde la que
 * conecta. Sin IPs permitidas no se acepta nada. Antes una lista vacía significaba "cualquiera", y
 * con el número de serie alcanzaba para inventar fichadas del personal desde internet.
 */
function deviceIpAllowed(allowedIps: string[], requestIp: string) {
  // Además de IPs fijas, un nombre DDNS para el reloj de una red con IP dinámica.
  return isSourceAllowed(allowedIps, requestIp);
}

/** GET/POST /iclock/cdata — registro y envío de fichadas (ATTLOG). */
r.all("/cdata", async (req, res) => {
  const sn = getSerialNumber(req);
  if (!sn) {
    res.status(400).type("text/plain").send("ERROR: missing SN");
    return;
  }

  const requestIp = resolveRequestIp(req);
  const table = String(req.query.table || "").toUpperCase();
  const options = String(req.query.options || "").toLowerCase();

  if (req.method === "GET" && options === "all") {
    logIclock("options_all", { path: "/iclock/cdata", method: req.method, sn, srcip: requestIp, result: "ok" });
    res.status(200).type("text/plain").send(buildIclockOptionsAllResponse(sn));
    return;
  }

  const device = await findBiometricDeviceByAdmsSn(sn);
  if (!device) {
    logIclock("device_unknown", { path: "/iclock/cdata", method: req.method, sn, srcip: requestIp, result: "denied", reason: "sn_unknown" });
    res.status(200).type("text/plain").send("OK");
    return;
  }

  if (!(await deviceIpAllowed(device.allowedIps, requestIp))) {
    logIclock(
      device.allowedIps.length === 0 ? "no_allowed_ips" : "source_denied",
      { path: "/iclock/cdata", method: req.method, sn, srcip: requestIp, result: "denied", reason: "source" },
    );
    res.status(403).type("text/plain").send("ERROR: IP not allowed");
    return;
  }

  touchDeviceSeen(device.id, sn, requestIp);

  if (table === "ATTLOG" && req.method === "POST") {
    const previousAttlogIp = (device as typeof device & { lastAttlogSourceIp?: string | null }).lastAttlogSourceIp ?? "";
    const body =
      typeof req.body === "string"
        ? req.body
        : Buffer.isBuffer(req.body)
          ? req.body.toString("utf8")
          : "";
    const parsed = parseAttlogBody(body, device.timezone);
    const now = Date.now();
    const fresh = parsed.filter((row) => {
      const at = row.occurredAt.getTime();
      return at <= now + MAX_FUTURE_SKEW_MS && at >= now - MAX_ATTLOG_AGE_MS;
    });
    const records = fresh.slice(0, MAX_ATTLOG_RECORDS);
    const rejected = parsed.length - records.length;
    const hour = DateTime.now().setZone(device.timezone).toFormat("HH");
    let processed = 0;

    for (const row of records) {
      const punchType = attlogStatusToPunchType(row.status);
      const externalId = `iclock-${sn}-${row.deviceUserId}-${row.occurredAt.getTime()}`;
      const payload = { source: "zkteco-iclock", sn, line: row.rawLine, status: row.status };

      const captured = await tryCaptureBiometricLinkPunch({
        deviceDbId: device.id,
        deviceCode: device.code,
        deviceUserId: row.deviceUserId,
        occurredAt: row.occurredAt,
        externalId,
        punchType,
        payload,
      });
      if (captured.handled) {
        logIclock("link_capture", {
          path: "/iclock/cdata", method: req.method, sn, srcip: requestIp,
          table: "ATTLOG", pin: row.deviceUserId, result: "ok",
        });
        continue;
      }
      if ("reason" in captured && captured.reason === "PIN_TAKEN") {
        logIclock("pin_taken", {
          path: "/iclock/cdata", method: req.method, sn, srcip: requestIp,
          table: "ATTLOG", pin: row.deviceUserId, result: "ignored", reason: "pin_taken",
        });
        continue;
      }

      const result = await processBiometricIngest({
        deviceDbId: device.id,
        deviceCode: device.code,
        deviceUserId: row.deviceUserId,
        occurredAt: row.occurredAt,
        externalId,
        punchType,
        payload,
      });
      if (result.ok && !result.duplicate) processed += 1;
      if (result.ok === false && result.reason === "NO_MAPPING") {
        logIclock("no_mapping", {
          path: "/iclock/cdata", method: req.method, sn, srcip: requestIp,
          table: "ATTLOG", pin: row.deviceUserId, result: "ignored", reason: "no_mapping",
        });
      }
    }

    logIclock("attlog", {
      path: "/iclock/cdata", method: req.method, sn, srcip: requestIp,
      table: "ATTLOG", records: records.length, processed, hour,
      result: "ok", reason: rejected > 0 ? "partial_rejected" : "-",
      rejected,
      new_source_ip: previousAttlogIp !== "" && previousAttlogIp !== requestIp ? "true" : "false",
      previous_ip: previousAttlogIp || "-",
    });
    if (records.length > 0) touchDeviceSeen(device.id, sn, requestIp, true);
    // Se confirman los registros RECIBIDOS, no los procesados: devolver cuántos tenían PIN vinculado
    // le decía a quien prueba números qué PIN existen. El detalle queda en el log.
    res.status(200).type("text/plain").send(`OK:${records.length}`);
    return;
  }

  if (table === "OPERLOG" || table === "USERINFO") {
    res.status(200).type("text/plain").send("OK");
    return;
  }

  res.status(200).type("text/plain").send("OK");
});

/** GET /iclock/getrequest — heartbeat; el dispositivo consulta comandos pendientes. */
r.get("/getrequest", async (req, res) => {
  const sn = getSerialNumber(req);
  if (!sn) {
    res.status(400).type("text/plain").send("ERROR: missing SN");
    return;
  }

  const requestIp = resolveRequestIp(req);
  const device = await findBiometricDeviceByAdmsSn(sn);
  if (device) {
    // "Última conexión" sólo la marca el reloj de verdad, no cualquiera que conozca su serie.
    if (await deviceIpAllowed(device.allowedIps, requestIp)) touchDeviceSeen(device.id, sn, requestIp);
  } else {
    logIclock("getrequest_unknown", {
      path: "/iclock/getrequest", method: req.method, sn, srcip: requestIp,
      result: "ignored", reason: "sn_unknown",
    });
  }

  res.status(200).type("text/plain").send("OK");
});

/** POST /iclock/registry — registro / capacidades del terminal. */
r.all("/registry", async (req, res) => {
  const sn = getSerialNumber(req);
  const requestIp = resolveRequestIp(req);
  if (sn) {
    const device = await findBiometricDeviceByAdmsSn(sn);
    if (!device) {
      logIclock("registry_unknown", {
        path: "/iclock/registry", method: req.method, sn, srcip: requestIp,
        result: "ignored", reason: "sn_unknown",
      });
    } else if (await deviceIpAllowed(device.allowedIps, requestIp)) {
      touchDeviceSeen(device.id, sn, requestIp);
    } else {
      logIclock("source_denied", {
        path: "/iclock/registry", method: req.method, sn, srcip: requestIp,
        result: "denied", reason: "source",
      });
    }
  }
  res.status(200).type("text/plain").send("OK");
});

/** POST /iclock/devicecmd — confirmación de comandos remotos. */
r.post("/devicecmd", async (req, res) => {
  const sn = getSerialNumber(req);
  const requestIp = resolveRequestIp(req);
  if (sn) {
    const device = await findBiometricDeviceByAdmsSn(sn);
    if (!device) {
      logIclock("devicecmd_unknown", {
        path: "/iclock/devicecmd", method: req.method, sn, srcip: requestIp,
        result: "ignored", reason: "sn_unknown",
      });
    } else if (await deviceIpAllowed(device.allowedIps, requestIp)) {
      touchDeviceSeen(device.id, sn, requestIp);
    } else {
      logIclock("source_denied", {
        path: "/iclock/devicecmd", method: req.method, sn, srcip: requestIp,
        result: "denied", reason: "source",
      });
    }
  }
  res.status(200).type("text/plain").send("OK");
});

export default r;
