import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Orígenes permitidos de un lector biométrico: IPs fijas o un nombre DDNS.
 *
 * El protocolo iClock no autentica al reloj: lo único que lo distingue es la IP desde la que
 * conecta. Un liceo (o una casa) con IP dinámica no puede fijarla, así que la lista acepta además
 * un nombre que el router mantiene apuntando a la IP de ese momento (DuckDNS, No-IP…). El nombre se
 * resuelve al recibir el pedido, con una caché corta: cuando el router lo actualiza, el reloj sigue
 * entrando sin tocar nada. Si no resuelve, no entra (falla cerrado).
 *
 * `*` acepta cualquier IP: el reloj queda distinguido sólo por su número de serie, que está impreso
 * en el aparato. Es una decisión explícita de cada lector (un reloj de pruebas que cambia de red),
 * nunca lo que significa una lista vacía.
 */

/** Cualquier IP: sólo el número de serie distingue al reloj. */
export const ANY_SOURCE = "*";

const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/i;

/** Cuánto vale lo resuelto. Los DDNS publican con TTL de un minuto o menos. */
export const RESOLVE_TTL_MS = 30_000;
/** Si la IP no coincide con lo que está en caché desde hace más de esto, se resuelve de nuevo. */
const STALE_ON_MISS_MS = 5_000;

export type Resolver = (hostname: string) => Promise<string[]>;

const defaultResolver: Resolver = async (hostname) => (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);

type Cached = { addresses: string[]; at: number };
const cache = new Map<string, Cached>();

/** Sólo para tests. */
export function clearAllowedSourceCache() {
  cache.clear();
}

function normalizeIp(value: string): string {
  return value.trim().replace(/^::ffff:/i, "").toLowerCase();
}

export function isHostnameEntry(value: string): boolean {
  const entry = value.trim();
  return !isIP(entry) && HOSTNAME.test(entry);
}

/** Lo que se puede guardar en la lista: una IP, un nombre de host o `*`. */
export function isAllowedSourceEntry(value: string): boolean {
  const entry = value.trim();
  return entry === ANY_SOURCE || isIP(entry) !== 0 || HOSTNAME.test(entry);
}

export function allowsAnySource(entries: readonly string[]): boolean {
  return entries.some((entry) => entry.trim() === ANY_SOURCE);
}

async function resolveHost(hostname: string, resolver: Resolver, now: number, refresh: boolean): Promise<string[]> {
  const key = hostname.toLowerCase();
  const cached = cache.get(key);
  if (cached && now - cached.at < RESOLVE_TTL_MS && !(refresh && now - cached.at > STALE_ON_MISS_MS)) {
    return cached.addresses;
  }
  try {
    const addresses = (await resolver(key)).map(normalizeIp);
    cache.set(key, { addresses, at: now });
    return addresses;
  } catch (error) {
    console.warn("[allowed-sources] no se pudo resolver", { hostname: key, error: (error as Error)?.message });
    cache.set(key, { addresses: [], at: now });
    return [];
  }
}

/**
 * Si `requestIp` está permitida: coincide con una IP de la lista o con lo que resuelve uno de sus
 * nombres. Una lista vacía no permite nada.
 */
export async function isSourceAllowed(entries: readonly string[], requestIp: string, resolver: Resolver = defaultResolver, now = Date.now()): Promise<boolean> {
  const ip = normalizeIp(requestIp);
  if (!ip || isIP(ip) === 0) return false;
  if (allowsAnySource(entries)) return true;
  const hostnames: string[] = [];
  for (const raw of entries) {
    const entry = raw.trim();
    if (isIP(entry)) {
      if (normalizeIp(entry) === ip) return true;
    } else if (HOSTNAME.test(entry)) {
      hostnames.push(entry);
    }
  }
  for (const refresh of [false, true]) {
    for (const hostname of hostnames) {
      if ((await resolveHost(hostname, resolver, now, refresh)).includes(ip)) return true;
    }
  }
  return false;
}
