/**
 * Links attached to projects and issues. Each entry is a plain string in the
 * `links:` frontmatter list, either a bare URL or a markdown link with a
 * title — `[Cutover plan](https://docs.google.com/…)` — so it stays readable
 * in Obsidian's properties panel and in any text editor.
 */

export interface LinkInfo {
  url: string;
  title?: string;
  /** What the URL points at, e.g. "Google Doc", "GitHub PR", or "Link". */
  kind: string;
}

const MD_LINK = /^\[([^\]]*)\]\((\S+?)\)$/;

export function parseLink(entry: string): LinkInfo {
  const s = entry.trim();
  const m = s.match(MD_LINK);
  const url = m ? m[2] : s;
  const title = m?.[1].trim() || undefined;
  return { url, title, kind: linkKind(url) };
}

export function formatLink(url: string, title?: string): string {
  const u = url.trim();
  const t = title?.replace(/[[\]\n]/g, " ").trim();
  return t ? `[${t}](${u})` : u;
}

/** The URL part of a link entry, for de-duplication and removal. */
export const linkUrl = (entry: string) => parseLink(entry).url;

const KINDS: [RegExp, string][] = [
  [/docs\.google\.com\/document\//, "Google Doc"],
  [/docs\.google\.com\/spreadsheets\//, "Google Sheet"],
  [/docs\.google\.com\/presentation\//, "Google Slides"],
  [/docs\.google\.com\/forms\//, "Google Form"],
  [/(drive|docs)\.google\.com\//, "Google Drive"],
  [/github\.com\/[^/]+\/[^/]+\/pull\//, "GitHub PR"],
  [/github\.com\/[^/]+\/[^/]+\/issues\//, "GitHub issue"],
  [/github\.com\//, "GitHub"],
  [/gitlab\.[^/]+\/.*\/merge_requests\//, "GitLab MR"],
  [/figma\.com\//, "Figma"],
  [/\.slack\.com\//, "Slack"],
  [/notion\.(so|site)\//, "Notion"],
  [/atlassian\.net\/wiki\/|confluence/, "Confluence"],
  [/atlassian\.net\/browse\/|jira/, "Jira"],
  [/linear\.app\//, "Linear"],
  [/miro\.com\//, "Miro"],
  [/loom\.com\//, "Loom"],
  [/(sharepoint\.com|onedrive\.live\.com|office\.com)/, "Office"],
  [/dropbox\.com\//, "Dropbox"],
];

export function linkKind(url: string): string {
  for (const [re, kind] of KINDS) if (re.test(url)) return kind;
  return "Link";
}

/** A short human label: the title if there is one, else the URL without its scheme. */
export function linkLabel(l: LinkInfo, max = 48): string {
  if (l.title) return l.title;
  const bare = l.url.replace(/^https?:\/\/(www\.)?/, "");
  return bare.length > max ? bare.slice(0, max - 1) + "…" : bare;
}
