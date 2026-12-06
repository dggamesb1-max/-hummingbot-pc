"use strict";

const { Blob } = require("buffer");

/**
 * Default push local pc.db snapshot to bak ingest.
 */
class BakPusher {
  /**
   * @param {{
   *   url: string,
   *   token: string,
   *   siteId: string,
   *   siteHost: string,
   *   getSnapshot: () => Buffer,
   *   intervalMs?: number,
   * }} opts
   */
  constructor(opts) {
    this.url = opts.url;
    this.token = opts.token;
    this.siteId = opts.siteId;
    this.siteHost = opts.siteHost;
    this.getSnapshot = opts.getSnapshot;
    this.intervalMs = opts.intervalMs || 10 * 60 * 1000;
    this._timer = null;
    this._busy = false;
    this.lastResult = null;
  }

  startHeartbeat() {
    this.stopHeartbeat();
    this._timer = setInterval(() => {
      this.schedule("heartbeat").catch(() => {});
    }, this.intervalMs);
    if (this._timer.unref) this._timer.unref();
  }

  stopHeartbeat() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  /**
   * @param {string} note
   */
  async schedule(note) {
    if (this._busy) {
      return { ok: false, skipped: true, error: "busy" };
    }
    this._busy = true;
    try {
      const result = await this.push(note);
      this.lastResult = { ...result, at: new Date().toISOString() };
      return result;
    } finally {
      this._busy = false;
    }
  }

  async push(note = "pc-push") {
    if (!this.token) {
      return { ok: false, skipped: true, error: "BAK_INGEST_TOKEN unset" };
    }
    const data = this.getSnapshot();
    const form = new FormData();
    form.append(
      "file",
      new Blob([data], { type: "application/octet-stream" }),
      `${this.siteId}.db`
    );
    form.append("note", String(note || "pc-push").slice(0, 200));
    form.append("site_id", this.siteId);
    form.append("site_host", this.siteHost);

    const r = await fetch(this.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.token}` },
      body: form,
      signal: AbortSignal.timeout(60000),
    });
    const text = await r.text();
    if (r.status !== 200) {
      return { ok: false, status: r.status, body: text.slice(0, 300) };
    }
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { raw: text.slice(0, 200) };
    }
    return {
      ok: true,
      site_id: this.siteId,
      site_host: this.siteHost,
      response: parsed,
    };
  }
}

module.exports = { BakPusher };
