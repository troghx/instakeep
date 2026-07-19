export function instagramStoryContext(value) {
  try {
    const url = new URL(String(value || ""));
    if (!/(^|\.)instagram\.com$/i.test(url.hostname)) return null;

    const highlightMatch = url.pathname.match(/^\/stories\/highlights\/(\d+)\/?$/i);
    if (highlightMatch) {
      return { reelId: `highlight:${highlightMatch[1]}`, mediaId: "", username: "" };
    }

    const storyMatch = url.pathname.match(/^\/stories\/([A-Za-z0-9._]+)(?:\/(\d+))?\/?$/i);
    if (!storyMatch) return null;
    return { reelId: "", mediaId: storyMatch[2] || "", username: storyMatch[1] };
  } catch {
    return null;
  }
}
