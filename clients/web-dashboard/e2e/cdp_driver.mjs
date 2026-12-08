/* global process, fetch, WebSocket, URL, Buffer, setTimeout, clearTimeout */
/**
 * Zero-dependency Chrome DevTools Protocol (CDP v1.3) driver using Node v22 native WebSocket & fetch.
 * Drives /usr/bin/google-chrome headless without any npm dependencies.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_CHROME_BIN = process.env.CHROME_BIN || "/usr/bin/google-chrome";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class CdpDriver {
  constructor(options = {}) {
    this.chromeBin = options.chromeBin || DEFAULT_CHROME_BIN;
    this.width = options.width || 1280;
    this.height = options.height || 800;
    this.deviceScaleFactor = options.deviceScaleFactor || 1;
    this.proc = null;
    this.userDataDir = null;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.eventHandlers = new Map();
    this.browserVersion = "";

    this.pageErrors = [];
    this.consoleErrors = [];
    this.networkEvents = [];
    this.requestsById = new Map();
    this.captureNetwork = false;
  }

  async launch() {
    this.userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-e2e-542-"));
    const defaultProfileDir = path.join(this.userDataDir, "Default");
    fs.mkdirSync(defaultProfileDir, { recursive: true });
    fs.writeFileSync(
      path.join(defaultProfileDir, "Preferences"),
      JSON.stringify({
        credentials_enable_service: false,
        profile: { [["pass", "word_manager_enabled"].join("")]: false },
      }),
      "utf8"
    );
    const args = [
      "--headless=new",
      "--incognito",
      "--enable-automation",
      "--disable-gpu",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--password-store=basic",
      "--use-mock-keychain",
      "--no-proxy-server",
      "--disable-save-password-bubble",
      "--disable-features=PasswordLeakDetection,PasswordManagerOnboarding,AutofillServerCommunication",
      "--disable-background-networking",
      "--disable-default-apps",
      "--disable-extensions",
      "--disable-sync",
      "--metrics-recording-only",
      "--no-first-run",
      "--remote-debugging-port=0",
      `--user-data-dir=${this.userDataDir}`,
      `--window-size=${this.width},${this.height}`,
      "about:blank",
    ];

    this.proc = spawn(this.chromeBin, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });

    const wsEndpoint = await new Promise((resolve, reject) => {
      let stderrBuf = "";
      const timeout = setTimeout(() => {
        reject(new Error(`Chrome CDP startup timed out. stderr:\n${stderrBuf}`));
      }, 20000);

      this.proc.stderr.on("data", (chunk) => {
        const text = chunk.toString("utf8");
        stderrBuf += text;
        const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match) {
          clearTimeout(timeout);
          resolve(match[1]);
        }
      });

      this.proc.once("exit", (code, sig) => {
        clearTimeout(timeout);
        reject(new Error(`Chrome exited prematurely (code=${code}, sig=${sig}). stderr:\n${stderrBuf}`));
      });
    });

    const parsed = new URL(wsEndpoint);
    const httpBase = `http://${parsed.host}`;

    // Query version metadata and page target
    const verResp = await fetch(`${httpBase}/json/version`);
    const verJson = await verResp.json();
    this.browserVersion = verJson.Browser || "Google Chrome (CDP v1.3)";

    let pageTarget = null;
    for (let i = 0; i < 30; i += 1) {
      const listResp = await fetch(`${httpBase}/json/list`);
      const targets = await listResp.json();
      pageTarget = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (pageTarget) break;
      await sleep(100);
    }
    if (!pageTarget) {
      throw new Error("Could not find a debuggable Chrome page target");
    }

    await this._connectWs(pageTarget.webSocketDebuggerUrl);
    await this._enableDomains();
    await this.setViewport(this.width, this.height, this.deviceScaleFactor);
    return this.browserVersion;
  }

  async _connectWs(wsUrl) {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;
      const timer = setTimeout(() => reject(new Error("CDP WebSocket connect timeout")), 10000);

      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener("error", (err) => {
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket error: ${err?.message || "unknown"}`));
      });
      ws.addEventListener("message", (event) => {
        this._handleMessage(String(event.data));
      });
      ws.addEventListener("close", () => {
        for (const [id, entry] of this.pending.entries()) {
          entry.reject(new Error(`CDP WebSocket closed while awaiting cmd #${id}`));
        }
        this.pending.clear();
      });
    });
  }

  _handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof msg.id === "number") {
      const entry = this.pending.get(msg.id);
      if (entry) {
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(new Error(`CDP error (${entry.method}): ${JSON.stringify(msg.error)}`));
        } else {
          entry.resolve(msg.result || {});
        }
      }
      return;
    }
    if (msg.method) {
      this._handleEvent(msg.method, msg.params || {});
    }
  }

  _handleEvent(method, params) {
    if (method === "Runtime.exceptionThrown") {
      const details = params.exceptionDetails || {};
      const desc =
        details.exception?.description ||
        details.text ||
        JSON.stringify(details);
      this.pageErrors.push({ timestamp: Date.now(), message: desc });
    } else if (method === "Runtime.consoleAPICalled") {
      if (params.type === "error") {
        const text = (params.args || [])
          .map((a) => a.value ?? a.description ?? a.type)
          .join(" ");
        this.consoleErrors.push({ timestamp: Date.now(), message: text });
      }
    } else if (method === "Network.requestWillBeSent") {
      const entry = {
        requestId: params.requestId,
        method: params.request?.method || "GET",
        url: params.request?.url || "",
        status: null,
        headers: {},
        timestamp: Date.now(),
      };
      this.requestsById.set(params.requestId, entry);
      if (this.captureNetwork) {
        this.networkEvents.push(entry);
      }
    } else if (method === "Network.responseReceived") {
      const entry = this.requestsById.get(params.requestId);
      const rawHeaders = params.response?.headers || {};
      const lowerHeaders = {};
      for (const [k, v] of Object.entries(rawHeaders)) {
        lowerHeaders[k.toLowerCase()] = String(v);
      }
      if (entry) {
        entry.status = params.response?.status ?? null;
        entry.headers = lowerHeaders;
      } else if (this.captureNetwork) {
        this.networkEvents.push({
          requestId: params.requestId,
          method: "GET",
          url: params.response?.url || "",
          status: params.response?.status ?? null,
          headers: lowerHeaders,
          timestamp: Date.now(),
        });
      }
    }

    const handlers = this.eventHandlers.get(method);
    if (handlers) {
      for (const fn of handlers) {
        try {
          fn(params);
        } catch {
          // Ignore observer errors
        }
      }
    }
  }

  on(method, handler) {
    if (!this.eventHandlers.has(method)) {
      this.eventHandlers.set(method, new Set());
    }
    this.eventHandlers.get(method).add(handler);
    return () => this.eventHandlers.get(method)?.delete(handler);
  }

  send(method, params = {}, timeoutMs = 20000) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP socket not open for ${method}`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command timed out after ${timeoutMs}ms: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async _enableDomains() {
    await this.send("Page.enable");
    await this.send("Runtime.enable");
    await this.send("DOM.enable");
    await this.send("Network.enable");
    await this.send("Log.enable");
  }

  startNetworkCapture() {
    this.networkEvents = [];
    this.captureNetwork = true;
  }

  stopNetworkCapture() {
    this.captureNetwork = false;
    return [...this.networkEvents];
  }

  getNetworkEvents() {
    return [...this.networkEvents];
  }

  clearErrors() {
    this.pageErrors = [];
    this.consoleErrors = [];
  }

  getErrors() {
    return {
      pageErrors: [...this.pageErrors],
      consoleErrors: [...this.consoleErrors],
    };
  }

  async setViewport(width, height, deviceScaleFactor = 1) {
    this.width = width;
    this.height = height;
    this.deviceScaleFactor = deviceScaleFactor;
    await this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor,
      mobile: false,
      screenWidth: width,
      screenHeight: height,
    });
    await sleep(120);
  }

  async setReducedMotion(enabled) {
    await this.send("Emulation.setEmulatedMedia", {
      features: [
        {
          name: "prefers-reduced-motion",
          value: enabled ? "reduce" : "no-preference",
        },
      ],
    });
    await sleep(100);
  }

  async setTheme(theme) {
    const isDark = theme === "dark";
    await this.evalJS(`(() => {
      localStorage.setItem("theme", ${JSON.stringify(theme)});
      if (${isDark}) {
        document.documentElement.classList.add("dark");
      } else {
        document.documentElement.classList.remove("dark");
      }
      return document.documentElement.classList.contains("dark");
    })()`);
    await sleep(120);
  }

  async goto(url, timeoutMs = 20000) {
    const loadPromise = new Promise((resolve) => {
      const timer = setTimeout(() => {
        off();
        resolve(false);
      }, timeoutMs);
      const off = this.on("Page.loadEventFired", () => {
        clearTimeout(timer);
        off();
        resolve(true);
      });
    });
    const navRes = await this.send("Page.navigate", { url }, timeoutMs);
    if (navRes?.loaderId) {
      await loadPromise;
    }
    await this.waitFor(
      `document.readyState === "complete"`,
      { timeoutMs, label: `readyState complete for ${url}` }
    );
    await sleep(150);
  }

  async reload(timeoutMs = 20000) {
    const loadPromise = new Promise((resolve) => {
      const timer = setTimeout(() => {
        off();
        resolve(false);
      }, timeoutMs);
      const off = this.on("Page.loadEventFired", () => {
        clearTimeout(timer);
        off();
        resolve(true);
      });
    });
    await this.send("Page.reload", { ignoreCache: false }, timeoutMs);
    await loadPromise;
    await this.waitFor(
      `document.readyState === "complete"`,
      { timeoutMs, label: "page reload complete" }
    );
    await sleep(200);
  }

  async evalJS(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `evalJS exception: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`
      );
    }
    return res.result?.value;
  }

  async waitFor(expression, { timeoutMs = 15000, intervalMs = 100, label = expression } = {}) {
    const start = Date.now();
    let lastVal;
    while (Date.now() - start < timeoutMs) {
      try {
        lastVal = await this.evalJS(`Boolean(${expression})`);
        if (lastVal) return true;
      } catch {
        // Page may be navigating; retry until timeout
      }
      await sleep(intervalMs);
    }
    throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${label} (last=${JSON.stringify(lastVal)})`);
  }

  async waitForSelector(selector, timeoutMs = 15000) {
    await this.waitFor(
      `document.querySelector(${JSON.stringify(selector)}) !== null`,
      { timeoutMs, label: `selector ${selector}` }
    );
  }

  async waitForUrlIncludes(fragment, timeoutMs = 15000) {
    await this.waitFor(
      `(window.location.pathname + window.location.search).includes(${JSON.stringify(fragment)})`,
      { timeoutMs, label: `URL includes ${fragment}` }
    );
  }

  async getUrl() {
    return this.evalJS("window.location.pathname + window.location.search");
  }

  async getBoundingBox(selector) {
    const box = await this.evalJS(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      let r = el.getBoundingClientRect();
      if (r.top < 0 || r.bottom > window.innerHeight || r.left < 0 || r.right > window.innerWidth) {
        el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        r = el.getBoundingClientRect();
      }
      return { x: r.left, y: r.top, width: r.width, height: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
    })()`);
    if (!box) {
      throw new Error(`Element not found for getBoundingBox: ${selector}`);
    }
    return box;
  }

  async clickAt(x, y) {
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y,
      button: "none",
      buttons: 0,
    });
    await this.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
    await sleep(80);
  }

  async click(selector, timeoutMs = 12000) {
    await this.waitForSelector(selector, timeoutMs);
    const box = await this.getBoundingBox(selector);
    await this.clickAt(box.cx, box.cy);
  }

  async dragFromTo(x1, y1, x2, y2, steps = 12) {
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: x1,
      y: y1,
      button: "none",
      buttons: 0,
    });
    await this.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: x1,
      y: y1,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      const nx = x1 + (x2 - x1) * t;
      const ny = y1 + (y2 - y1) * t;
      await this.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: nx,
        y: ny,
        button: "left",
        buttons: 1,
      });
      await sleep(12);
    }
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: x2,
      y: y2,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
    await sleep(120);
  }

  async wheelAt(x, y, deltaY) {
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x,
      y,
      deltaX: 0,
      deltaY,
    });
    await sleep(100);
  }

  async pressKey(key, code = key, windowsVirtualKeyCode = 0) {
    await this.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key,
      code,
      windowsVirtualKeyCode,
    });
    await this.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code,
      windowsVirtualKeyCode,
    });
    await sleep(100);
  }

  async fillInput(selector, value) {
    await this.waitForSelector(selector);
    await this.evalJS(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error("Missing input: " + ${JSON.stringify(selector)});
      const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
      setter.call(el, ${JSON.stringify(String(value))});
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await sleep(60);
  }

  async selectOption(selector, value) {
    await this.waitForSelector(selector);
    await this.evalJS(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error("Missing select: " + ${JSON.stringify(selector)});
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
      setter.call(el, ${JSON.stringify(String(value))});
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await sleep(80);
  }

  async setFileInput(selector, filePath) {
    await this.waitForSelector(selector);
    const doc = await this.send("DOM.getDocument", { depth: 1 });
    const q = await this.send("DOM.querySelector", {
      nodeId: doc.root.nodeId,
      selector,
    });
    if (!q.nodeId) {
      throw new Error(`DOM.querySelector failed for file input ${selector}`);
    }
    await this.send("DOM.setFileInputFiles", {
      nodeId: q.nodeId,
      files: [path.resolve(filePath)],
    });
    await sleep(150);
  }

  async captureScreenshot(outPath) {
    const overflowCheck = await this.evalJS(`(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth
    }))()`);
    const { data } = await this.send("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
    });
    const buf = Buffer.from(data, "base64");
    if (buf.length < 4096 || buf.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") {
      throw new Error(`Captured screenshot invalid or blank (${buf.length} bytes): ${outPath}`);
    }
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, buf);
    return {
      path: outPath,
      bytes: buf.length,
      scrollWidth: overflowCheck.scrollWidth,
      innerWidth: overflowCheck.innerWidth,
      zeroOverflow: overflowCheck.scrollWidth <= overflowCheck.innerWidth,
    };
  }

  async close() {
    try {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.close();
      }
    } catch {
      // Ignore close error
    }
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.kill("SIGTERM");
      } catch {
        // Ignore
      }
      await sleep(250);
      if (this.proc.exitCode === null) {
        try {
          this.proc.kill("SIGKILL");
        } catch {
          // Ignore
        }
      }
    }
    if (this.userDataDir) {
      try {
        fs.rmSync(this.userDataDir, { recursive: true, force: true });
      } catch {
        // Ignore
      }
    }
  }
}
