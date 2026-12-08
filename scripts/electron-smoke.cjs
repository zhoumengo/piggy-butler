const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const http = require("node:http");

function launch({ entry, name }) {
  const prefix = "piggy-butler-" + name + "-";
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    const env = { ...process.env, PIGGY_BUTLER_DATA_DIR: path.join(root, "ledger") };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = spawnSync(require("electron"), ["--user-data-dir=" + path.join(root, "profile"), entry], {
      env, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8", windowsHide: true, timeout: 120_000,
    });
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
    if (result.status === 0) assert.ok(result.stdout.includes("Electron " + name + " smoke passed"), "Electron exited before checks completed");
  } finally {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith(prefix));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  }
}

async function runElectron({ name, markdown, verifyWindow, verifyCompletions }) {
  const { app } = require("electron");
  const ledger = process.env.PIGGY_BUTLER_DATA_DIR;
  assert.ok(ledger && path.basename(ledger) === "ledger");
  const root = path.dirname(ledger);
  assert.ok(path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith("piggy-butler-" + name + "-"));
  assert.equal(app.getPath("userData"), path.join(root, "profile"));
  assert.ok(!fs.existsSync(ledger), "smoke test requires a new ledger");
  const requests = [];
  const server = http.createServer(async (request, response) => {
    if (request.url !== "/v1/chat/completions" || request.method !== "POST") {
      response.writeHead(404).end();
      return;
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push(JSON.parse(body));
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ choices: [{ message: { content: markdown } }] }));
  });
  try {
    const rendererErrors = [];
    const ready = new Promise((resolve, reject) => app.once("browser-window-created", (_event, win) => {
      const contents = win.webContents;
      contents.setBackgroundThrottling(false);
      win.on("show", () => win.hide());
      contents.on("console-message", (_event, level, message) => {
        if (level === 3) rendererErrors.push(message);
      });
      contents.on("preload-error", (_event, _path, error) => rendererErrors.push(error.message));
      contents.debugger.attach();
      contents.debugger.on("message", (_event, method, params) => {
        if (method === "Runtime.exceptionThrown") {
          const details = params.exceptionDetails;
          rendererErrors.push(details.exception?.description ?? details.text);
        }
      });
      const loaded = new Promise((done) => contents.once("did-finish-load", done));
      Promise.all([loaded, contents.debugger.sendCommand("Runtime.enable")]).then(() => resolve(contents), reject);
    }));
    require(path.resolve(__dirname, "../dist/main/index.cjs"));
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const contents = await ready;
    assert.equal(new URL(contents.getURL()).protocol, "file:");
    assert.equal(contents.getTitle(), "猪猪管家");
    const args = { ledger, baseUrl: "http://127.0.0.1:" + server.address().port + "/v1" };
    const result = await contents.executeJavaScript("(" + verifyWindow.toString() + ")(" + JSON.stringify(args) + ", (" + rendererControls.toString() + ")())");
    verifyCompletions(requests);
    assert.deepEqual(rendererErrors, [], "renderer console and page errors");
    console.log("Electron " + name + " smoke passed", JSON.stringify({ ...result, rendererErrors: rendererErrors.length }));
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

function rendererControls() {
  const api = window.ledgerApi;
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const all = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const scope = () => all("dialog[open]").at(-1) ?? document;
  const pause = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
  async function wait(description, read) {
    const end = Date.now() + 8000;
    do {
      const value = await read();
      if (value) return value;
      await pause(30);
    } while (Date.now() < end);
    const alerts = all("[role=alert]").map((e) => e.textContent).join(" ");
    const visibleText = scope().textContent ?? document.body.textContent;
    throw new Error(description + " timed out. " + alerts + " " + visibleText.slice(-550));
  }
  const findButton = (name, root) => all("button", root).find((el) =>
    el.getAttribute("aria-label") === name || el.textContent.trim() === name);
  async function click(name, root) {
    const el = await wait("button " + name, () => {
      const button = findButton(name, root ?? scope());
      return button && !button.matches(":disabled") && button;
    });
    el.click();
    await pause();
  }
  function field(name, root = scope()) {
    const label = all("label", root).find((el) =>
      Array.from(el.childNodes).filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent).join("").trim() === name);
    return label?.querySelector("input,select,textarea");
  }
  async function fill(name, value, root) {
    const el = await wait("field " + name, () => field(name, root ?? scope()));
    check(!el.matches(":disabled"), name + " is disabled");
    const select = el instanceof HTMLSelectElement;
    const option = select && Array.from(el.options).find((o) => o.textContent.trim() === value);
    if (select) check(option, "option " + name + " / " + value);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, select ? option.value : value);
    el.dispatchEvent(new Event(select ? "change" : "input", { bubbles: true }));
    await pause();
  }
  async function toggle(name) {
    const input = await wait(name, () => field(name));
    input.click();
    await pause();
  }
  const closed = () => wait("dialog closed", () => !document.querySelector("dialog[open]"));
  async function checkImages(...variants) {
    await wait("loaded local mascots " + variants.join(", "), () => {
      const images = all("img");
      return variants.every((v) => images.some((img) => img.dataset.variant === v)) &&
        images.every((img) => img.complete && img.naturalWidth > 0 && ["file:", "data:"].includes(new URL(img.currentSrc).protocol));
    });
  }
  return { api, check, all, scope, pause, wait, findButton, click, field, fill, toggle, closed, checkImages };
}

module.exports = function smoke(options) {
  if (!process.versions.electron) return launch(options);
  runElectron(options).then(() => require("electron").app.exit(0)).catch((error) => {
    console.error(error);
    require("electron").app.exit(1);
  });
};
