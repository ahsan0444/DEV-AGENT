// The API has no login, so these two checks are what keeps other machines and
// other websites out. Pair them with listening on loopback only (see HOST).

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export const HOST = process.env.HOST || "127.0.0.1";

function hostname(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/**
 * True when a request may be served: its Host header names this machine (stops
 * DNS rebinding) and its Origin, if any, is this machine or the server itself
 * (stops other websites). `exposed` is true when HOST was deliberately set to a
 * non-loopback address, which turns the Host check off.
 */
export function isAllowedRequest(host: string | undefined, origin: string | undefined, exposed = false): boolean {
  if (!exposed && !LOOPBACK.has(hostname(`http://${host}`) ?? "")) return false;
  if (origin === undefined) return true;
  if (LOOPBACK.has(hostname(origin) ?? "")) return true;
  return origin.replace(/^https?:\/\//, "") === host;
}
