/** Installs rich Markdown for the web app: highlighting, figures, charts, blocks and embeds. */
import hljs from "../../../../zen/export-assets/highlight.837a6fa5.js";
import { installRichMarkdown } from "../components/transcript/Markdown";
import { embedHtml, imageHtml, richExtensions } from "./blocks";
import { enhance, startRichContent } from "./enhance";

// Tool cards and code blocks look the highlighter up here, as on the HTML export page.
Object.assign(globalThis, { hljs });
installRichMarkdown({ extensions: richExtensions, embedHtml, imageHtml, enhance });
startRichContent();
