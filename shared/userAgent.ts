/** A readable name for a signed-in device, from its user agent. Good enough to recognise a device, not to identify it. */
export type DeviceInfo = {
  kind: "phone" | "tablet" | "desktop";
  os: string | null;
  browser: string | null;
};

export function parseUserAgent(ua: string | null | undefined): DeviceInfo {
  const v = ua ?? "";
  const os = /iPad/.test(v) ? "iPadOS"
    : /iPhone|iPod/.test(v) ? "iOS"
    : /Android/.test(v) ? "Android"
    : /CrOS/.test(v) ? "ChromeOS"
    : /Windows/.test(v) ? "Windows"
    : /Mac OS X|Macintosh/.test(v) ? "macOS"
    : /Linux/.test(v) ? "Linux"
    : null;
  const browser = /Edg(e|A|iOS)?\//.test(v) ? "Edge"
    : /SamsungBrowser\//.test(v) ? "Samsung Internet"
    : /OPR\/|Opera/.test(v) ? "Opera"
    : /Firefox\/|FxiOS\//.test(v) ? "Firefox"
    : /Chrome\/|CriOS\//.test(v) ? "Chrome"
    : /Safari\//.test(v) ? "Safari"
    : null;
  const kind = /iPad|Tablet/.test(v) || (/Android/.test(v) && !/Mobile/.test(v)) ? "tablet"
    : /Mobi|iPhone|iPod|Android/.test(v) ? "phone"
    : "desktop";
  return { kind, os, browser };
}
