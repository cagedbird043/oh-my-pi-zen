import { describe, expect, it } from "bun:test";
import { plainRows } from "../../src/testing/cells";
import {
	holdPartialTableRow,
	repairOrphanClosingFence,
	type MarkdownOptions,
	renderMarkdown,
	renderMarkdownFrame,
	speculativeStreamingSource,
} from "../../src/text/markdown";
import { visibleWidth } from "../../src/text/width";
import { loadThemeSync } from "../../src/theme";

const theme = loadThemeSync("dark");
const stream: MarkdownOptions = { theme, paddingX: 1, stream: true };
const stable = (source: string, options: Partial<MarkdownOptions> = {}): number =>
	renderMarkdownFrame(source, 40, { ...stream, ...options }).stable;
const streamed = (source: string, width: number): string[] => renderMarkdown(source, width, { theme, stream: true });

const DOCUMENTS = [
	"## Streaming\n\nSome **bold text** and a list:\n\n- one\n- two\n\n" +
		"| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n\n```ts\nconst x = 1;\nconst y = 2;\n```\n\nDone.",
	"Intro paragraph that is long enough to wrap at narrow widths.\n\n* loose one\n\n* loose two\n\n  continuation\n\n" +
		"> quoted **text**\n> continues\n\n1. first\n2. second\n\n" +
		"Math $x^2$ and [a link](https://example.com/path).\n\n$$\na + b\n$$\n\nTitle\n=====\n\nFinal words.",
	"Code that wraps at narrow widths:\n\n```ts\nconst greeting = `a template literal\n" +
		"that spans lines`; // and a comment long enough to wrap at twenty columns\n/* a block comment\n   across lines */\n" +
		"function add(a: number, b: number): number {\n\treturn a + b;\n}\n```\n\n" +
		'~~~py\ndef f():\n    return """doc\nstring"""\n~~~~\n\n' +
		"````md\n```\na nested fence stays code\n```\n````\n\n```\nbare fence content\nmore bare content\n```\n\n" +
		'```mermaid\ngraph TD\nA-->B\n```\n\n```svg\n<svg width="10" height="10">\n<rect width="10" height="10"/>\n</svg>\n```\n\nDone.',
	"```js\nconsole.log('a document that opens with a fence');\nconsole.log(2);\n```\n\nAfter.",
	// A fence that interrupts the paragraph before it, with no blank line between them.
	"Here is the code, right below this line:\n```ts\nconst a = 1;\nconst b = 2;\n```\nDone.",
	'A reply that ends inside its code:\n\n```rust\nfn main() {\n    let s = "a string long enough to wrap at narrow widths";\n    println!("{}", s);\n}',
	// A bare fence after prose, then a heading and a table: the finished document drops it as an orphan closer.
	"Report follows.\n\n```\n## Summary\n\n| a | b |\n|---|---|\n| 1 | 2 |",
	// Rich blocks: an opener interrupting a paragraph, a colon line in a fence in the body, a tab group growing.
	"Intro paragraph.\n:::note Heads up\nBody with `code`.\n\n```sh\n:::\n```\n:::\n\n:::tab One\nfirst\n:::\n\n:::tab Two\nsecond\n:::\n\nAfter the tabs.",
];

describe("stable prefix", () => {
	const cases = DOCUMENTS.flatMap((document, index) => [20, 40, 80].map(width => [index, width, document] as const));
	it.each(cases)("never changes a stable row as document %i grows (width %i)", (_, width, document) => {
		const final = renderMarkdown(document, width, { ...stream, stream: false });
		let stableSeen = 0;
		for (let length = 1; length <= document.length; length++) {
			const frame = renderMarkdownFrame(document.slice(0, length), width, stream);
			expect(frame.stable).toBeLessThanOrEqual(frame.rows.length);
			// Every stable row is already the row the finished document shows.
			expect(frame.rows.slice(0, frame.stable)).toEqual(final.slice(0, frame.stable));
			stableSeen = Math.max(stableSeen, frame.stable);
		}
		expect(stableSeen).toBeGreaterThan(0);
	});

	it("settles everything before the block being written, and the finished lines of an open fence", () => {
		const frame = renderMarkdownFrame("# Title\n\nFirst paragraph.\n\nSecond par", 40, stream);
		expect(plainRows(frame.rows)).toEqual([" Title", "", " First paragraph.", "", " Second par"]);
		expect(frame.stable).toBe(4);
		const fence = renderMarkdownFrame("Intro.\n\n```ts\nconst a = 1;\nconst b = 2;\nconst c", 40, stream);
		expect(plainRows(fence.rows)).toEqual([
			" Intro.",
			"",
			" ```ts",
			"   const a = 1;",
			"   const b = 2;",
			"   const c",
			" ```",
		]);
		expect(fence.stable).toBe(5);
	});

	it.each([
		// A later item could still continue the list.
		["- one\n- two\n\n", 0],
		["- one\n- two\n\nNext", 3],
		// A following line could still turn the paragraph into a heading.
		["Title\n=", 0],
		["```ts\nconst a = 1;\nconst b", 2],
		["```ts", 0],
		// A fence that interrupts a paragraph ends it: the paragraph and the blank row after it settle too.
		["Intro.\n```ts\nconst a = 1;\nconst b", 4],
		["Intro.\n```ts", 0],
		// Fences whose finished form may draw differently.
		["```\na\nb\nc", 0],
		["```mermaid\na\nb\nc", 0],
		["```svg\na\nb\nc", 0],
		// A later `+++ ` header names the file in the opening row.
		["```diff\n--- a/x.ts\n+++ b/x.ts\n@@", 0],
		// The finished document may drop a bare fence and join the paragraph with the text after it.
		["Report follows.\n```\nmore of the report", 0],
	])("settles %j up to row %i", (source, rows) => {
		expect(stable(source, { mermaid: true })).toBe(rows);
	});

	it("counts the top padding as stable and nothing without streaming", () => {
		expect(stable("a\n\nb", { paddingY: 2 })).toBe(4);
		expect(stable("a\n\nb", { paddingY: 2, stream: false })).toBe(0);
	});
});

/** Rows already handed to scrollback must still match, even on single-character appends. */
function appendFrames(document: string, width = 80, options = stream): readonly string[] {
	const final = renderMarkdown(document, width, { ...options, stream: false });
	let published: string[] = [];
	for (let end = 1; end <= document.length; end++) {
		const frame = renderMarkdownFrame(document.slice(0, end), width, options);
		expect(frame.stable).toBeLessThanOrEqual(frame.rows.length);
		expect(frame.rows.slice(0, published.length)).toEqual(published);
		expect(frame.rows.slice(0, frame.stable)).toEqual(final.slice(0, frame.stable));
		if (frame.stable > published.length) published = frame.rows.slice(0, frame.stable);
	}
	return published;
}

describe("line settlement", () => {
	it("settles wrapped soft lines after a heading", () => {
		const prose = Array.from({ length: 8 }, (_, i) => `LINE-${i + 1}: **粗体** and \`代码\` stay paired.`);
		const published = plainRows(appendFrames(`# Title\n${prose.join("\n")}`, 24));
		expect(published.join("\n")).toContain("LINE-6:");
		expect(published.join("\n")).not.toContain("LINE-7:");
	});

	it("settles ended code lines, preserving surrounding prose and omitting the synthetic border", () => {
		const source =
			"first prose\nsecond prose\n```ts\nconst literal = /\\(/;\nconst raw = String.raw`\\[`;\nconst end = 3;\nconst pending =";
		const published = plainRows(appendFrames(source));
		expect(published.join("\n")).toContain("second prose");
		expect(published.join("\n")).toContain("const end = 3;");
		expect(published.join("\n")).not.toContain("const pending");
		expect(published.filter(row => row.includes("```"))).toHaveLength(1);
	});

	it("publishes the final code body line as soon as its newline arrives", () => {
		const prefix = "```ts\nconst complete = 1;";
		expect(renderMarkdownFrame(prefix, 80, stream).stable).toBe(0);
		const frame = renderMarkdownFrame(`${prefix}\n`, 80, stream);
		expect(frame.stable).toBe(2);
		expect(plainRows(frame.rows).slice(frame.stable)).toEqual([" ```"]);
	});

	for (const [name, body] of [
		["late setext", "first line\nsecond line\nlast line\n=\n\nDone."],
		["table delimiter", "first line\nsecond line\n| a | b |\n|---|---|\n| 1 | 2 |\n\nDone."],
		["cross-line emphasis", "a **b\nc** d\nplain line\nlast line"],
		["cross-line link", "[x\ny](u)\nplain line\nlast line"],
		["cross-line code", "a `b\nc` d\nplain line\nlast line"],
		["list interruption", "first line\nsecond line\nthird line\n- item one\n- item two"],
		["closed fence before prose", "```ts\nconst x = /\\(/;\n```\nfirst line\nsecond line\nlast line"],
		["false tilde closer", "~~~~ts\nconst x = 1;\n~~~\nconst y = 2;\n~~~~~"],
		["false backtick closer", "```ts\nconst x = 1;\n```literal\nconst y = 2;\n`````"],
		["nested fence", "- item\n\n  ```ts\n  const x = 1;\n  const y = 2;\n  ```\n- next item"],
		["quoted fence", "> ```ts\n> const x = 1;\n> const y = 2;\n> ```"],
	] as const) {
		it(`keeps the same published rows through ${name}`, () => {
			appendFrames(`Intro.\n\n${body}`, 24, { ...stream, textStyle: "muted em" });
		});
	}

	for (const [open, close] of [
		["$$", "$$"],
		["\\[", "\\]"],
		["\\begin{align}", "\\end{align}"],
	] as const) {
		it(`holds a setext heading that could become a ${open} math block`, () => {
			const source = `Intro.\n\n${open}\n===\nfirst line\nsecond line\nthird line`;
			expect(plainRows(appendFrames(`${source}\n${close}\n\nDone.`)).join("\n")).toContain("Intro.");
			const frame = renderMarkdownFrame(source, 80, stream);
			expect(plainRows(frame.rows.slice(0, frame.stable))).toEqual([" Intro.", ""]);
		});
	}

	it("does not publish prose containing an open inline math span", () => {
		const open = "Intro.\n\nprefix \\(x\nsecond line\nthird line";
		const frame = renderMarkdownFrame(open, 80, stream);
		expect(plainRows(frame.rows.slice(0, frame.stable))).toEqual([" Intro.", ""]);
		appendFrames(`${open} \\)\n\nDone.`);
	});

	for (const info of ["", "\u00a0", "mermaid", "svg"]) {
		it(`holds code lines for info ${JSON.stringify(info)}`, () => {
			const frame = renderMarkdownFrame(
				`Intro.\n\n\`\`\`${info}\n# Heading\n| a | b |\n|---|---|\n| 1 | 2 |\npending`,
				80,
				{
					...stream,
					mermaid: true,
				},
			);
			expect(plainRows(frame.rows.slice(0, frame.stable))).toEqual([" Intro.", ""]);
		});
	}

	it("compares the exact ANSI bytes against closed fences across multiline syntax", () => {
		for (const [lang, code] of [
			["ts", "const text = `first\nsecond ${1 + 2}\nthird`;\n/* block\ncomment */\nconst end = 1;"],
			["py", "text = '''first\nsecond `tick`\nthird'''\nother = \"\"\"first\nsecond\nthird\"\"\"\nprint(text)"],
			[
				"rust",
				'fn main() {\n/* outer\n/* inner */\nend */\nlet text = r#"first\nsecond"#;\nprintln!("{}", text);\n}',
			],
			["go", "package main\n/* block\ncomment */\nfunc main() {\ntext := `first\nsecond`\nprintln(text)\n}"],
			["bash", "#!/bin/bash\ncat <<'EOF'\nfirst $literal\nsecond `tick`\nEOF\nprintf '%s\\n' \"done\""],
			["json", '{\n  "name": "value",\n  "items": [1,\n    2, 3],\n  "ok": true\n}'],
			["md", "# Heading\n\n**bold** and `code`\n```ts\nconst x = 1;\n```\n<!-- first\nsecond -->"],
		] as const) {
			const document = `~~~~${lang}\n${code}\n~~~~`;
			const published = appendFrames(document, 32, { ...stream, codeIndent: 0 });
			expect(published.length).toBeGreaterThan(code.split("\n").length);
		}
	});
});

describe("speculatively closed spans", () => {
	const prose = "Opening prose long enough to wrap across a couple of terminal rows here.";

	it.each([
		[`${prose} See [the docs](https://example.com/a/b`, `${prose} See [the docs](https://example.com/a/b)`],
		[`${prose} Value $\\frac{a+b}{c`, `${prose} Value $\\frac{a+b}{c}$`],
		[`${prose} Value \\(x^2 + \\sqr`, `${prose} Value \\(x^2 + \\)`],
		["- item\n- see [docs](https://ex", "- item\n- see [docs](https://ex)"],
		[`${prose} See [wiki](https://e.org/F_(m`, `${prose} See [wiki](https://e.org/F_(m))`],
		[`${prose} Value $$x^2$`, `${prose} Value $$x^2$$`],
		// Currency, escapes, images and code spans stay literal.
		...[
			`${prose} It costs $5 per mo`,
			`${prose} Escaped \\$x^2`,
			`${prose} Escaped \\[docs](https://ex`,
			`${prose} ![alt](https://ex`,
			`${prose} Code \`[docs](https://ex`,
			`${prose} Code \`$x^2`,
			`${prose} Code \`$x^2\` and`,
		].map(text => [text, text]),
	])("streams %j as the finished %j", (open, closed) => {
		expect(renderMarkdown(open, 60, { theme, stream: true })).toEqual(renderMarkdown(closed, 60, { theme }));
	});

	it.each([
		["Paid $5 and $\n\nValue $x^", "Paid $5 and $\n\nValue $x$"],
		["Value $x^\n\nNext", "Value $x^\n\nNext"],
		["Done.\n\n```md\nSee [docs](https://ex", "Done.\n\n```md\nSee [docs](https://ex"],
		["- item\n\n    ```md\n    See [docs](https://ex", "- item\n\n    ```md\n    See [docs](https://ex"],
		["    ```\n    code\n\nSee [docs](https://ex", "    ```\n    code\n\nSee [docs](https://ex)"],
	])("closes only the last block's span, outside open fences: %j", (source, closed) => {
		expect(speculativeStreamingSource(source)).toBe(closed);
	});

	it("handles consecutive blank lines, trailing blank lines, blockquotes, and single-block inputs in lastBlockStart", () => {
		expect(speculativeStreamingSource("Paid $5 and $\n\n\nValue $x^")).toBe("Paid $5 and $\n\n\nValue $x$");
		expect(speculativeStreamingSource("Value $x^\n\n")).toBe("Value $x^\n\n");
		expect(speculativeStreamingSource("> Quote $x^\n>\n> Next $y^")).toBe("> Quote $x^\n>\n> Next $y$");
		expect(speculativeStreamingSource("Value $x^")).toBe("Value $x$");
	});

	it("closes no span around words, streaming or closed", () => {
		for (const text of ["only with $$ ig, and unlike", "only with $$ ig, and on $$ closure"]) {
			expect(speculativeStreamingSource(text)).toBe(text);
		}
	});
});

describe("holdPartialTableRow", () => {
	const table = "Intro.\n\n| PR | Title |\n| --- | :-: |\n| #1 | one |";
	const bare = "PR | Title\n--- | ---\n#1 | one";
	const closedFence = "```ts\nx\n```\n\n";
	const indented = "    ```\n    code\n\n";

	it.each([
		// Drops only the growing row, keeping the newline before it.
		[`${table}\n| [#2](https://exa`, `${table}\n`],
		[`${table}\n`, `${table}\n`],
		[`${bare}\n#2 | tw`, `${bare}\n`],
		[`${closedFence}${table}\n| #2`, `${closedFence}${table}\n`],
		[`${indented}${table}\n| #2`, `${indented}${table}\n`],
		// Keeps pipe lines that are no table yet or sit inside an open fence.
		...[
			"| a |\n| b",
			"| a |\n| --- | -",
			"\n| a |\n| b",
			`\`\`\`md\n${table}\n| #2`,
			`~~~~\n\`\`\`\n~~~\n${table}\n| #2`,
		].map(text => [text, text]),
	])("holds %j as %j", (source, held) => {
		expect(holdPartialTableRow(source)).toBe(held);
	});

	it("only grows while a quoted table streams, whatever the chunk boundaries", () => {
		const source = "> | h |\n> | - |\n> | a |\n> | b |\n>\n> after";
		let sent = "";
		for (let length = 1; length <= source.length; length++) {
			const next = holdPartialTableRow(source.slice(0, length));
			expect(next.startsWith(sent)).toBe(true);
			sent = next;
		}
		expect(sent).toBe(source);
	});
});

describe("streaming tables", () => {
	it("keeps the rows above while the last row's open cell grows", () => {
		const table = "| PR | Title |\n| --- | --- |\n| [#1](https://example.com/pull/1) | short title |\n";
		const settled = plainRows(streamed(table, 60));
		for (const [partial, shown] of [
			["| [#2](https://example.com/pull/2", "#2 (https://example.com/pull/2)"],
			["| [#2](https://example.com/pull/2) | a much longer title than the others", "a much"],
		]) {
			const rows = plainRows(streamed(table + partial, 60));
			expect(rows.slice(0, settled.length - 1)).toEqual(settled.slice(0, -1));
			expect(rows.slice(settled.length - 1).some(row => row.includes(shown!))).toBe(true);
		}
	});

	it("holds the row's height while its open cell grows, then shows the cell whole", () => {
		const table = "| # | Name | Score |\n| --- | --- | --- |\n| 1 | black | 1.1 |\n| 2 | bright";
		const label = "green with a long label that wraps";
		const open = [" gr", " green", ` ${label}`].map(tail => plainRows(streamed(table + tail, 40)));
		expect(open.map(rows => rows.length)).toEqual([open[0]!.length, open[0]!.length, open[0]!.length]);
		expect(open[2]!.some(row => row.includes("…"))).toBe(true);
		const closed = plainRows(streamed(`${table} ${label} | 2.2 |`, 40));
		expect(closed.length).toBeGreaterThanOrEqual(open[0]!.length);
		const words = closed.join(" ").replace(/│/g, " ").split(/\s+/);
		expect(label.split(" ").every(word => words.includes(word))).toBe(true);
	});

	it("marks the held lines of a one-cell column in place, keeping the border column for wide glyphs", () => {
		const rows = plainRows(streamed("| a | b |\n| --- | --- |\n| 1 | 2 |\n| x<br>y<br>z | defgh", 12));
		expect(rows.slice(-4, -1)).toEqual(["│ x │ d │", "│ y │ e │", "│ z │ … │"]);
		const wide = plainRows(streamed("| a | bb |\n| --- | --- |\n| 1 | 22 |\n| x<br>y | 漢字漢", 12));
		expect(new Set(wide.map(row => visibleWidth(row))).size).toBe(1);
		expect(wide.slice(-3, -1)).toEqual(["│ x │ 漢 │", "│ y │ …  │"]);
	});

	it("measures a finished last row without its trailing newline", () => {
		const text = "| PR | Title |\n| --- | --- |\n| #1 | short |\n| #2 | a considerably longer finished title here |";
		expect(streamed(text, 80)).toEqual(renderMarkdown(text, 80, { theme }));
	});
});

describe("repairOrphanClosingFence", () => {
	const report = "Average Latency: 1,240 ms\n```\n\n### Status\n\n| A | B |\n| :--- | :--- |\n| x | y |";

	it("drops a bare closing fence with no opener before a heading and a table, keeping opened and matched fences", () => {
		expect(repairOrphanClosingFence(report)).toBe(report.replace("```\n", ""));
		const example = report.replace("Average Latency: 1,240 ms", "Example:");
		expect(repairOrphanClosingFence(example)).toBe(example);
		const matched = "text\n```\ncode\n```\n### H\n| A | B |\n| --- | --- |";
		expect(repairOrphanClosingFence(matched)).toBe(matched);
	});
});
