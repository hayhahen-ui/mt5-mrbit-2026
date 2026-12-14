import { fetchKnowledgeServer } from './kaizenServer';
import { loadKnowledge, validGateRule, type KnowledgeEntry } from './knowledge';

const REFRESH_MS = 5 * 60_000;
let remote: KnowledgeEntry[] | null = null;
let lastVerified: number | undefined;
let lastAttempt: number | undefined;
let inFlight: Promise<void> | undefined;

/** One snapshot shared by the UI and relay; a failed read never clears known blocks. */
export function getSignalKnowledge(): KnowledgeEntry[] {
  // Preserve distinct rules from both catalogs, with the server authoritative by ID.
  return [...new Map([...loadKnowledge().filter(validGateRule), ...(remote ?? [])].map(rule => [rule.id, rule])).values()];
}

export function isSignalKnowledgeReady(now = Date.now()): boolean {
  return lastVerified !== undefined && now >= lastVerified && now - lastVerified <= 2 * REFRESH_MS &&
    loadKnowledge().every(validGateRule);
}

export function refreshSignalKnowledge(now = Date.now()): Promise<void> {
  if (inFlight) return inFlight;
  if (lastAttempt !== undefined && now - lastAttempt < REFRESH_MS) return Promise.resolve();
  lastAttempt = now;
  inFlight = fetchKnowledgeServer().then(rows => {
    if (Array.isArray(rows) && rows.every(validGateRule) &&
        new Set(rows.map(r => r.id)).size === rows.length) {
      remote = rows;
      lastVerified = Date.now();
    } else if (rows !== null) {
      // An invalid response is not a transient outage. Preserve last known
      // blocks but do not allow the old TTL to authorize an automatic signal.
      lastVerified = undefined;
    }
  }).catch(() => {
    // Retain the last known rules when the service is unavailable.
  }).finally(() => { inFlight = undefined; });
  return inFlight;
}
