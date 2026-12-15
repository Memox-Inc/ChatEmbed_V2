// Fetches launcher + attractor config from the embed init endpoint at
// widget bootstrap. The server returns the launcher block (form factor,
// attractor flags) plus an ``attractor_variant`` string that PostHog
// stamps on every event.
//
// Failure policy (MMX-1027). In ``embedId`` mode this response is not
// cosmetic: ``token``/``session_token``/``base_url``/``socket_url``/``org_id``/
// ``agent_id`` ALL arrive here, so a widget that boots without it cannot
// connect or chat. This function used to swallow every failure and return
// ``{}``, which made the caller merge nothing onto ``defaultConfig`` and mount
// a generic blue "Chat" widget — visibly not the operator's configuration and
// silently inert. It now throws a typed ``EmbedInitError`` so the caller can
// refuse to mount and surface an actionable message instead.
//
// Legacy local-config mode (no ``embedId``, everything supplied inline on
// ``window.SimpleChatEmbedConfig``) never calls the endpoint and is unaffected:
// it still short-circuits to ``{}``.
//
// A 5000ms abort timeout prevents a hanging server from blocking widget
// bootstrap indefinitely while leaving enough headroom for the CORS
// preflight round-trip. On timeout the TimeoutError surfaces as an
// ``EmbedInitError`` with reason ``'timeout'``.
//
// Note: keepalive is intentionally omitted — it conflicts with AbortSignal
// in Chrome and Safari (browsers reject the combination), and keepalive is
// only meaningful for fire-and-forget beacon requests, not for a bootstrap
// fetch that we actively await.

import { getOrCreateDistinctId } from '../utils/distinct-id';
import type { ExperimentAssignment } from '../analytics/posthog';
import { readTicket, type TicketProvider } from './riley-ticket';
import type { VoiceInit } from '../voice/types';

export interface InitResponse {
  embed_id: string;
  config: Record<string, any>;
}

export type { ExperimentAssignment };

/**
 * Why an ``/embed/init`` call failed. Drives the operator-facing copy in
 * ``describeInitFailure`` — each reason maps to a different corrective action,
 * which is the whole point of distinguishing them.
 */
export type EmbedInitFailureReason =
  | 'origin' // 403 — host is not in the embed config's allowed_origins
  | 'not_found' // 404 — embed_id unknown or inactive
  | 'http' // other non-2xx
  | 'bad_response' // 2xx whose body was not valid JSON (CDN/proxy error page)
  | 'network' // fetch rejected — DNS, TLS, offline, CORS
  | 'timeout'; // aborted after INIT_TIMEOUT_MS

/** Typed failure from ``fetchInitConfig`` in embedId mode. */
export class EmbedInitError extends Error {
  readonly reason: EmbedInitFailureReason;
  readonly status?: number;

  constructor(message: string, reason: EmbedInitFailureReason, status?: number) {
    super(message);
    this.name = 'EmbedInitError';
    this.reason = reason;
    this.status = status;
    // Required for ``instanceof`` to work when the bundle is transpiled to ES5.
    Object.setPrototypeOf(this, EmbedInitError.prototype);
  }
}

/** Map an HTTP status from ``/embed/init`` onto a failure reason. */
function reasonForStatus(status: number): EmbedInitFailureReason {
  if (status === 403) return 'origin';
  if (status === 404) return 'not_found';
  return 'http';
}

/** Abort the init fetch after this many milliseconds to unblock widget bootstrap.
 *  5000ms gives cross-origin POST (with CORS preflight) enough headroom — the
 *  OPTIONS round-trip + DNS + TLS + POST routinely takes 1-3s depending on
 *  network conditions. 1500ms was too tight and caused spurious AbortErrors. */
const INIT_TIMEOUT_MS = 5000;

export async function fetchInitConfig(
  embedId: string | null,
  apiBase: string,
  disableExperiments?: boolean,
): Promise<Record<string, any>> {
  if (!embedId) return {};

  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(new DOMException('Init fetch timed out', 'TimeoutError')),
    INIT_TIMEOUT_MS,
  );

  try {
    const base = apiBase.replace(/\/$/, '');
    // Build the init body conditionally: when disableExperiments is true, omit
    // distinct_id entirely (visitor is not bucketed into any A/B variant) and
    // send disable_experiments: true so the backend skips bandit resolution.
    const initBody: Record<string, unknown> = {
      embed_id: embedId,
      page_url: location.href,
      page_title: document.title,
    };
    if (disableExperiments) {
      initBody.disable_experiments = true;
    } else {
      initBody.distinct_id = getOrCreateDistinctId();
    }
    const resp = await fetch(`${base}/api/v1/embed/init/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(initBody),
      signal: controller.signal,
    });

    if (!resp.ok) {
      throw new EmbedInitError(
        `init failed: ${resp.status}`,
        reasonForStatus(resp.status),
        resp.status,
      );
    }
    let data: any;
    try {
      data = await resp.json();
    } catch (parseError) {
      throw new EmbedInitError(
        `init response was not valid JSON: ${parseError}`,
        'bad_response',
        resp.status,
      );
    }
    // Promote the top-level runtime fields onto the merged config so
    // the customer's HTML snippet only needs ``embedId`` — backend
    // URL, auth token, org_id, and agent_id all flow from the init
    // response. The branding payload (``data.config``) is run through
    // ``normalizeServerConfig`` exactly as before.
    const runtime: Record<string, any> = {};
    if (typeof data.token === 'string' && data.token) runtime.token = data.token;
    // Per-session embed token — preferred over the legacy global token.
    // Carries the embed config server-side, so REST calls under this auth
    // are org-scoped. See ChatEmbedConfig.sessionToken for details.
    if (typeof data.session_token === 'string' && data.session_token) {
      runtime.sessionToken = data.session_token;
    }
    if (typeof data.base_url === 'string' && data.base_url) runtime.baseUrl = data.base_url;
    if (typeof data.socket_url === 'string' && data.socket_url) runtime.socketUrl = data.socket_url;
    if (data.org_id !== undefined && data.org_id !== null) runtime.org_id = String(data.org_id);
    if (data.agent_id !== undefined && data.agent_id !== null) runtime.agent_id = String(data.agent_id);
    // Capture experiment assignments from the init response. The backend
    // returns an array of { experiment, variant, variant_label } objects
    // when the visitor has been bucketed. May be absent or empty on
    // backends that have not deployed the bandit yet.
    if (Array.isArray(data.experiments) && data.experiments.length > 0) {
      runtime.experiments = data.experiments as ExperimentAssignment[];
    }
    // The voice block is only kept when the hub sent one, so other callers see no new key.
    const voiceInit = parseVoiceInit(data);
    if (data.ai_paused || data.ai_paused_reason) runtime.aiPaused = true;
    if (voiceInit) runtime.voiceInit = voiceInit;
    return { ...runtime, ...normalizeServerConfig(data.config || {}) };
  } catch (e) {
    // Normalize everything into EmbedInitError so callers have one shape to
    // branch on. An AbortError/TimeoutError here is our own abort controller
    // firing; anything else that is not already typed is a transport failure.
    const err =
      e instanceof EmbedInitError
        ? e
        : isAbortLike(e)
          ? new EmbedInitError('init fetch timed out', 'timeout')
          : new EmbedInitError(
              e instanceof Error ? e.message : String(e),
              'network',
            );
    // eslint-disable-next-line no-console
    console.error(
      `[Memox] /embed/init failed (${err.reason}) — the chat widget will not be mounted.`,
      err,
    );
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

/** True for the DOMException our AbortController raises on timeout. */
function isAbortLike(e: unknown): boolean {
  return (
    typeof e === 'object' &&
    e !== null &&
    'name' in e &&
    ((e as { name?: string }).name === 'AbortError' ||
      (e as { name?: string }).name === 'TimeoutError')
  );
}


/**
 * Convert ``snake_case`` to ``camelCase``.
 */
function snakeToCamelKey(key: string): string {
  return key.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
}

/**
 * Bridge the server's snake_case wire format onto the widget's
 * camelCase config keys so the boot AND live-update paths pick up
 * dashboard-saved settings without field-by-field mappings.
 *
 * Strategy:
 *   • Top-level keys are aliased to their camelCase equivalents
 *     (``welcome_message`` → ``welcomeMessage``, etc.). Both shapes
 *     are kept on the output so legacy code that still reads the
 *     snake_case key keeps working.
 *   • Nested objects are NOT recursively camelized — components like
 *     ``applyTheme`` already accept both shapes via tolerant key
 *     readers, and ``launcher`` / ``attractors`` are passed straight
 *     through to existing snake_case-aware mounters. Recursive
 *     conversion was rewriting the ``theme`` block and breaking
 *     ``applyTheme`` reads.
 *
 * Special-cased: ``lead_capture`` arrives as ``{enabled, mandatory}``
 * but the widget's ``leadCapture`` is a boolean. Extract ``enabled``
 * to ``leadCapture`` and keep the full object on ``leadCaptureConfig``
 * for callers that need ``mandatory``.
 */
export function normalizeServerConfig(serverConfig: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = { ...serverConfig };

  for (const [k, v] of Object.entries(serverConfig)) {
    if (k.includes('_')) {
      const camel = snakeToCamelKey(k);
      // Don't clobber an existing camelCase value supplied by another
      // path (e.g. local config merged in earlier).
      if (!(camel in out)) out[camel] = v;
    }
  }

  if (serverConfig.lead_capture && typeof serverConfig.lead_capture === 'object') {
    out.leadCaptureConfig = serverConfig.lead_capture;
    out.leadCapture = !!serverConfig.lead_capture.enabled;
  }

  // Dashboard persists theme tokens in snake_case (``user_bubble``,
  // ``bot_avatar_svg_color``, etc.) into the JSON column, but every
  // widget UI component reads them in camelCase (``theme.userBubble``).
  // ``applyTheme`` accepts both via its tolerant ``pick()``, but the
  // inline reads in message-bubble / index.ts don't. Camelize the
  // ``theme`` block while preserving the snake_case keys so applyTheme's
  // existing branch logic (``hasServerKeys``) keeps working — both
  // shapes live side-by-side on the same object.
  if (serverConfig.theme && typeof serverConfig.theme === 'object' && !Array.isArray(serverConfig.theme)) {
    out.theme = camelizeTopLevel(serverConfig.theme as Record<string, any>);
  }
  return out;
}

/**
 * Add camelCase aliases for snake_case keys on a single-level object
 * without mutating the original. Used to bridge the dashboard's
 * snake_case ``theme_overrides`` JSON to the widget's camelCase reads.
 */
function camelizeTopLevel(obj: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = { ...obj };
  for (const [k, v] of Object.entries(obj)) {
    if (k.includes('_')) {
      const camel = snakeToCamelKey(k);
      if (!(camel in out)) out[camel] = v;
    }
  }
  return out;
}

const DEFAULT_MAX_CALL_SECONDS = 180;

/**
 * Read the ``voice`` block of an /embed/init response. Returns null when the
 * block or its websocket URL is absent. ``widget`` and ``recorded`` are strict
 * booleans: anything other than ``true`` is false.
 */
export function parseVoiceInit(data: Record<string, any>): VoiceInit | null {
  const v = data?.voice;
  if (!v || typeof v !== 'object') return null;
  if (typeof v.voice_ws_url !== 'string' || !v.voice_ws_url) return null;
  const max = Number(v.max_call_seconds);
  return {
    wsUrl: v.voice_ws_url,
    // A missing or non-positive cap would show a 0:00 countdown: use the hub's default.
    maxCallSeconds: Number.isFinite(max) && max > 0 ? max : DEFAULT_MAX_CALL_SECONDS,
    widget: v.widget === true,
    recorded: v.recorded === true,
  };
}

/**
 * Fresh init POST (same URL, headers, body and timeout as ``fetchInitConfig``)
 * used to mint a new voice ws URL per call. Never throws: null on any failure.
 */
export async function fetchVoiceInit(
  embedId: string,
  apiBase: string,
  get?: TicketProvider,
): Promise<VoiceInit | null> {
  const ticket = get && await readTicket(get);
  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(new DOMException('Init fetch timed out', 'TimeoutError')),
    INIT_TIMEOUT_MS,
  );
  try {
    const base = apiBase.replace(/\/$/, '');
    const resp = await fetch(`${base}/api/v1/embed/init/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        embed_id: embedId,
        riley_ticket: ticket,
        page_url: location.href,
        page_title: document.title,
        distinct_id: getOrCreateDistinctId(),
      }),
      signal: controller.signal,
    });
    if (!resp.ok) return null;
    return parseVoiceInit(await resp.json());
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}
