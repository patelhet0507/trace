import { sanitizeRecordedUrl } from "../lib/url";
import type { NavigationTarget, ReplayTabInfo } from "../replay/service";

/**
 * Resolves when a tab finishes navigating. For an expected URL it waits for that
 * exact (sanitized) URL; with null it waits for the next completed page.
 */
export function createNavigationWaiter(
  getTab: (tabId: number) => Promise<ReplayTabInfo>,
): (tabId: number, expectedUrl: string | null, timeoutMs: number) => Promise<NavigationTarget> {
  return (tabId, expectedUrl, timeoutMs) =>
    new Promise<NavigationTarget>((resolve, reject) => {
      let settled = false;
      const expected = expectedUrl ? sanitizeRecordedUrl(expectedUrl) : null;

      const cleanup = () => {
        chrome.tabs.onUpdated.removeListener(onUpdated);
        clearTimeout(timer);
      };

      const finish = (tab: ReplayTabInfo) => {
        if (settled || !tab.url) return;
        if (tab.status && tab.status !== "complete") return;
        const url = sanitizeRecordedUrl(tab.url);
        if (expected && url !== expected) return;
        settled = true;
        cleanup();
        resolve({ url: tab.url, title: tab.title ?? "" });
      };

      const onUpdated = (
        updatedTabId: number,
        _changeInfo: { url?: string; status?: string; title?: string },
        tab: chrome.tabs.Tab,
      ) => {
        if (updatedTabId === tabId) finish(tab);
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error("navigation_timeout"));
      }, timeoutMs);

      chrome.tabs.onUpdated.addListener(onUpdated);
      void getTab(tabId).then(finish).catch(() => undefined);
    });
}
