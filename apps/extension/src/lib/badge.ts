export async function updateActionBadge(pendingCount: number): Promise<void> {
  await chrome.action.setBadgeText({ text: pendingCount > 0 ? String(pendingCount) : "" });
  if (pendingCount > 0) {
    await chrome.action.setBadgeBackgroundColor({ color: "#7C5CFF" });
    await chrome.action.setBadgeTextColor?.({ color: "#FFFFFF" });
  }
}
