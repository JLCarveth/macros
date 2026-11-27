import { type PageProps } from "$fresh/server.ts";
import { ATTRIBUTION_SCRIPT } from "../utils/attribution.ts";

const plausibleDomain = Deno.env.get("PLAUSIBLE_DOMAIN");
const plausibleEnabled = !!Deno.env.get("PLAUSIBLE_URL") && !!plausibleDomain;

export default function App({ Component }: PageProps) {
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>MacroScope</title>
        <link rel="stylesheet" href="/styles.css" />
        {/* Installable web app: home-screen icon, standalone window. */}
        <link rel="manifest" href="/manifest.webmanifest" />
        <meta name="theme-color" content="#16a34a" />
        <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-title" content="MacroScope" />
        {/* Remember the browser timezone so the server knows the user's "today". */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              `try{document.cookie="tz="+encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)+";path=/;max-age=31536000;samesite=lax"}catch(e){}`,
          }}
        />
        {/* First-touch signup attribution (utm_source / referrer). */}
        <script dangerouslySetInnerHTML={{ __html: ATTRIBUTION_SCRIPT }} />
{plausibleEnabled && (
          <script
            defer
            data-api="/api/event"
            data-domain={plausibleDomain}
            src="/js/script.js"
          />
        )}
      </head>
      <body class="bg-gray-50 min-h-screen">
        <Component />
      </body>
    </html>
  );
}
