// Example flows for the claude.ai reference. make-reference.ts checks each one with checkFlow.ts before it writes
// them out, and writes each as a file Masq can import (docs/claude-ai/examples/). They use public practice sites
// made for automation and scraping: quotes.toscrape.com, books.toscrape.com, the-internet.herokuapp.com.

export interface Example {
  file: string;
  title: string;
  why: string;
  flow: Record<string, unknown>;
}

export const EXAMPLES: Example[] = [
  {
    file: "collect-quotes.masqflow.json",
    title: "Collect what a page lists",
    why: "Open a page, wait for the items, read each item's parts into a list, fail clearly when nothing was found, and hand the list back as an output.",
    flow: {
      name: "Collect quotes",
      description: "Reads the quotes and authors on the first page of quotes.toscrape.com.",
      vars: [
        { name: "start_url", type: "text", default: "https://quotes.toscrape.com/" },
        { name: "quotes", type: "list", default: [] },
      ],
      inputs: [],
      outputs: ["quotes"],
      settings: { pace: "normal", on_error: "stop" },
      steps: [
        { type: "goto", p: { url: "{{ start_url }}" } },
        { type: "consent", p: { wait: "3" } },
        { type: "wait_element", p: { target: { by: [{ css: "div.quote" }], name: "First quote" } } },
        {
          type: "read_table",
          p: {
            target: { by: [{ css: "div.quote" }], name: "Quotes" },
            columns: [
              { name: "text", selector: "span.text" },
              { name: "author", selector: "small.author" },
            ],
            into: "quotes",
          },
        },
        {
          type: "if",
          branches: [
            {
              k: "then",
              cond: { rows: [{ left: "{{ len(quotes) }}", op: "eq", right: "0" }] },
              steps: [{ type: "fail", p: { message: "No quotes were found on the page." } }],
            },
          ],
        },
        { type: "log", p: { message: "Collected {{ len(quotes) }} quotes." } },
      ],
    },
  },
  {
    file: "sign-in-check.masqflow.json",
    title: "Sign in and check it worked",
    why: "Values the person may change are variables; the password is a secret variable (never written into a step); the click waits for the new page; success is checked with something only success shows, so a failed sign-in stops with a clear error.",
    flow: {
      name: "Sign in to the test site",
      description: "Signs in on the-internet.herokuapp.com with its public test account and reads the message it shows.",
      vars: [
        { name: "username", type: "text", default: "tomsmith" },
        { name: "password", type: "secret", default: "SuperSecretPassword!" },
        { name: "message", type: "text" },
      ],
      inputs: [],
      outputs: ["message"],
      settings: { pace: "normal", on_error: "stop" },
      steps: [
        { type: "goto", p: { url: "https://the-internet.herokuapp.com/login" } },
        {
          type: "type",
          p: { target: { by: [{ label: "Username" }, { css: "#username" }], name: "Username field" }, text: "{{ username }}", clear: true },
        },
        {
          type: "type",
          p: { target: { by: [{ label: "Password" }, { css: "#password" }], name: "Password field" }, text: "{{ password }}", clear: true },
        },
        { type: "wait", p: { seconds: "0.5-1.5" } },
        {
          type: "click",
          p: { target: { by: [{ role: "button", name: "Login" }, { css: "button[type=submit]" }], name: "Login button" }, expects_nav: true },
        },
        { type: "wait_text", p: { text: "You logged into a secure area!" }, timeout: "15", note: "Only a good sign-in shows this, so a wrong password stops the run here." },
        { type: "read_text", p: { target: { by: [{ css: "#flash" }], name: "Message" }, into: "message" } },
        { type: "set", p: { name: "message", value: '{{ trim(replace(message, "×", "")) }}' }, note: "The message box ends with its close button's ×." },
        { type: "log", p: { message: "Signed in: {{ message }}" } },
      ],
    },
  },
  {
    file: "books-all-pages.masqflow.json",
    title: "Go through every page of a list",
    why: "A loop with a safe maximum, a list that grows page by page, a break when there is no next page, a click that opens a new page, a retry around a step that can flake, and outputs.",
    flow: {
      name: "Books in a category",
      description: "Reads every book's title and price in one category of books.toscrape.com, page after page.",
      vars: [
        { name: "category_url", type: "text", default: "https://books.toscrape.com/catalogue/category/books/mystery_3/index.html" },
        { name: "books", type: "list", default: [] },
        { name: "page_books", type: "list", default: [] },
        { name: "pages", type: "number", default: 0 },
      ],
      inputs: ["category_url"],
      outputs: ["books", "pages"],
      settings: { pace: "quick", on_error: "stop" },
      steps: [
        { type: "goto", p: { url: "{{ category_url }}" } },
        {
          type: "loop",
          p: { mode: "times", count: 50, pause: "1-2" },
          branches: [
            {
              k: "body",
              steps: [
                { type: "wait_element", p: { target: { by: [{ css: "article.product_pod" }], name: "First book" } } },
                {
                  type: "read_table",
                  p: {
                    target: { by: [{ css: "article.product_pod" }], name: "Books" },
                    columns: [
                      { name: "title", selector: "h3 a", what: "attr", attr: "title" },
                      { name: "price", selector: "p.price_color" },
                    ],
                    into: "page_books",
                  },
                },
                { type: "set", p: { name: "books", value: "{{ books + page_books }}" } },
                { type: "change", p: { name: "pages", dir: "up", by: 1 } },
                {
                  type: "if",
                  branches: [
                    {
                      k: "then",
                      cond: { rows: [{ op: "missing", target: { by: [{ css: "li.next a" }], name: "Next page link" } }] },
                      steps: [{ type: "break" }],
                    },
                  ],
                },
                {
                  type: "retry",
                  p: { attempts: 3, delay: "2" },
                  branches: [
                    {
                      k: "body",
                      steps: [
                        { type: "click", p: { target: { by: [{ role: "link", name: "next" }, { css: "li.next a" }], name: "Next page link" }, expects_nav: true } },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: "if",
          branches: [
            {
              k: "then",
              cond: { rows: [{ left: "{{ len(books) }}", op: "eq", right: "0" }] },
              steps: [{ type: "fail", p: { message: "No books were found. Is the category address right?" } }],
            },
          ],
        },
        { type: "log", p: { message: "Read {{ len(books) }} books from {{ pages }} pages." } },
      ],
    },
  },
];

/** Steps to paste into a flow that is open in Masq (⌘V on a Mac, Ctrl+V on Windows and Linux): a list, not a file. */
export const PASTE_EXAMPLE: unknown[] = [
  { type: "consent", p: { wait: "3" } },
  { type: "scroll", p: { mode: "bottom" } },
  { type: "wait", p: { seconds: "2-4" } },
  { type: "page_info", p: { what: "title", into: "page_title" } },
  { type: "log", p: { message: "Title: {{ page_title }}" } },
];
