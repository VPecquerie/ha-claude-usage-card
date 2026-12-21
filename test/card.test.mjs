import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../claude-usage-card.js", import.meta.url), "utf8");

function load() {
  class FakeShadow {
    constructor() { this.innerHTML = ""; this.listeners = {}; }
    addEventListener(type, fn) { this.listeners[type] = fn; }
  }
  class HTMLElement {
    attachShadow() { this.shadowRoot = new FakeShadow(); return this.shadowRoot; }
    dispatchEvent(ev) { (this.events ||= []).push(ev); return true; }
  }
  const registry = new Map();
  const window = {};
  const context = vm.createContext({
    HTMLElement, window, console: { info() {} }, Intl, Date, Math, Number, String, Object, Array, setInterval, clearInterval,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } },
    customElements: { get: (n) => registry.get(n), define: (n, c) => registry.set(n, c) },
  });
  vm.runInContext(source, context);
  return { logic: window.ClaudeUsageCardLogic, Card: registry.get("claude-usage-card"), MiniCard: registry.get("claude-usage-mini-card"), window };
}

const { logic, Card, MiniCard, window } = load();
const plain = (v) => JSON.parse(JSON.stringify(v));
const NOW = Date.parse("2026-12-21T16:00:00+01:00");
const RESET = "2026-12-25T19:00:00+00:00";

function entity(id, device, translation_key) {
  return [id, { entity_id: id, device_id: device, platform: "hass_claude_usage", translation_key }];
}

function fakeHass({ limits = true, extraOn = false, apiErrors = "0" } = {}) {
  const entities = Object.fromEntries([
    entity("sensor.max_session_usage", "max", "session_usage_percent"),
    entity("sensor.max_week_usage", "max", "week_usage_percent"),
    entity("sensor.max_week_reset", "max", "week_reset_time"),
    entity("sensor.max_pace", "max", "week_usage_pace"),
    entity("sensor.max_extra_enabled", "max", "extra_usage_enabled"),
    entity("sensor.max_extra_credits", "max", "extra_usage_credits"),
    entity("sensor.max_extra_limit", "max", "extra_usage_limit"),
    entity("sensor.max_api_error", "max", "api_error"),
    ...(limits ? [entity("sensor.max_all_limit", "max", undefined), entity("sensor.max_fable_limit", "max", undefined)] : []),
    entity("sensor.team_week_usage", "team", "week_usage_percent"),
  ]);
  const states = {
    "sensor.max_session_usage": { state: "unavailable", attributes: {} },
    "sensor.max_week_usage": { state: "33.0", attributes: {} },
    "sensor.max_week_reset": { state: RESET, attributes: {} },
    "sensor.max_pace": { state: "-6.9", attributes: {} },
    "sensor.max_extra_enabled": { state: extraOn ? "True" : "False", attributes: {} },
    "sensor.max_extra_credits": { state: "400.51", attributes: {} },
    "sensor.max_extra_limit": { state: "400.0", attributes: {} },
    "sensor.max_api_error": { state: apiErrors, attributes: {} },
    "sensor.max_all_limit": { state: "33", attributes: { kind: "weekly_all", model: null, resets_at: RESET, is_active: false } },
    "sensor.max_fable_limit": { state: "41", attributes: { kind: "weekly_scoped", model: "Fable", resets_at: RESET, is_active: true } },
    "sensor.team_week_usage": { state: "1.0", attributes: {} },
    "sensor.claude_statut": { state: "minor", attributes: { friendly_name: "Claude statut", description: "Partially Degraded Service" } },
    "sensor.chatgpt_statut": { state: "none", attributes: { friendly_name: "ChatGPT statut" } },
  };
  return {
    entities, states,
    devices: { max: { name: "Claude Usage (Vincent - Max)" }, team: { name: "Claude Usage (Vincent - Team)" } },
    locale: { language: "fr" }, config: { time_zone: "Europe/Paris" },
  };
}

function render(CardClass, config, hass = fakeHass()) {
  const card = new CardClass();
  card.setConfig(config);
  card.hass = hass;
  return card;
}

test("discover maps translation keys and finds limit sensors by their kind attribute", () => {
  const found = logic.discover(fakeHass(), "max");
  assert.equal(found.keys.week_usage_percent, "sensor.max_week_usage");
  assert.deepEqual(plain(found.limits).sort(), ["sensor.max_all_limit", "sensor.max_fable_limit"]);
  assert.equal(logic.discover(fakeHass(), "team").limits.length, 0);
});

test("usageRows prefers limit sensors, sorted all models then per model", () => {
  const hass = fakeHass();
  const rows = logic.usageRows(hass, logic.discover(hass, "max"));
  assert.deepEqual(plain(rows.map((r) => [r.kind, r.model, r.percent])), [["weekly_all", null, 33], ["weekly_scoped", "Fable", 41]]);
});

test("usageRows falls back to the usage sensors and drops unavailable ones", () => {
  const hass = fakeHass({ limits: false });
  const rows = logic.usageRows(hass, logic.discover(hass, "max"));
  assert.deepEqual(plain(rows.map((r) => [r.kind, r.percent, r.resetsAt])), [["weekly_all", 33, RESET]]);
});

test("levelOf uses the warning and critical thresholds", () => {
  assert.equal(logic.levelOf(59.9, 60, 85), "ok");
  assert.equal(logic.levelOf(60, 60, 85), "warning");
  assert.equal(logic.levelOf(85, 60, 85), "critical");
  assert.equal(logic.levelOf(null, 60, 85), "unknown");
});

test("paceText: negative pace is under, positive is over, near zero is on pace", () => {
  const t = logic.TEXTS.fr;
  assert.deepEqual(plain(logic.paceText(-6.9, t, "fr")), { text: "6,9 pts sous le rythme de la semaine", level: "ok" });
  assert.equal(logic.paceText(12, t).level, "warning");
  assert.equal(logic.paceText(0.2, t).text, t.onPace);
  assert.equal(logic.paceText(null, t), null);
});

test("percentText keeps one decimal below 1 % and rounds above", () => {
  assert.equal(logic.percentText(0.0557, "fr"), "0,1 %");
  assert.equal(logic.percentText(0.46, "fr"), "0,5 %");
  assert.equal(logic.percentText(0, "fr"), "0 %");
  assert.equal(logic.percentText(41.4, "fr"), "41 %");
  assert.equal(logic.percentText(100, "en"), "100 %");
});

test("durationText and planName", () => {
  const t = logic.TEXTS.fr;
  assert.equal(logic.durationText((4 * 24 + 3) * 3600000, t), "4 j 3 h");
  assert.equal(logic.durationText(65 * 60000, t), "1 h 05");
  assert.equal(logic.durationText(5 * 60000, t), "5 min");
  assert.equal(logic.planName("Claude Usage (Vincent - Max)"), "Max");
  assert.equal(logic.planName("Something else"), null);
});

test("full card renders the title, the highest limit, the bars, the pace and the status dots", (t) => {
  t.mock.method(Date, "now", () => NOW);
  const html = render(Card, { device: "max", status: ["sensor.claude_statut", "sensor.chatgpt_statut"] }).shadowRoot.innerHTML;
  assert.match(html, /Claude Max/);
  assert.match(html, /41 %<\/span><span class="sub">Semaine · Fable · limite la plus haute/);
  assert.match(html, /Semaine<\/span><span class="pct">33 %/);
  assert.match(html, /reset dans 4 j 4 h/);
  assert.match(html, /6,9 pts sous le rythme/);
  assert.match(html, /<i><\/i>Claude<\/button>/);
  assert.match(html, /title="Partially Degraded Service"/);
  assert.doesNotMatch(html, /Usage extra/);
});

test("worstLevel keeps the most severe level", () => {
  assert.equal(logic.worstLevel(["ok", "critical", "warning"]), "critical");
  assert.equal(logic.worstLevel(["unknown", "ok"]), "ok");
  assert.equal(logic.worstLevel(["unknown"]), "unknown");
});

test("header colour turns red when the extra credits are spent, even with low limits", () => {
  const off = render(Card, { device: "max" }).shadowRoot.innerHTML;
  assert.match(off, /--cu-color:var\(--success-color/);
  const spent = render(Card, { device: "max" }, fakeHass({ extraOn: true })).shadowRoot.innerHTML;
  assert.match(spent, /--cu-color:var\(--error-color/);
});

test("extra credits and API errors show when reported", () => {
  const html = render(Card, { device: "max" }, fakeHass({ extraOn: true, apiErrors: "2" })).shadowRoot.innerHTML;
  assert.match(html, /Usage extra · 400,51 \/ 400 crédits/);
  assert.match(html, /2 erreurs d’API/);
});

test("entity option finds the device; no device shows a message", () => {
  const byEntity = render(Card, { entity: "sensor.team_week_usage", language: "en" }).shadowRoot.innerHTML;
  assert.match(byEntity, /Claude Team/);
  assert.match(byEntity, /1 %/);
  const hass = { ...fakeHass(), entities: {} };
  assert.match(render(Card, {}, hass).shadowRoot.innerHTML, /Aucun appareil d’usage/);
});

test("mini card shows only the highest limit, without pace nor extra", () => {
  const html = render(MiniCard, { device: "max" }, fakeHass({ extraOn: true })).shadowRoot.innerHTML;
  assert.match(html, /Semaine · Fable<\/span>/);
  assert.doesNotMatch(html, /<span class="label">Semaine<\/span>/);
  assert.doesNotMatch(html, /rythme|Usage extra/);
});

function otherHass() {
  const ent = (id, device, platform, translation_key) => [id, { entity_id: id, device_id: device, platform, translation_key }];
  return {
    entities: Object.fromEntries([
      ent("sensor.grok_period", "grok", "grok_usage", "period_usage_percent"),
      ent("sensor.grok_reset", "grok", "grok_usage", "period_reset_time"),
      ent("sensor.grok_errors", "grok", "grok_usage", "api_error"),
      ent("sensor.codex_plan", "codex", "codex_usage", "plan"),
      ent("sensor.codex_5h", "codex", "codex_usage", "five_hour_usage"),
      ent("sensor.codex_5h_reset", "codex", "codex_usage", "five_hour_reset"),
      ent("sensor.codex_week", "codex", "codex_usage", "weekly_usage"),
      ent("sensor.codex_week_reset", "codex", "codex_usage", "weekly_reset"),
      ent("sensor.codex_spend_used", "codex", "codex_usage", "spend_used"),
      ent("sensor.codex_spend_limit", "codex", "codex_usage", "spend_limit"),
    ]),
    states: {
      "sensor.grok_period": { state: "18.5", attributes: {} },
      "sensor.grok_reset": { state: "2027-01-01T00:00:00+00:00", attributes: {} },
      "sensor.grok_errors": { state: "3", attributes: {} },
      "sensor.codex_plan": { state: "plus", attributes: {} },
      "sensor.codex_5h": { state: "12", attributes: {} },
      "sensor.codex_5h_reset": { state: "2026-12-21T18:00:00+00:00", attributes: {} },
      "sensor.codex_week": { state: "64", attributes: {} },
      "sensor.codex_week_reset": { state: RESET, attributes: {} },
      "sensor.codex_spend_used": { state: "4.5", attributes: { unit_of_measurement: "USD" } },
      "sensor.codex_spend_limit": { state: "20", attributes: { unit_of_measurement: "USD" } },
    },
    devices: { grok: { name: "Grok Usage (Cursor)" }, codex: { name: "Codex" } },
    locale: { language: "fr" }, config: { time_zone: "Europe/Paris" },
  };
}

test("grok device: weekly bar, API errors, title Grok", () => {
  const html = render(Card, { platform: "grok_usage" }, otherHass()).shadowRoot.innerHTML;
  assert.match(html, /<div class="name">Grok<\/div>/);
  assert.match(html, /Semaine<\/span><span class="pct">19 %/);
  assert.match(html, /3 erreurs d’API/);
  assert.doesNotMatch(html, /rythme|Usage extra|Dépenses/);
});

test("codex device: 5 hours and week bars, plan in the title, spend with its unit", () => {
  const html = render(Card, { entity: "sensor.codex_week" }, otherHass()).shadowRoot.innerHTML;
  assert.match(html, /<div class="name">Codex Plus<\/div>/);
  assert.match(html, /5 heures<\/span><span class="pct">12 %/);
  assert.match(html, /Semaine<\/span><span class="pct">64 %/);
  assert.match(html, /64 %<\/span><span class="sub">Semaine · limite la plus haute/);
  assert.match(html, /Dépenses · 4,5 \/ 20 USD/);
  assert.match(html, /--cu-color:var\(--warning-color/);
});

test("a click on a bar opens its more-info dialog", () => {
  const card = render(Card, { device: "max" });
  card.shadowRoot.listeners.click({ composedPath: () => [{ dataset: { more: "sensor.max_fable_limit" } }] });
  assert.equal(card.events[0].type, "hass-more-info");
  assert.equal(card.events[0].detail.entityId, "sensor.max_fable_limit");
});

test("both cards are registered for the card picker", () => {
  assert.deepEqual(plain(window.customCards.map((c) => c.type)), ["claude-usage-card", "claude-usage-mini-card"]);
});
