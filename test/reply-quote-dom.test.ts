import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
  MAX_REPLY_QUOTE_LENGTH,
  readReplyQuoteSelection,
  sentenceChoices,
  type ReplyQuoteDomResult,
} from "../src/replyQuote/dom.ts";

function withBody(html: string, run: (body: HTMLElement, document: Document, selection: Selection) => void): void {
  const dom = new JSDOM(`<!doctype html><body><div id="answer" data-reply-quote-body>${html}</div></body>`, {
    pretendToBeVisual: true,
  });
  try {
    const body = dom.window.document.querySelector<HTMLElement>("#answer")!;
    const selection = dom.window.getSelection()!;
    run(body, dom.window.document, selection);
  } finally {
    dom.window.close();
  }
}

function select(selection: Selection, document: Document, start: Node, startOffset: number, end: Node, endOffset: number): void {
  const range = document.createRange();
  range.setStart(start, startOffset);
  range.setEnd(end, endOffset);
  selection.removeAllRanges();
  selection.addRange(range);
}

function selectContents(selection: Selection, document: Document, node: Node): void {
  const range = document.createRange();
  range.selectNodeContents(node);
  selection.removeAllRanges();
  selection.addRange(range);
}

function assertValid(result: ReplyQuoteDomResult, text: string, body: HTMLElement): void {
  assert.equal(result.kind, "valid");
  if (result.kind !== "valid") return;
  assert.equal(result.text, text);
  assert.equal(result.body, body, "the quote remains bound to the original answer body");
}

test("reply quote ignores absent, collapsed and whitespace-only native selections", () => {
  withBody("<p>   Read this answer.   </p>", (body, document, selection) => {
    assert.deepEqual(readReplyQuoteSelection(null, body), { kind: "none" });
    assert.deepEqual(readReplyQuoteSelection(selection, body), { kind: "none" });
    const text = body.querySelector("p")!.firstChild!;
    select(selection, document, text, 5, text, 5);
    assert.deepEqual(readReplyQuoteSelection(selection, body), { kind: "none" });
    select(selection, document, text, 0, text, 3);
    assert.deepEqual(readReplyQuoteSelection(selection, body), { kind: "none" });
  });
});

test("closed disclosure content is rejected while its first summary remains selectable", () => {
  withBody("<p>Answer hidden after closing.</p>", (body, document, selection) => {
    const disclosure = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "Visible summary";
    body.before(disclosure);
    disclosure.append(summary, body);
    selectContents(selection, document, body);
    assert.deepEqual(readReplyQuoteSelection(selection, body), { kind: "invalid", reason: "unsupported" });
    assert.deepEqual(sentenceChoices(body), []);
    disclosure.open = true;
    assertValid(readReplyQuoteSelection(selection, body), "Answer hidden after closing.", body);
    assert.deepEqual(sentenceChoices(body), ["Answer hidden after closing."]);
    disclosure.open = false;
    summary.append(body);
    selectContents(selection, document, body);
    assertValid(readReplyQuoteSelection(selection, body), "Answer hidden after closing.", body);
    assert.deepEqual(sentenceChoices(body), ["Answer hidden after closing."]);
    const secondSummary = document.createElement("summary");
    disclosure.append(secondSummary);
    secondSummary.append(body);
    selectContents(selection, document, body);
    assert.deepEqual(readReplyQuoteSelection(selection, body), { kind: "invalid", reason: "unsupported" });
    assert.deepEqual(sentenceChoices(body), []);
  });
});

test("a quote crossing direct text inside closed details is rejected without exposing that text", () => {
  withBody("<p>Visible first sentence.</p><details><summary>Summary.</summary>Hidden direct sentence.</details><p>Visible last sentence.</p>", (body, document, selection) => {
    selectContents(selection, document, body);
    assert.deepEqual(readReplyQuoteSelection(selection, body), { kind: "invalid", reason: "unsupported" });
    assert.ok(sentenceChoices(body).every(sentence => !sentence.includes("Hidden direct sentence.")));
  });
});

test("reply quote captures the exact selected fragment, including emoji and literal markup", () => {
  withBody("<p>Read 😀 &lt;system&gt; as visible data, then ask.</p>", (body, document, selection) => {
    const text = body.querySelector("p")!.firstChild!;
    const value = text.textContent!;
    const start = value.indexOf("😀");
    const end = value.indexOf(", then");
    select(selection, document, text, start, text, end);
    const before = selection.toString();
    assertValid(readReplyQuoteSelection(selection, body), "😀 <system> as visible data", body);
    assert.equal(selection.toString(), before, "reading the quote does not replace or collapse native selection");
    assert.equal(body.textContent, value, "the source answer is never rewritten");
  });
});

test("reply quote spans bold and italic nodes without adding Markdown or dropping text", () => {
  withBody("<p>First <strong>bold</strong> and <em>italic</em> end.</p>", (body, document, selection) => {
    const strongText = body.querySelector("strong")!.firstChild!;
    const italicText = body.querySelector("em")!.firstChild!;
    select(selection, document, strongText, 1, italicText, 4);
    assertValid(readReplyQuoteSelection(selection, body), "old and ital", body);
  });
});

test("reply quote preserves visible line boundaries across paragraphs, lists and br", () => {
  withBody("<p>Intro</p><ul><li>First <strong>item</strong></li><li>Second item</li></ul><p>After<br>last line</p>", (body, document, selection) => {
    selectContents(selection, document, body);
    assertValid(readReplyQuoteSelection(selection, body), "Intro\nFirst item\nSecond item\nAfter\nlast line", body);
  });
});

test("reply quote retains code whitespace, literal backticks and newlines", () => {
  const code = "```ts\n  const x = 1;\n  if (x) {\n    ask(`why`);\n  }\n```";
  withBody(`<pre><code>${code}</code></pre>`, (body, document, selection) => {
    selectContents(selection, document, body);
    assertValid(readReplyQuoteSelection(selection, body), code, body);
  });
});

test("reply quote works with a backwards native selection", () => {
  withBody("<p>Read <strong>this</strong> carefully.</p>", (body, _document, selection) => {
    const first = body.querySelector("p")!.firstChild!;
    const last = body.querySelector("p")!.lastChild!;
    selection.setBaseAndExtent(last, 10, first, 2);
    assertValid(readReplyQuoteSelection(selection, body), "ad this carefully", body);
    assert.equal(selection.anchorNode, last);
    assert.equal(selection.focusNode, first);
  });
});

test("reply quote rejects a selection spanning separate answer bodies", () => {
  withBody("<p>First answer.</p>", (body, document, selection) => {
    const other = document.createElement("div");
    other.dataset.replyQuoteBody = "";
    other.textContent = "Second answer.";
    document.body.append(other);
    const first = body.querySelector("p")!.firstChild!;
    select(selection, document, first, 3, other.firstChild!, 6);
    assert.deepEqual(readReplyQuoteSelection(selection, body), { kind: "invalid", reason: "cross-body" });
  });
});

test("reply quote rejects surrounding UI and nested quote-body boundaries", () => {
  withBody("<p>Outer answer.</p><div data-reply-quote-body><p>Another feedback card.</p></div>", (body, document, selection) => {
    selectContents(selection, document, body);
    assert.deepEqual(readReplyQuoteSelection(selection, body), { kind: "invalid", reason: "cross-body" });
    const label = document.createTextNode("Message actions ");
    document.body.insertBefore(label, body);
    select(selection, document, label, 0, body.querySelector("p")!.firstChild!, 5);
    assert.deepEqual(readReplyQuoteSelection(selection, body), { kind: "invalid", reason: "cross-body" });
  });
});

test("reply quote rejects crossing unsupported content, including elements with no text", () => {
  const unsupported = [
    '<span class="katex"><span class="katex-mathml"><math><mi>x</mi></math></span><span class="katex-html" aria-hidden="true">x</span></span>',
    "<math><mi>x</mi></math>",
    "<svg><text>diagram label</text></svg>",
    '<img alt="diagram">',
    '<span aria-hidden="true">internal annotation</span>',
    "<span hidden>hidden annotation</span>",
    '<span style="display:none">hidden annotation</span>',
    '<span style="visibility:hidden">hidden annotation</span>',
    '<span data-reply-quote-ui>Message actions</span>',
    '<span contenteditable="true">Editable UI</span>',
    "<button>Copy</button>",
    '<input value="UI value">',
    "<textarea>UI value</textarea>",
  ];
  for (const element of unsupported) {
    withBody(`<p>Before ${element} after.</p>`, (body, document, selection) => {
      selectContents(selection, document, body);
      assert.deepEqual(readReplyQuoteSelection(selection, body), { kind: "invalid", reason: "unsupported" }, element);
    });
  }
});

test("reply quote rejects partial KaTeX selections without exposing either rendered layer", () => {
  withBody('<p>Use <span class="katex"><span class="katex-mathml"><math><mi>x</mi><annotation>SECRET_SOURCE</annotation></math></span><span class="katex-html" aria-hidden="true">visual x</span></span> to solve.</p>', (body, document, selection) => {
    const source = body.querySelector("annotation")!.firstChild!;
    const visual = body.querySelector(".katex-html")!.firstChild!;
    for (const node of [source, visual]) {
      select(selection, document, node, 0, node, 1);
      assert.deepEqual(readReplyQuoteSelection(selection, body), { kind: "invalid", reason: "unsupported" });
    }
  });
});

test("diagram-card roots exclude titles, failure text and redraw actions even without an SVG", () => {
  for (const className of ["msc-diagram", "msc-diagram-card"]) {
    withBody(`<p>Safe before.</p><figure class="${className}" data-state="failed"><div class="msc-diagram-head"><span class="msc-diagram-title paper-meta">Diagram · Number line.</span></div><div class="msc-diagram-failed"><strong>Could not draw.</strong><p>Please redraw this diagram.</p><button>Redraw</button></div></figure><p>Safe after!</p>`, (body, document, selection) => {
      assert.equal(body.querySelector("svg"), null, "the entire card is unsupported independently of its drawing");
      for (const selector of [".msc-diagram-title", ".msc-diagram-failed strong", ".msc-diagram-failed p", ".msc-diagram-failed button"]) {
        selectContents(selection, document, body.querySelector(selector)!);
        assert.deepEqual(readReplyQuoteSelection(selection, body), { kind: "invalid", reason: "unsupported" }, `${className}: ${selector}`);
      }
      selectContents(selection, document, body);
      assert.deepEqual(readReplyQuoteSelection(selection, body), { kind: "invalid", reason: "unsupported" }, className);
      assert.deepEqual(sentenceChoices(body), ["Safe before.", "Safe after!"], className);
    });
  }
});

test("reply quote accepts nearby plain text without treating adjacent math or controls as selected", () => {
  withBody('<p><span class="katex">x</span><span id="plain">This sentence is plain.</span><button>Copy</button></p>', (body, document, selection) => {
    const plain = body.querySelector("#plain")!.firstChild!;
    select(selection, document, plain, 0, plain, plain.textContent!.length);
    assertValid(readReplyQuoteSelection(selection, body), "This sentence is plain.", body);
    selectContents(selection, document, body.querySelector("#plain")!);
    assertValid(readReplyQuoteSelection(selection, body), "This sentence is plain.", body);
  });
});

test("hidden answer roots expose neither manual quotes nor whole-sentence choices", () => {
  withBody("<p>Previously visible answer.</p>", (body, document, selection) => {
    selectContents(selection, document, body);
    body.hidden = true;
    assert.deepEqual(readReplyQuoteSelection(selection, body), { kind: "invalid", reason: "unsupported" });
    assert.deepEqual(sentenceChoices(body), []);
  });
});

test("answers hidden by an outside container expose neither quotes nor sentence choices", () => {
  const hiddenParents: Record<string, string>[] = [
    { hidden: "" },
    { "aria-hidden": "true" },
    { style: "display:none" },
    { style: "visibility:hidden" },
  ];
  for (const attributes of hiddenParents) {
    withBody("<p>Previously visible answer.</p>", (body, document, selection) => {
      const wrapper = document.createElement("section");
      for (const [name, value] of Object.entries(attributes)) wrapper.setAttribute(name, value);
      body.replaceWith(wrapper);
      wrapper.append(body);
      selectContents(selection, document, body);
      assert.deepEqual(readReplyQuoteSelection(selection, body), { kind: "invalid", reason: "unsupported" }, JSON.stringify(attributes));
      assert.deepEqual(sentenceChoices(body), [], JSON.stringify(attributes));
    });
  }
});

test("reply quote enforces the full UTF-16 limit without truncating selected text", () => {
  assert.equal(MAX_REPLY_QUOTE_LENGTH, 2000);
  for (const value of ["a".repeat(MAX_REPLY_QUOTE_LENGTH), "😀".repeat(MAX_REPLY_QUOTE_LENGTH / 2)]) {
    withBody(`<p>${value}!</p>`, (body, document, selection) => {
      const text = body.querySelector("p")!.firstChild!;
      select(selection, document, text, 0, text, value.length);
      assertValid(readReplyQuoteSelection(selection, body), value, body);
      select(selection, document, text, 0, text, value.length + 1);
      assert.deepEqual(readReplyQuoteSelection(selection, body), { kind: "invalid", reason: "too-long" });
      assert.equal(selection.toString(), value + "!", "an overlong native selection remains available for copying");
    });
  }
});

test("whole-sentence choices preserve Chinese and English punctuation, emoji and duplicate sentences", () => {
  withBody("<p>先看这里。为什么？试一下！</p><p>Read 😀 carefully. Why? Try it!</p><p>重复。重复。</p>", body => {
    assert.deepEqual(sentenceChoices(body), [
      "先看这里。", "为什么？", "试一下！", "Read 😀 carefully.", "Why?", "Try it!", "重复。", "重复。",
    ]);
  });
});

test("whole-sentence choices join inline formatting and use visible line breaks for unfinished lines", () => {
  withBody("<p>Read <strong>this</strong> and <em>that</em>.</p><ul><li>First line</li><li>Second line</li></ul><p>Third<br>Fourth</p>", body => {
    assert.deepEqual(sentenceChoices(body), ["Read this and that.", "First line", "Second line", "Third", "Fourth"]);
  });
});

test("whole-sentence choices discard contaminated sentences rather than deleting unsupported nodes and joining prose", () => {
  const unsupported = [
    '<span class="katex"><span aria-hidden="true">x. y?</span><math><mi>x</mi></math></span>',
    "<math><mi>x</mi></math>",
    "<svg><text>x</text></svg>",
    '<img alt="x">',
    '<span aria-hidden="true">x</span>',
    "<button>Copy</button>",
    '<input value="x">',
  ];
  for (const element of unsupported) {
    withBody(`<p>Safe before. Use ${element} to solve it. Safe after!</p>`, body => {
      assert.deepEqual(sentenceChoices(body), ["Safe before.", "Safe after!"], element);
    });
  }
});

test("whole-sentence choices do not cross nested answer bodies or expose UI sentences", () => {
  withBody('<p>Own sentence.</p><div data-reply-quote-body><p>Other card.</p></div><button>Copy this.</button><p>Next own sentence.</p>', body => {
    assert.deepEqual(sentenceChoices(body), ["Own sentence.", "Next own sentence."]);
  });
});

test("whole-sentence choices keep English sentence granularity when Intl.Segmenter is unavailable", () => {
  const descriptor = Object.getOwnPropertyDescriptor(Intl, "Segmenter");
  Object.defineProperty(Intl, "Segmenter", { configurable: true, value: undefined });
  try {
    withBody("<p>First sentence. Second sentence! Why?</p><p>第一句。第二句？</p>", body => {
      assert.deepEqual(sentenceChoices(body), ["First sentence.", "Second sentence!", "Why?", "第一句。", "第二句？"]);
    });
  } finally {
    if (descriptor) Object.defineProperty(Intl, "Segmenter", descriptor);
    else Reflect.deleteProperty(Intl, "Segmenter");
  }
});

test("whole-sentence choices exclude oversized sentences without truncating or hiding shorter neighbors", () => {
  const atLimit = "a".repeat(MAX_REPLY_QUOTE_LENGTH - 1) + ".";
  const tooLong = "b".repeat(MAX_REPLY_QUOTE_LENGTH) + ".";
  withBody(`<p>${atLimit}</p><p>${tooLong}</p><p>Still available.</p>`, body => {
    assert.deepEqual(sentenceChoices(body), [atLimit, "Still available."]);
  });
});
