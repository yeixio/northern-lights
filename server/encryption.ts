import tls from "node:tls";

/** The hybrid post-quantum key exchange that Chrome, Edge, Firefox and Safari use. */
export const PQ_GROUP = "X25519MLKEM768";

export type EncryptionStatus =
  /** Visitors' browsers get post-quantum encryption. */
  | { status: "on"; host: string }
  /** HTTPS works, but only with classical key exchange. */
  | { status: "off"; host: string }
  /** The site isn't served over HTTPS at all. */
  | { status: "no_https"; host: string }
  /** The check couldn't tell. */
  | { status: "unknown"; host: string; reason: "unsupported" | "unreachable" };

/** Whether this Node.js can offer ML-KEM at all (OpenSSL 3.5 or newer). */
export function canOfferPostQuantum() {
  try {
    tls.createSecureContext({ ecdhCurve: PQ_GROUP });
    return true;
  } catch {
    return false;
  }
}

type Outcome = "ok" | "refused" | "unreachable";

/** One TLS 1.3 handshake offering only `groups`. Only the key exchange matters, so the certificate isn't checked. */
function handshake(host: string, port: number, groups: string, timeoutMs: number) {
  return new Promise<Outcome>((resolve) => {
    let done = false;
    const finish = (outcome: Outcome) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(outcome);
    };
    const socket = tls.connect({
      host,
      port,
      servername: /^[\d.]+$|:/.test(host) ? undefined : host,
      ecdhCurve: groups,
      minVersion: "TLSv1.3",
      rejectUnauthorized: false,
      ALPNProtocols: ["http/1.1"],
    }, () => finish("ok"));
    socket.setTimeout(timeoutMs, () => finish("unreachable"));
    socket.on("error", (err: NodeJS.ErrnoException) => {
      // An alert from the server means it was reached and said no; anything else means we never got a real answer.
      finish(/alert|handshake|no shared|unsupported/i.test(`${err.code} ${err.message}`) && !/ECONN|ENOTFOUND|EAI_|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH/.test(err.code ?? "") ? "refused" : "unreachable");
    });
  });
}

/**
 * Connects to the site's own public address the way a current browser does and
 * reports whether the key exchange is post-quantum. The app usually sits behind
 * Caddy, nginx or a load balancer, so it can't see this from the inside.
 */
export async function checkEncryption(siteUrl: string, timeoutMs = 5000): Promise<EncryptionStatus> {
  const url = new URL(siteUrl);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (url.protocol !== "https:") return { status: "no_https", host: url.host };
  if (!canOfferPostQuantum()) return { status: "unknown", host: url.host, reason: "unsupported" };
  const port = Number(url.port) || 443;
  const pq = await handshake(host, port, PQ_GROUP, timeoutMs);
  if (pq === "ok") return { status: "on", host: url.host };
  // Refused: make sure HTTPS works at all before saying it's classical only.
  const classical = await handshake(host, port, "X25519:P-256:P-384", timeoutMs);
  if (classical === "ok") return { status: "off", host: url.host };
  return { status: "unknown", host: url.host, reason: "unreachable" };
}
