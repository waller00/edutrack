import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearAllowedSourceCache, isAllowedSourceEntry, isHostnameEntry, isSourceAllowed, RESOLVE_TTL_MS } from "./allowed-sources.js";

beforeEach(() => {
  clearAllowedSourceCache();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("isAllowedSourceEntry", () => {
  it("acepta IPs y nombres de host, no cualquier texto", () => {
    expect(isAllowedSourceEntry("167.56.136.162")).toBe(true);
    expect(isAllowedSourceEntry("2800:a4::1")).toBe(true);
    expect(isAllowedSourceEntry("casa.duckdns.org")).toBe(true);
    expect(isAllowedSourceEntry(" liceo-12.ddns.net ")).toBe(true);
    expect(isAllowedSourceEntry("localhost")).toBe(false);
    expect(isAllowedSourceEntry("casa duckdns")).toBe(false);
    expect(isAllowedSourceEntry("http://casa.duckdns.org")).toBe(false);
    expect(isAllowedSourceEntry("*.duckdns.org")).toBe(false);
    expect(isAllowedSourceEntry("")).toBe(false);
  });

  it("una IP no es un nombre", () => {
    expect(isHostnameEntry("10.0.0.1")).toBe(false);
    expect(isHostnameEntry("casa.duckdns.org")).toBe(true);
  });
});

describe("isSourceAllowed", () => {
  const never = vi.fn(async () => {
    throw new Error("no debería resolver");
  });

  it("una IP fija coincide sin resolver nada (también la IPv4 vista como IPv6)", async () => {
    expect(await isSourceAllowed(["167.56.136.162"], "167.56.136.162", never)).toBe(true);
    expect(await isSourceAllowed(["167.56.136.162"], "::ffff:167.56.136.162", never)).toBe(true);
    expect(never).not.toHaveBeenCalled();
  });

  it("una lista vacía o una IP vacía no permiten nada", async () => {
    expect(await isSourceAllowed([], "167.56.136.162", never)).toBe(false);
    expect(await isSourceAllowed(["167.56.136.162"], "", never)).toBe(false);
  });

  it("un nombre DDNS deja entrar a la IP que resuelve", async () => {
    const resolver = vi.fn(async () => ["167.56.136.162"]);
    expect(await isSourceAllowed(["casa.duckdns.org"], "167.56.136.162", resolver)).toBe(true);
    expect(await isSourceAllowed(["casa.duckdns.org"], "167.56.1.1", resolver, Date.now())).toBe(false);
    expect(resolver).toHaveBeenCalledWith("casa.duckdns.org");
  });

  it("cuando el router actualiza el nombre, la IP nueva entra sin esperar a que venza la caché", async () => {
    let current = ["167.56.136.162"];
    const resolver = vi.fn(async () => current);
    const t0 = 1_000_000;
    expect(await isSourceAllowed(["casa.duckdns.org"], "167.56.136.162", resolver, t0)).toBe(true);
    current = ["167.58.20.7"];
    // Dentro de unos segundos todavía responde la caché: la IP nueva no entra...
    expect(await isSourceAllowed(["casa.duckdns.org"], "167.58.20.7", resolver, t0 + 2_000)).toBe(false);
    // ...pero pasado ese margen, una IP que no coincide hace resolver de nuevo.
    expect(await isSourceAllowed(["casa.duckdns.org"], "167.58.20.7", resolver, t0 + 10_000)).toBe(true);
    // Y la vieja ya no.
    expect(await isSourceAllowed(["casa.duckdns.org"], "167.56.136.162", resolver, t0 + 11_000)).toBe(false);
  });

  it("resuelve una vez por ventana de caché para la IP que coincide", async () => {
    const resolver = vi.fn(async () => ["167.56.136.162"]);
    const t0 = 2_000_000;
    await isSourceAllowed(["casa.duckdns.org"], "167.56.136.162", resolver, t0);
    await isSourceAllowed(["casa.duckdns.org"], "167.56.136.162", resolver, t0 + 1_000);
    expect(resolver).toHaveBeenCalledTimes(1);
    await isSourceAllowed(["casa.duckdns.org"], "167.56.136.162", resolver, t0 + RESOLVE_TTL_MS + 1);
    expect(resolver).toHaveBeenCalledTimes(2);
  });

  it("si el nombre no resuelve, no entra nadie", async () => {
    const resolver = vi.fn(async () => {
      throw new Error("ENOTFOUND");
    });
    expect(await isSourceAllowed(["casa.duckdns.org"], "167.56.136.162", resolver)).toBe(false);
  });

  it("`*` acepta cualquier IP, pero no una vacía", async () => {
    expect(await isSourceAllowed(["*"], "167.58.20.7", never)).toBe(true);
    expect(await isSourceAllowed(["casa.duckdns.org", "*"], "2800:a4::1", never)).toBe(true);
    expect(await isSourceAllowed(["*"], "", never)).toBe(false);
    expect(isAllowedSourceEntry("*")).toBe(true);
    expect(isAllowedSourceEntry("*.*")).toBe(false);
  });

  it("ignora lo que no es IP ni nombre", async () => {
    expect(await isSourceAllowed(["cualquier cosa"], "167.56.136.162", never)).toBe(false);
  });
});
