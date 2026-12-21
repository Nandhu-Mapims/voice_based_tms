// The only code that calls WATI. Sends one approved WhatsApp template message with the V3
// endpoint (POST /api/ext/v3/messageTemplates/send, one recipient as a batch of one), checked
// against docs.wati.io on 2026-12-03. WATI's answer is only "accepted": whether the message was
// sent, delivered or read arrives later through the status webhook (routes/webhooks.js).
//
// Outcomes:
//   ACCEPTED   WATI accepted the request
//   RETRY      certainly not sent (rate limited, or the connection never opened): try again later
//   UNCERTAIN  timed out or 5xx: it may have been sent, so it is not resent at once
//   FAILED     refused for good (bad template, number or token); `auth` when the token is refused

const SEND_PATH = '/api/ext/v3/messageTemplates/send';
// Connection errors that mean the request never reached WATI.
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);

function retryAfterMs(response) {
  const value = response.headers.get('retry-after');
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

const short = (value) => String(value ?? '').slice(0, 300);

/**
 * @param {{ apiUrl: string, token: string, timeoutMs: number }} settings
 * @param {{ template: string, broadcastName: string, to: string, localMessageId: string,
 *   params: Record<string, string> }} message
 */
export async function sendTemplate(settings, message, { fetchImpl = fetch } = {}) {
  const body = {
    template_name: message.template,
    broadcast_name: message.broadcastName,
    recipients: [
      {
        phone_number: message.to,
        local_message_id: message.localMessageId,
        custom_params: Object.entries(message.params).map(([name, value]) => ({
          name,
          value: String(value),
        })),
      },
    ],
  };
  let response;
  try {
    response = await fetchImpl(`${settings.apiUrl}${SEND_PATH}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${settings.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(settings.timeoutMs),
    });
  } catch (error) {
    const code = error.cause?.code ?? error.code;
    if (NOT_SENT.has(code)) return { outcome: 'RETRY', error: `Could not reach WATI (${code})` };
    const timedOut = error.name === 'TimeoutError' || error.name === 'AbortError';
    return {
      outcome: 'UNCERTAIN',
      error: timedOut
        ? 'WATI did not answer in time'
        : `Connection to WATI failed (${code ?? error.name})`,
    };
  }

  const data = await response.json().catch(() => null);
  if (response.status === 429)
    return { outcome: 'RETRY', error: 'WATI rate limit', retryAfterMs: retryAfterMs(response) };
  if (response.status >= 500)
    return {
      outcome: 'UNCERTAIN',
      error: `WATI error ${response.status}: ${short(data?.message)}`,
    };
  if (response.status === 401 || response.status === 403)
    return {
      outcome: 'FAILED',
      auth: true,
      error: `WATI refused the API token (${response.status})`,
    };
  if (!response.ok)
    return {
      outcome: 'FAILED',
      error: `WATI rejected the message (${response.status}): ${short(data?.message ?? data?.error)}`,
    };

  // A 200 can still report a failure, for the whole request or for the recipient.
  if (!data || data.success === false)
    return { outcome: 'FAILED', error: `WATI did not accept the message: ${short(data?.error)}` };
  const recipient = (data.recipients ?? []).find(
    (r) => r.local_message_id === message.localMessageId,
  );
  if (!recipient)
    return { outcome: 'FAILED', error: 'WATI did not accept the recipient (unknown number?)' };
  if (recipient.errors?.length)
    return { outcome: 'FAILED', error: `WATI: ${short(recipient.errors.join('; '))}` };
  return { outcome: 'ACCEPTED', broadcastId: data.broadcast_id ?? null };
}

/** Delivery report from a WATI status webhook, normalised. */
export function webhookStatus(event) {
  const raw = String(event?.statusString ?? '').toLowerCase();
  const type = String(event?.eventType ?? '');
  // A reply means the message was read.
  if (raw === 'read' || raw === 'replied' || /^sentMessage(READ|REPLIED)/.test(type)) return 'READ';
  if (raw === 'delivered' || type.startsWith('sentMessageDELIVERED')) return 'DELIVERED';
  if (raw === 'failed' || type.startsWith('templateMessageFailed')) return 'FAILED';
  if (raw === 'sent' || type.startsWith('templateMessageSent')) return 'SENT';
  return null;
}
