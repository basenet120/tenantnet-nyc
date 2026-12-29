/**
 * Safari keeps a picture of every page it has left, and shows it while a finger swipes back or
 * forward to that page: after signing out as well, with the post or the messages that were on it.
 * With this header an answer makes it drop those of the whole site (Safari 17 and later,
 * https://webkit.org/b/251766). Every browser on an iPhone is Safari inside.
 *
 * Others are not sent it. It empties a browser's cache, over which Chrome can stand still for
 * seconds, and the pictures that Chrome keeps on some telephones stay where they are.
 */
export function dropPictures(request?: Request): Record<string, string> {
  const browser = request?.headers.get("user-agent") ?? "";
  return /AppleWebKit\//.test(browser) && !/Chrome\//.test(browser) ? { "Clear-Site-Data": '"cache"' } : {};
}
