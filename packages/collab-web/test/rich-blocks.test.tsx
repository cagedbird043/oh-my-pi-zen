/** Rich reply markup: streaming stays identical to one-shot rendering, and nothing remote loads by itself. */
import { afterAll, beforeAll, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
	type FrozenMarkdownPrefix,
	installRichMarkdown,
	Markdown,
	renderStreamingMarkdown,
} from "../src/components/transcript/Markdown";
import { embedHtml, imageHtml, richExtensions } from "../src/rich/blocks";

beforeAll(() => installRichMarkdown({ extensions: richExtensions, embedHtml, imageHtml, enhance: () => {} }));
afterAll(() => installRichMarkdown(undefined));

const render = (text: string): string => renderToStaticMarkup(<Markdown text={text} />);

const STREAM_DOCS = {
	callout: "Intro\n\n:::warning Back up\nfirst\n\n- a\n- b\n:::\n\nafter",
	"unclosed callout": "Intro\n\n:::note\none\n\ntwo\n\nthree",
	alert: "> [!TIP] Try\n> it\n\nafter\n\n> plain",
	"nested tabs": "::::tabs\n:::tab A\n```sh\na\n\nb\n```\n:::\n:::tab B\nb\n:::\n::::\n\nend",
	"implicit cards": ":::card One\n1\n:::\n\n:::card Two\n2\n:::\n\n:::note\nx\n:::\n\nend",
	"steps and stats": ":::steps\n- ✓ done\n- ○ todo\n:::\n\n:::stats\n- 10 ms → 5 ms · time\n:::\n\nend",
	details: "<details>\n<summary>More</summary>\n\nbody\n\n</details>\n\nend",
	embeds:
		'before\n\n<img src="a.png" alt="A">\n\n![b](https://x.test/b.png)\n\n<iframe src="https://x.test"></iframe>\n\nend',
};

it.each(Object.entries(STREAM_DOCS))("matches one-shot rendering at each streamed prefix: %s", (_name, doc) => {
	let prefix: FrozenMarkdownPrefix = { source: "", html: "" };
	for (let length = 1; length <= doc.length; length++) {
		const text = doc.slice(0, length);
		const streamed = renderStreamingMarkdown(text, prefix);
		expect(`<div class="tr-md">${streamed.html}</div>`).toBe(render(text));
		prefix = streamed.prefix;
	}
});

it("turns embeds into inert placeholders and keeps every other tag escaped", () => {
	const html = render(
		'<img src="https://spy.test/?q=1" onerror="alert(1)">\n\n![x](https://spy.test/2)\n\n<iframe src="https://spy.test"></iframe>\n\n<script>alert(1)</script>\n\n<b onclick=x>b</b>',
	);
	expect(html).not.toMatch(/<(?:img|iframe|script|b)\b/);
	expect(html.match(/class="rx-embed"/g)).toHaveLength(3);
});

it("escapes titles and marks steps, changes and the first tab", () => {
	expect(render(":::note <img src=x onerror=1>\nhi\n:::")).not.toMatch(/<img\b/);
	const steps = render(":::steps\n- ✓ one\n- ✗ two\n- [x] three\n- four\n:::");
	expect(steps.match(/rx-step-\w+/g)).toEqual(["rx-step-done", "rx-step-fail", "rx-step-done", "rx-step-todo"]);
	expect(steps).not.toMatch(/[✓✗]/);
	expect(render(":::stats\n- 1200 ms → 300 ms · load\n- 1 s → 300 ms · units\n:::").match(/[−+]\d+%/g)).toEqual([
		"−75%",
	]);
	const tabs = render("::::tabs\n:::tab A\na\n:::\n:::tab B\nb\n:::\n::::");
	expect(tabs.match(/aria-selected="\w+"/g)).toEqual(['aria-selected="true"', 'aria-selected="false"']);
	expect(tabs.match(/ hidden/g)).toHaveLength(1);
});
