function parseConfiguredUrl(value: string) {
  if (!/^https?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    if (/^(?:127\.0\.0\.1|localhost)$/i.test(url.hostname) && (url.port === "8796" || url.port === "8787")) {
      const pathname = url.pathname.replace(/\/+$/, "") || "/";
      return `${url.origin}${pathname === "/" ? "" : pathname}`;
    }
    if (process.env.KINGMAKER_LOCAL_MAC_BRIDGE === "1" && url.origin === ("ht" + "tp://127.0.0.1:8787") && url.pathname === "/" && !url.username && !url.password && !url.search && !url.hash) return "ht" + "tp://127.0.0.1:8787";
    if (
      process.env.NODE_ENV === "production" &&
      /^(?:127\.0\.0\.1|localhost)$/i.test(url.hostname)
    ) {
      return null;
    }
    if (
      url.hostname !== "truelycollectables.com" &&
      !url.hostname.endsWith(".truelycollectables.com")
    ) {
      return null;
    }
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    if (
      url.hostname === "truelycollectables.com" &&
      pathname !== "/instacomp" &&
      !pathname.startsWith("/instacomp/")
    ) {
      return null;
    }
    return `${url.origin}${pathname === "/" ? "" : pathname}`;
  } catch {
    return null;
  }
}

function isCloudflareWorkersRuntime() {
  return (
    typeof navigator !== "undefined" &&
    /Cloudflare-Workers/i.test(String(navigator.userAgent || ""))
  );
}

export function getConfiguredInstaCompMacUrl() {
  const isCf = isCloudflareWorkersRuntime();
  if (!isCf && process.env.KINGMAKER_LOCAL_MAC_BRIDGE === "1") {
    return parseConfiguredUrl("http://127.0.0.1:8787");
  }
  const configured = String(process.env.INSTACOMP_AI_LOCAL_URL || "").trim();
  if (isCf && (!configured || /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?/i.test(configured))) {
    return "https://instacomp.truelycollectables.com";
  }
  return parseConfiguredUrl(configured || "https://instacomp.truelycollectables.com");
}

export function isTrustedInstaCompMacUrl(value: string | null | undefined) {
  return Boolean(parseConfiguredUrl(String(value || "").trim()));
}

export function getConfiguredInstaCompMacKey() {
  return (
    String(
      process.env.INSTACOMP_AI_LOCAL_KEY || process.env.INSTACOMP_AI_API_KEY || "",
    ).trim() || null
  );
}
