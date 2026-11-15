import { beforeEach, describe, expect, it, vi } from "vitest";
import { DateTime } from "luxon";
import request from "supertest";
import express from "express";
import zktecoIclockRoutes from "./zkteco-iclock.js";
import { trustImmediatePrivateProxy } from "../lib/client-ip.js";
import { clearAllowedSourceCache } from "../lib/allowed-sources.js";

const ATTLOG_TIME = DateTime.now().setZone("America/Montevideo").minus({ days: 1 }).toFormat("yyyy-LL-dd HH:mm:ss");

const { prismaMock, processMock, captureMock, lookupMock } = vi.hoisted(() => ({
  prismaMock: {
    biometricDevice: {
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    biometricUserMapping: {
      findFirst: vi.fn(),
    },
  },
  processMock: vi.fn(),
  captureMock: vi.fn(),
  lookupMock: vi.fn(),
}));

// El nombre DDNS de un reloj con IP dinámica se resuelve con el DNS: acá, simulado.
vi.mock("node:dns/promises", () => ({ lookup: lookupMock }));

vi.mock("../db/prisma.js", () => ({ prisma: prismaMock }));
vi.mock("../services/biometric-ingest-core.js", () => ({
  findBiometricDeviceByAdmsSn: vi.fn(),
  processBiometricIngest: processMock,
}));
vi.mock("../services/biometric-link.js", () => ({
  tryCaptureBiometricLinkPunch: captureMock,
}));

import { findBiometricDeviceByAdmsSn } from "../services/biometric-ingest-core.js";

const findDeviceMock = vi.mocked(findBiometricDeviceByAdmsSn);

function app() {
  const a = express();
  a.use(express.text({ type: () => true, limit: "1mb" }));
  a.use("/iclock", zktecoIclockRoutes);
  return a;
}

describe("zkteco iclock routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearAllowedSourceCache();
    prismaMock.biometricDevice.update.mockResolvedValue({});
    prismaMock.biometricUserMapping.findFirst.mockResolvedValue({ id: "map-1" });
    captureMock.mockResolvedValue({ handled: false });
    findDeviceMock.mockResolvedValue({
      id: "dev-1",
      code: "F22-LOCAL-01",
      name: "F22",
      isActive: true,
      secretHash: "x",
      // Supertest conecta por loopback: es "la IP del reloj" en estos tests.
      allowedIps: ["127.0.0.1", "::1"],
      timezone: "America/Montevideo",
      admsSerial: "SN123",
    });
    processMock.mockResolvedValue({
      ok: true,
      duplicate: false,
      punchId: "p1",
      attendance: {},
    });
  });

  it("GET getrequest responde OK", async () => {
    const res = await request(app()).get("/iclock/getrequest?SN=SN123");
    expect(res.status).toBe(200);
    expect(res.text).toBe("OK");
  });

  it("el reloj permitido actualiza «Última conexión» de verdad (Prisma no corre una consulta sin then)", async () => {
    // Como un PrismaPromise: no hace nada hasta que alguien pide el resultado.
    let executed = false;
    const lazy = {
      then(onFulfilled?: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) {
        executed = true;
        return Promise.resolve({}).then(onFulfilled, onRejected);
      },
      catch(onRejected?: (reason: unknown) => unknown) {
        return this.then(undefined, onRejected);
      },
    };
    prismaMock.biometricDevice.update.mockReturnValue(lazy);
    await request(app()).get("/iclock/getrequest?SN=SN123").expect(200);
    expect(executed).toBe(true);
  });

  it("GET cdata options=all devuelve configuración", async () => {
    const res = await request(app()).get("/iclock/cdata?SN=SN123&options=all");
    expect(res.status).toBe(200);
    expect(res.text).toContain("GET OPTION FROM: SN123");
    expect(res.text).toContain("Realtime=1");
  });

  it("POST cdata ATTLOG procesa fichadas", async () => {
    const res = await request(app())
      .post("/iclock/cdata?SN=SN123&table=ATTLOG")
      .set("Content-Type", "text/plain")
      .send(`1001\t${ATTLOG_TIME}\t0\t1\n`);

    expect(res.status).toBe(200);
    expect(res.text).toMatch(/^OK/);
    expect(processMock).toHaveBeenCalledTimes(1);
    expect(processMock.mock.calls[0]![0]).toMatchObject({
      deviceUserId: "1001",
      punchType: "CHECK_IN",
    });
  });

  it("POST cdata ATTLOG no registra asistencia si la marca se captura para vinculación", async () => {
    captureMock.mockResolvedValue({ handled: true, linkRequestId: "lr1" });
    const res = await request(app())
      .post("/iclock/cdata?SN=SN123&table=ATTLOG")
      .set("Content-Type", "text/plain")
      .send(`1001\t${ATTLOG_TIME}\t0\t1\n`);

    expect(res.status).toBe(200);
    expect(res.text).toBe("OK:1");
    expect(processMock).not.toHaveBeenCalled();
  });

  it("POST cdata ATTLOG ignora marcas de PIN tomado durante vinculación", async () => {
    captureMock.mockResolvedValue({ handled: false, reason: "PIN_TAKEN" });
    const res = await request(app())
      .post("/iclock/cdata?SN=SN123&table=ATTLOG")
      .set("Content-Type", "text/plain")
      .send(`1001\t${ATTLOG_TIME}\t0\t1\n`);

    expect(res.status).toBe(200);
    expect(res.text).toBe("OK:1");
    expect(processMock).not.toHaveBeenCalled();
  });

  it("GET getrequest sin SN devuelve 400", async () => {
    const res = await request(app()).get("/iclock/getrequest");
    expect(res.status).toBe(400);
    expect(res.text).toContain("missing SN");
  });

  it("POST ATTLOG sin dispositivo registrado responde OK", async () => {
    findDeviceMock.mockResolvedValue(null);
    const res = await request(app())
      .post("/iclock/cdata?SN=UNKNOWN&table=ATTLOG")
      .set("Content-Type", "text/plain")
      .send(`1001\t${ATTLOG_TIME}\t0\t1\n`);
    expect(res.status).toBe(200);
    expect(res.text).toBe("OK");
    expect(processMock).not.toHaveBeenCalled();
  });

  it("un lector sin IPs permitidas no acepta fichadas de nadie", async () => {
    findDeviceMock.mockResolvedValue({
      id: "dev-1",
      code: "F22-LOCAL-01",
      name: "F22",
      isActive: true,
      secretHash: "x",
      allowedIps: [],
      timezone: "America/Montevideo",
      admsSerial: "SN123",
    });
    const res = await request(app())
      .post("/iclock/cdata?SN=SN123&table=ATTLOG")
      .set("Content-Type", "text/plain")
      .send(`1001\t${ATTLOG_TIME}\t0\t1\n`);
    expect(res.status).toBe(403);
    expect(processMock).not.toHaveBeenCalled();

    // Tampoco marca "última conexión": eso lo hace sólo el reloj de verdad.
    await request(app()).get("/iclock/getrequest?SN=SN123").expect(200);
    expect(prismaMock.biometricDevice.update).not.toHaveBeenCalled();
  });

  it("rechaza IP no permitida en ATTLOG", async () => {
    findDeviceMock.mockResolvedValue({
      id: "dev-1",
      code: "F22-LOCAL-01",
      name: "F22",
      isActive: true,
      secretHash: "x",
      allowedIps: ["10.0.0.5"],
      timezone: "America/Montevideo",
      admsSerial: "SN123",
    });
    const res = await request(app())
      .post("/iclock/cdata?SN=SN123&table=ATTLOG")
      .set("Content-Type", "text/plain")
      .set("X-Forwarded-For", "192.168.1.6")
      .send(`1001\t${ATTLOG_TIME}\t0\t1\n`);
    expect(res.status).toBe(403);
    expect(res.text).toContain("IP not allowed");
  });

  it("no acepta una IP permitida escrita por el cliente en X-Forwarded-For", async () => {
    findDeviceMock.mockResolvedValue({
      id: "dev-1",
      code: "F22-LOCAL-01",
      name: "F22",
      isActive: true,
      secretHash: "x",
      allowedIps: ["10.0.0.5"],
      timezone: "America/Montevideo",
      admsSerial: "SN123",
    });
    const proxied = express();
    proxied.set("trust proxy", trustImmediatePrivateProxy);
    proxied.use(express.text({ type: () => true, limit: "1mb" }));
    proxied.use("/iclock", zktecoIclockRoutes);

    // nginx agrega la IP real al final; la permitida que el atacante pone adelante no cuenta.
    const res = await request(proxied)
      .post("/iclock/cdata?SN=SN123&table=ATTLOG")
      .set("Content-Type", "text/plain")
      .set("X-Forwarded-For", "10.0.0.5, 190.64.10.20")
      .send(`1001\t${ATTLOG_TIME}\t0\t1\n`);
    expect(res.status).toBe(403);
    expect(processMock).not.toHaveBeenCalled();

    const fromDevice = await request(proxied)
      .post("/iclock/cdata?SN=SN123&table=ATTLOG")
      .set("Content-Type", "text/plain")
      .set("X-Forwarded-For", "10.0.0.5")
      .send(`1001\t${ATTLOG_TIME}\t0\t1\n`);
    expect(fromDevice.status).toBe(200);
    expect(processMock).toHaveBeenCalledTimes(1);
  });

  it("con IP dinámica, acepta al reloj por su nombre DDNS y a nadie más", async () => {
    findDeviceMock.mockResolvedValue({
      id: "dev-1",
      code: "F22-LOCAL-01",
      name: "F22",
      isActive: true,
      secretHash: "x",
      allowedIps: ["reloj.duckdns.org"],
      timezone: "America/Montevideo",
      admsSerial: "SN123",
    });
    lookupMock.mockResolvedValue([{ address: "190.64.10.20", family: 4 }]);
    const proxied = express();
    proxied.set("trust proxy", trustImmediatePrivateProxy);
    proxied.use(express.text({ type: () => true, limit: "1mb" }));
    proxied.use("/iclock", zktecoIclockRoutes);

    const fromDevice = await request(proxied)
      .post("/iclock/cdata?SN=SN123&table=ATTLOG")
      .set("Content-Type", "text/plain")
      .set("X-Forwarded-For", "190.64.10.20")
      .send(`1001\t${ATTLOG_TIME}\t0\t1\n`);
    expect(fromDevice.status).toBe(200);
    expect(processMock).toHaveBeenCalledTimes(1);
    expect(lookupMock).toHaveBeenCalledWith("reloj.duckdns.org", expect.objectContaining({ all: true }));

    const other = await request(proxied)
      .post("/iclock/cdata?SN=SN123&table=ATTLOG")
      .set("Content-Type", "text/plain")
      .set("X-Forwarded-For", "190.64.99.99")
      .send(`1001\t${ATTLOG_TIME}\t0\t1\n`);
    expect(other.status).toBe(403);
    expect(processMock).toHaveBeenCalledTimes(1);
  });

  it("con `*` el reloj entra desde cualquier red: sólo lo distingue el número de serie", async () => {
    findDeviceMock.mockResolvedValue({
      id: "dev-1",
      code: "F22-LOCAL-01",
      name: "F22",
      isActive: true,
      secretHash: "x",
      allowedIps: ["*"],
      timezone: "America/Montevideo",
      admsSerial: "SN123",
    });
    const proxied = express();
    proxied.set("trust proxy", trustImmediatePrivateProxy);
    proxied.use(express.text({ type: () => true, limit: "1mb" }));
    proxied.use("/iclock", zktecoIclockRoutes);

    const res = await request(proxied)
      .post("/iclock/cdata?SN=SN123&table=ATTLOG")
      .set("Content-Type", "text/plain")
      .set("X-Forwarded-For", "181.30.4.4")
      .send(`1001\t${ATTLOG_TIME}\t0\t1\n`);
    expect(res.status).toBe(200);
    expect(processMock).toHaveBeenCalledTimes(1);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("POST registry responde OK", async () => {
    const res = await request(app()).post("/iclock/registry?SN=SN123");
    expect(res.status).toBe(200);
    expect(res.text).toBe("OK");
  });
});
