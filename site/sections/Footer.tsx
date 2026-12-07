import { links } from "../content";

export function Footer() {
  return (
    <footer className="site-footer">
      <span>Reviewonator. AI review, human decision.</span>
      <nav aria-label="More about Reviewonator">
        <a href={links.repository}>GitHub</a>
        <a href={links.features}>Feature guide</a>
        <a href={links.changelog}>Changelog</a>
        <a href={links.license}>MIT License</a>
      </nav>
      <span>This page sets no cookies and tracks nothing.</span>
    </footer>
  );
}
