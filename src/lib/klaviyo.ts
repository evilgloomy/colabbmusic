/**
 * Klaviyo, called straight from the browser with the public site ID.
 *
 * No Supabase in between, and no popup: the onsite script is loaded only for
 * visitors who accepted the cookie banner, and the `kl_forms_off` cookie is
 * set first so Klaviyo's signup forms and teasers never open. The site's own
 * inline "Letters from Cola's World" form is the only capture point.
 *
 * - Signup: Create Client Subscription -> Newsletter list (double opt-in,
 *   which starts the Welcome Series once the visitor confirms).
 * - Browsing: klaviyo.js records Active on Site and, via `trackKlaviyo`,
 *   Viewed Product, which feeds the browse-abandonment flow.
 */

const KLAVIYO_COMPANY_ID =
  (import.meta.env.VITE_KLAVIYO_COMPANY_ID as string | undefined)?.trim() || "Ub5rUA";
const KLAVIYO_NEWSLETTER_LIST_ID =
  (import.meta.env.VITE_KLAVIYO_NEWSLETTER_LIST_ID as string | undefined)?.trim() || "W4HPNP";
const KLAVIYO_REVISION = "2026-10-15";
const IDENTIFIED_EMAIL_KEY = "cola_klaviyo_email";

type KlaviyoQueue = {
  push: (...args: unknown[]) => void;
  identify?: (props: Record<string, unknown>) => Promise<unknown>;
  track?: (event: string, props?: Record<string, unknown>) => Promise<unknown>;
};

declare global {
  interface Window {
    klaviyo?: KlaviyoQueue;
    _klOnsite?: unknown[];
  }
}

let onsiteLoaded = false;

function readStoredEmail(): string | null {
  try {
    return localStorage.getItem(IDENTIFIED_EMAIL_KEY);
  } catch {
    return null;
  }
}

function storeEmail(email: string) {
  try {
    localStorage.setItem(IDENTIFIED_EMAIL_KEY, email);
  } catch {
    /* storage unavailable */
  }
}

/** Official klaviyo.js loader stub, so calls made before the script loads are queued. */
function installKlaviyoStub() {
  if (window.klaviyo) return;
  window._klOnsite = window._klOnsite || [];
  try {
    window.klaviyo = new Proxy({} as KlaviyoQueue, {
      get: (_target, key: string) =>
        key === "push"
          ? (...args: unknown[]) => window._klOnsite!.push(...args)
          : (...args: unknown[]) => {
              const callback = typeof args[args.length - 1] === "function" ? args.pop() : undefined;
              return new Promise((resolve) => {
                window._klOnsite!.push([
                  key,
                  ...args,
                  (result: unknown) => {
                    (callback as ((r: unknown) => void) | undefined)?.(result);
                    resolve(result);
                  },
                ]);
              });
            },
    });
  } catch {
    const queue = (window._klOnsite = window._klOnsite || []) as unknown as KlaviyoQueue;
    queue.push = (...args: unknown[]) => (window._klOnsite as unknown[]).push(...args);
    window.klaviyo = queue;
  }
}

/**
 * Load Klaviyo onsite tracking. Call only after the visitor accepts cookies.
 * Signup forms stay off via the `kl_forms_off` cookie.
 */
export function initKlaviyoOnsite() {
  if (onsiteLoaded || typeof window === "undefined") return;
  onsiteLoaded = true;

  document.cookie = "kl_forms_off=true; path=/; SameSite=Lax";
  installKlaviyoStub();

  const s = document.createElement("script");
  s.async = true;
  s.type = "text/javascript";
  s.src = `https://static.klaviyo.com/onsite/js/klaviyo.js?company_id=${encodeURIComponent(KLAVIYO_COMPANY_ID)}`;
  document.head.appendChild(s);

  const knownEmail = readStoredEmail();
  if (knownEmail) {
    void window.klaviyo?.identify?.({ email: knownEmail });
  }
}

export function isKlaviyoOnsiteLoaded() {
  return onsiteLoaded;
}

/** Send an onsite event. No-op unless tracking was enabled after consent. */
export function trackKlaviyo(event: string, properties: Record<string, unknown> = {}) {
  if (!onsiteLoaded) return;
  void window.klaviyo?.track?.(event, properties);
}

/**
 * Subscribe an email to the Klaviyo Newsletter list from the browser.
 * Also remembers the email so later browsing in this browser (when tracking
 * is allowed) is tied to the same profile.
 */
export async function subscribeToKlaviyoNewsletter(
  email: string,
  options: { source?: string; locale?: string } = {},
): Promise<void> {
  const normalized = email.trim().toLowerCase();
  const res = await fetch(
    `https://a.klaviyo.com/client/subscriptions?company_id=${encodeURIComponent(KLAVIYO_COMPANY_ID)}`,
    {
      method: "POST",
      headers: {
        revision: KLAVIYO_REVISION,
        accept: "application/vnd.api+json",
        "content-type": "application/vnd.api+json",
      },
      body: JSON.stringify({
        data: {
          type: "subscription",
          attributes: {
            custom_source: options.source
              ? `colabbmusic.com ${options.source}`
              : "colabbmusic.com",
            profile: {
              data: {
                type: "profile",
                attributes: {
                  email: normalized,
                  ...(options.locale ? { locale: options.locale } : {}),
                  subscriptions: {
                    email: { marketing: { consent: "SUBSCRIBED" } },
                  },
                },
              },
            },
          },
          relationships: {
            list: { data: { type: "list", id: KLAVIYO_NEWSLETTER_LIST_ID } },
          },
        },
      }),
    },
  );

  if (!res.ok) {
    throw new Error(`klaviyo subscription failed: ${res.status}`);
  }

  storeEmail(normalized);
  if (onsiteLoaded) {
    void window.klaviyo?.identify?.({ email: normalized });
  }
}
