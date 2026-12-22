/** The browser the user agent names, or Chrome when it names neither. */
export function getBrowserName(): "Chrome" | "Firefox" {
  if (window.navigator.userAgent.includes("Chrome")) {
    return "Chrome";
  } else if (window.navigator.userAgent.includes("Firefox")) {
    return "Firefox";
  }
  return "Chrome";
}
