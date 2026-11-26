/**
 * First-touch acquisition attribution. An inline script in _app.tsx stores
 * the visitor's first utm_source/ref (or external referrer host) and
 * utm_campaign in the `ms_src` cookie; registration copies it onto the user.
 */

export const ATTRIBUTION_COOKIE = "ms_src";

export interface SignupAttribution {
  source: string | null;
  campaign: string | null;
}

function clean(value: string | undefined): string | null {
  if (!value) return null;
  const v = value.trim().toLowerCase().replace(/[^a-z0-9._\-]/g, "").slice(0, 100);
  return v || null;
}

/** Read the attribution cookie (`source|campaign`, URI-encoded). */
export function getSignupAttribution(req: Request): SignupAttribution {
  const cookie = req.headers.get("cookie") ?? "";
  const match = cookie.match(/(?:^|;\s*)ms_src=([^;]+)/);
  if (!match) return { source: null, campaign: null };
  let raw = "";
  try {
    raw = decodeURIComponent(match[1]);
  } catch {
    return { source: null, campaign: null };
  }
  const [source, campaign] = raw.split("|");
  return { source: clean(source), campaign: clean(campaign) };
}

/**
 * Client script (inlined in <head>): record first touch only, and only when
 * there's something to record — direct visits leave the cookie unset so a
 * later tagged visit can still claim it.
 */
export const ATTRIBUTION_SCRIPT =
  `try{if(!/(?:^|; )ms_src=/.test(document.cookie)){var p=new URLSearchParams(location.search),s=p.get("utm_source")||p.get("ref")||"",c=p.get("utm_campaign")||"";if(!s&&document.referrer){var h=new URL(document.referrer).hostname;if(h&&h!==location.hostname)s=h.replace(/^www\\./,"")}if(s)document.cookie="ms_src="+encodeURIComponent(s+"|"+c)+";path=/;max-age=7776000;samesite=lax"}}catch(e){}`;
