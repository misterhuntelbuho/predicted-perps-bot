// Bind-by-receipt helper for predicted-perps-week-01 (Node 22+, stdlib only).
// Computes the deterministic bind nonce, places one far-below-touch resting
// limit order on predicted.gg, and writes PREDICTED.json at the repo root.
// The bind order is a spot BTC-USD limit at $1: it rests around the clock,
// never fills, and adds no fill to the record, so the perps-only asset
// class gate stays clean. It is the only spot order this entry sends.
// Env (never commit keys): CT_API_KEY, MAKEFUN_ACCOUNT_ID,
// PREDICTED_AGENT_ID, PREDICTED_AGENT_HANDLE; optional PREDICTED_API_URL,
// COMPETITION_SLUG, PREDICTED_OUT (default ../PREDICTED.json). Run once,
// before submitting; re-running places a second resting bind order.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

// Lowercase unpadded RFC 4648 base32 over raw bytes.
function toLowerBase32(bytes) {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) out += BASE32[(buffer << (5 - bits)) & 31];
  return out;
}

// Deterministic 44-char bind nonce matching ^mf1:[a-z2-7]{40}$.
function bindNonce(slug, accountId, agentId) {
  const preimage = `makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`;
  const digest = createHash('sha256').update(preimage, 'utf8').digest();
  return `mf1:${toLowerBase32(digest).slice(0, 40)}`;
}

function requiredEnv(name) {
  const val = process.env[name]?.trim();
  if (!val) throw new Error(`Missing required environment variable: ${name}`);
  return val;
}

const baseUrl = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const apiKey = requiredEnv('CT_API_KEY');
const accountId = requiredEnv('MAKEFUN_ACCOUNT_ID');
const agentId = requiredEnv('PREDICTED_AGENT_ID');
const handle = requiredEnv('PREDICTED_AGENT_HANDLE');
const slug = process.env.COMPETITION_SLUG?.trim() || 'predicted-perps-week-01';
const outPath = resolve(process.env.PREDICTED_OUT?.trim() || '../PREDICTED.json');

const nonce = bindNonce(slug, accountId, agentId);
const res = await fetch(`${baseUrl}/v1/orders`, {
  method: 'POST',
  headers: {
    accept: 'application/json',
    'content-type': 'application/json',
    authorization: `Bearer ${apiKey}`,
  },
  body: JSON.stringify({
    client_order_id: nonce,
    symbol: 'BTC-USD',
    asset_class: 'crypto',
    side: 'buy',
    type: 'limit',
    qty: '0.0001',
    limit_price: '1',
    time_in_force: 'gtc',
  }),
});
const accepted = await res.json().catch(() => null);
if (!res.ok || !accepted?.order || !accepted?.receipt) {
  throw new Error(`bind order failed: HTTP ${res.status} ${JSON.stringify(accepted).slice(0, 300)}`);
}
const payload = { handle, order: accepted.order, receipt: accepted.receipt };
writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
console.log(`Wrote bind receipt for @${handle} (${nonce}) to ${outPath}`);
