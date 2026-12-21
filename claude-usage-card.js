(() => {
  const CLAUDE_USAGE_CARD_VERSION = '1.1.1';
  const REFRESH_MS = 30000;
  const MINUTE_MS = 60000;
  const DEFAULT_WARNING = 60;
  const DEFAULT_CRITICAL = 85;
  const DOCS_URL = 'https://github.com/VPecquerie/ha-claude-usage-card';

  const LEVEL_COLORS = {
    ok: 'var(--success-color, #43a047)',
    warning: 'var(--warning-color, #ffa000)',
    critical: 'var(--error-color, #db4437)',
    unknown: 'var(--disabled-color, #9e9e9e)',
  };
  const STATUS_LEVELS = { none: 'ok', operational: 'ok', minor: 'warning', degraded_performance: 'warning', major: 'critical', partial_outage: 'critical', critical: 'critical', major_outage: 'critical' };
  const KIND_ORDER = { session: 0, five_hour: 0, weekly_all: 1, weekly_scoped: 2 };
  const PROFILES = {
    hass_claude_usage: {
      title: 'Claude', limits: true, pace: 'week_usage_pace', error: 'api_error',
      rows: [
        { kind: 'session', usage: 'session_usage_percent', reset: 'session_reset_time' },
        { kind: 'weekly_all', usage: 'week_usage_percent', reset: 'week_reset_time' },
        { kind: 'weekly_scoped', usage: 'week_sonnet_usage_percent', reset: 'week_sonnet_reset_time', model: 'Sonnet' },
      ],
      extra: { enabled: 'extra_usage_enabled', used: 'extra_usage_credits', limit: 'extra_usage_limit', credits: true },
    },
    codex_usage: {
      title: 'Codex', limits: false, plan: 'plan',
      rows: [
        { kind: 'five_hour', usage: 'five_hour_usage', reset: 'five_hour_reset' },
        { kind: 'weekly_all', usage: 'weekly_usage', reset: 'weekly_reset' },
      ],
      extra: { used: 'spend_used', limit: 'spend_limit', credits: false },
    },
    grok_usage: {
      title: 'Grok', limits: false, error: 'api_error',
      rows: [{ kind: 'weekly_all', usage: 'period_usage_percent', reset: 'period_reset_time' }],
    },
  };
  const DEFAULT_PLATFORM = 'hass_claude_usage';

  const TEXTS = {
    en: {
      session: 'Session', fiveHour: '5 hours', week: 'Week', weekModel: 'Week · {model}', resets: 'resets in {d}', resetsAt: '{when}',
      under: '{n} pts under the weekly pace', over: '{n} pts over the weekly pace', onPace: 'On the weekly pace',
      extra: 'Extra usage', credits: '{used} / {limit} credits', spend: 'Spend', amount: '{used} / {limit}', apiError: '{n} API errors on the last refresh',
      noDevice: 'No usage device found. Is Claude Usage, Codex Usage or Grok Usage set up?', noData: 'No usage reported yet',
      highest: 'highest limit', day: 'd', hour: 'h', min: 'min',
    },
    fr: {
      session: 'Session', fiveHour: '5 heures', week: 'Semaine', weekModel: 'Semaine · {model}', resets: 'reset dans {d}', resetsAt: '{when}',
      under: '{n} pts sous le rythme de la semaine', over: '{n} pts au-dessus du rythme de la semaine', onPace: 'Dans le rythme de la semaine',
      extra: 'Usage extra', credits: '{used} / {limit} crédits', spend: 'Dépenses', amount: '{used} / {limit}', apiError: '{n} erreurs d’API au dernier relevé',
      noDevice: 'Aucun appareil d’usage trouvé. Claude Usage, Codex Usage ou Grok Usage est-elle installée ?', noData: 'Aucun usage remonté pour l’instant',
      highest: 'limite la plus haute', day: 'j', hour: 'h', min: 'min',
    },
  };

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fill = (tpl, vars) => tpl.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');

  function numberOf(state) {
    if (!state || state.state === '' || state.state == null) return null;
    const n = Number(state.state);
    return Number.isFinite(n) ? n : null;
  }

  function isOn(state) {
    return !!state && ['true', 'on'].includes(String(state.state).toLowerCase());
  }

  function deviceEntities(hass, deviceId) {
    return Object.values(hass.entities || {}).filter((e) => e.device_id === deviceId && !e.hidden);
  }

  function findDevice(hass, config) {
    if (config.device) return config.device;
    if (config.entity) return hass.entities?.[config.entity]?.device_id || null;
    const platform = config.platform || DEFAULT_PLATFORM;
    const first = Object.values(hass.entities || {}).find((e) => e.platform === platform && e.device_id);
    return first ? first.device_id : null;
  }

  function discover(hass, deviceId) {
    const keys = {};
    const limits = [];
    const entities = deviceEntities(hass, deviceId);
    const platform = entities.map((e) => e.platform).find((name) => PROFILES[name]) || DEFAULT_PLATFORM;
    const profile = PROFILES[platform];
    for (const e of entities) {
      if (e.translation_key && !(e.translation_key in keys)) keys[e.translation_key] = e.entity_id;
      const attrs = hass.states[e.entity_id]?.attributes;
      if (profile.limits && attrs && typeof attrs.kind === 'string') limits.push(e.entity_id);
    }
    return { platform, profile, keys, limits };
  }

  function limitRow(hass, entityId) {
    const state = hass.states[entityId];
    const a = state.attributes;
    return { entity: entityId, kind: a.kind, model: a.model || null, percent: numberOf(state), resetsAt: a.resets_at || null, active: !!a.is_active };
  }

  function fallbackRow(hass, keys, spec) {
    const entity = keys[spec.usage];
    if (!entity) return null;
    const reset = keys[spec.reset] ? hass.states[keys[spec.reset]]?.state : null;
    return { entity, kind: spec.kind, model: spec.model || null, percent: numberOf(hass.states[entity]), resetsAt: reset, active: false };
  }

  function usageRows(hass, found) {
    const rows = found.limits.length
      ? found.limits.map((id) => limitRow(hass, id))
      : found.profile.rows.map((spec) => fallbackRow(hass, found.keys, spec)).filter(Boolean);
    return rows
      .filter((r) => r.percent != null)
      .sort((a, b) => (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) || String(a.model).localeCompare(String(b.model)));
  }

  function levelOf(percent, warning, critical) {
    if (percent == null) return 'unknown';
    if (percent >= critical) return 'critical';
    return percent >= warning ? 'warning' : 'ok';
  }

  const LEVEL_RANK = { unknown: 0, ok: 1, warning: 2, critical: 3 };

  function worstLevel(levels) {
    return levels.reduce((worst, level) => (LEVEL_RANK[level] > LEVEL_RANK[worst] ? level : worst), 'unknown');
  }

  function extraUsage(hass, found) {
    const spec = found.profile.extra;
    if (!spec || (spec.enabled && !isOn(hass.states[found.keys[spec.enabled]]))) return null;
    const entity = found.keys[spec.used];
    const used = numberOf(hass.states[entity]);
    if (used == null) return null;
    const limit = numberOf(hass.states[found.keys[spec.limit]]);
    const unit = spec.credits ? null : hass.states[entity]?.attributes?.unit_of_measurement || null;
    return { entity, used, limit, unit, credits: spec.credits, percent: limit ? (used / limit) * 100 : null };
  }

  function percentText(percent, lang) {
    const digits = percent > 0 && percent < 1 ? 1 : 0;
    const value = digits ? Math.max(percent, 0.1) : Math.round(percent);
    return `${new Intl.NumberFormat(lang, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value)} %`;
  }

  function highestRow(rows) {
    return rows.reduce((best, r) => (best && best.percent >= r.percent ? best : r), null);
  }

  function rowLabel(row, t) {
    if (row.kind === 'session') return t.session;
    if (row.kind === 'five_hour') return t.fiveHour;
    return row.model ? fill(t.weekModel, { model: row.model }) : t.week;
  }

  function durationText(ms, t) {
    const minutes = Math.max(0, Math.round(ms / MINUTE_MS));
    const days = Math.floor(minutes / 1440);
    const hours = Math.floor((minutes % 1440) / 60);
    const mins = minutes % 60;
    if (days) return hours ? `${days} ${t.day} ${hours} ${t.hour}` : `${days} ${t.day}`;
    if (hours) return mins ? `${hours} ${t.hour} ${String(mins).padStart(2, '0')}` : `${hours} ${t.hour}`;
    return `${mins} ${t.min}`;
  }

  function paceText(pace, t, lang = 'en') {
    if (pace == null) return null;
    const gap = Math.abs(pace);
    if (gap < 0.5) return { text: t.onPace, level: 'ok' };
    const n = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(gap);
    return pace < 0 ? { text: fill(t.under, { n }), level: 'ok' } : { text: fill(t.over, { n }), level: 'warning' };
  }

  function statusLevel(state) {
    return state ? STATUS_LEVELS[String(state.state).toLowerCase()] || 'unknown' : 'unknown';
  }

  function planName(deviceName) {
    const match = /\(.*-\s*([^)]+)\)\s*$/.exec(deviceName || '');
    return match ? match[1].trim() : null;
  }

  class ClaudeUsageCard extends HTMLElement {
    static getStubConfig(hass) {
      const device = hass ? findDevice(hass, {}) : null;
      return device ? { device } : {};
    }

    setConfig(config) {
      if (!config || typeof config !== 'object') throw new Error('Invalid configuration');
      this._config = { warning: DEFAULT_WARNING, critical: DEFAULT_CRITICAL, ...config };
      if (!this.shadowRoot) {
        this.attachShadow({ mode: 'open' });
        this.shadowRoot.addEventListener('click', (ev) => this._onClick(ev));
      }
      this._render();
    }

    set hass(hass) {
      this._hass = hass;
      this._render();
    }

    connectedCallback() {
      this._timer = setInterval(() => this._render(), REFRESH_MS);
    }

    disconnectedCallback() {
      clearInterval(this._timer);
    }

    get _compact() {
      return false;
    }

    getCardSize() {
      return 4;
    }

    getGridOptions() {
      return { columns: 12, min_columns: 6, rows: 'auto' };
    }

    _t() {
      const lang = (this._config.language || this._hass?.locale?.language || this._hass?.language || 'en').slice(0, 2);
      return TEXTS[lang] || TEXTS.en;
    }

    _lang() {
      return this._config.language || this._hass?.locale?.language || this._hass?.language || 'en';
    }

    _title(deviceId, found) {
      if (this._config.name) return this._config.name;
      const planEntity = found.profile.plan ? found.keys[found.profile.plan] : null;
      const planState = planEntity ? this._hass.states[planEntity]?.state : null;
      const plan = planState && !['unknown', 'unavailable'].includes(planState)
        ? planState.charAt(0).toUpperCase() + planState.slice(1)
        : planName(this._hass.devices?.[deviceId]?.name);
      return plan ? `${found.profile.title} ${plan}` : found.profile.title;
    }

    _statusEntries() {
      const raw = this._config.status;
      const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
      return list.map((item) => (typeof item === 'string' ? { entity: item } : item)).filter((item) => item?.entity);
    }

    _statusName(item) {
      if (item.name) return item.name;
      const friendly = this._hass.states[item.entity]?.attributes?.friendly_name || item.entity;
      return friendly.replace(/\s+(statut|status)$/i, '');
    }

    _resetText(resetsAt, now, t) {
      const at = Date.parse(resetsAt);
      if (!Number.isFinite(at) || at <= now) return '';
      const when = new Intl.DateTimeFormat(this._lang(), {
        weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: this._hass.config?.time_zone,
      }).format(at);
      return `${fill(t.resets, { d: durationText(at - now, t) })} · ${when}`;
    }

    _render() {
      if (!this.shadowRoot || !this._config || !this._hass) return;
      const t = this._t();
      const deviceId = findDevice(this._hass, this._config);
      if (!deviceId) {
        this.shadowRoot.innerHTML = `${this._styles()}<ha-card><div class="empty">${esc(t.noDevice)}</div></ha-card>`;
        return;
      }
      const found = discover(this._hass, deviceId);
      const rows = usageRows(this._hass, found);
      const top = highestRow(rows);
      const extra = extraUsage(this._hass, found);
      const level = worstLevel([top?.percent, extra?.percent].map((p) => levelOf(p, this._config.warning, this._config.critical)));
      const now = Date.now();
      const shown = this._compact ? (top ? [top] : []) : rows;
      this.shadowRoot.innerHTML = `${this._styles()}<ha-card style="--cu-color:${LEVEL_COLORS[level]}">` +
        this._header(deviceId, found, top, t) +
        `<div class="body">${shown.length ? shown.map((r) => this._bar(r, now, t)).join('') : `<div class="muted">${esc(t.noData)}</div>`}` +
        (this._compact ? '' : this._pace(found, t) + this._extra(found, extra, t)) +
        this._apiError(found, t) + '</div></ha-card>';
    }

    _header(deviceId, found, top, t) {
      const value = top ? percentText(top.percent, this._lang()) : '—';
      const sub = top ? `${rowLabel(top, t)} · ${t.highest}` : '';
      return '<div class="head"><div class="badge"><ha-icon icon="mdi:robot-happy-outline"></ha-icon></div>' +
        `<div class="titles"><div class="name">${esc(this._title(deviceId, found))}</div>${this._statusDots()}</div>` +
        `<button class="hero" data-more="${esc(top?.entity || '')}"><span class="val">${esc(value)}</span><span class="sub">${esc(sub)}</span></button></div>`;
    }

    _statusDots() {
      const entries = this._statusEntries();
      if (!entries.length) return '';
      return '<div class="dots">' + entries.map((item) => {
        const state = this._hass.states[item.entity];
        const title = state?.attributes?.description || state?.state || '';
        return `<button class="dot" data-more="${esc(item.entity)}" title="${esc(title)}" style="--dot:${LEVEL_COLORS[statusLevel(state)]}"><i></i>${esc(this._statusName(item))}</button>`;
      }).join('') + '</div>';
    }

    _bar(row, now, t) {
      const level = levelOf(row.percent, this._config.warning, this._config.critical);
      const width = Math.min(100, Math.max(0, row.percent));
      return `<button class="row" data-more="${esc(row.entity)}" style="--bar:${LEVEL_COLORS[level]}">` +
        `<div class="line"><span class="label">${esc(rowLabel(row, t))}</span><span class="pct">${esc(percentText(row.percent, this._lang()))}</span></div>` +
        `<div class="track"><div class="fill" style="width:${width}%"></div></div>` +
        `<div class="reset">${esc(this._resetText(row.resetsAt, now, t))}</div></button>`;
    }

    _pace(found, t) {
      const entity = found.profile.pace ? found.keys[found.profile.pace] : null;
      const pace = paceText(entity ? numberOf(this._hass.states[entity]) : null, t, this._lang());
      if (!pace) return '';
      return `<button class="note" data-more="${esc(entity)}" style="--note:${LEVEL_COLORS[pace.level]}"><ha-icon icon="mdi:speedometer"></ha-icon>${esc(pace.text)}</button>`;
    }

    _extra(found, extra, t) {
      if (!extra) return '';
      const { entity, used, limit, unit, credits, percent } = extra;
      const fmt = new Intl.NumberFormat(this._lang(), { maximumFractionDigits: 2 });
      const amounts = { used: fmt.format(used), limit: limit == null ? '' : fmt.format(limit) };
      const value = limit == null ? amounts.used : fill(credits ? t.credits : t.amount, amounts);
      const label = credits ? t.extra : t.spend;
      const level = levelOf(percent, this._config.warning, this._config.critical);
      return `<button class="note" data-more="${esc(entity)}" style="--note:${LEVEL_COLORS[level]}">` +
        `<ha-icon icon="mdi:credit-card-outline"></ha-icon>${esc(label)} · ${esc(value)}${unit ? ` ${esc(unit)}` : ''}</button>`;
    }

    _apiError(found, t) {
      const entity = found.profile.error ? found.keys[found.profile.error] : null;
      const n = entity ? numberOf(this._hass.states[entity]) : null;
      if (!n) return '';
      return `<button class="note" data-more="${esc(entity)}" style="--note:${LEVEL_COLORS.critical}"><ha-icon icon="mdi:alert-circle-outline"></ha-icon>${esc(fill(t.apiError, { n }))}</button>`;
    }

    _onClick(ev) {
      const el = ev.composedPath ? ev.composedPath().find((n) => n?.dataset?.more !== undefined) : null;
      const entityId = el?.dataset?.more;
      if (!entityId) return;
      this.dispatchEvent(new CustomEvent('hass-more-info', { detail: { entityId }, bubbles: true, composed: true }));
    }

    _styles() {
      return '<style>' +
        ':host{display:block}ha-card{overflow:hidden;height:100%;display:flex;flex-direction:column}' +
        'button{all:unset;box-sizing:border-box;cursor:pointer}button:focus-visible{outline:2px solid var(--primary-color,#03a9f4);outline-offset:2px;border-radius:8px}' +
        '.head{display:flex;align-items:center;gap:10px;padding:14px 14px 4px}' +
        '.badge{width:40px;height:40px;border-radius:50%;display:grid;place-items:center;flex:none;background:color-mix(in srgb,var(--cu-color) 22%,transparent);color:var(--cu-color)}' +
        '.titles{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1}.name{font-size:16px;font-weight:500;line-height:1.2;color:var(--primary-text-color)}' +
        '.dots{display:flex;flex-wrap:wrap;gap:4px 10px}.dot{display:inline-flex;align-items:center;gap:5px;font-size:11px;color:var(--secondary-text-color)}' +
        '.dot i{width:7px;height:7px;border-radius:50%;background:var(--dot)}' +
        '.hero{display:flex;flex-direction:column;align-items:flex-end;flex:none}.val{font-size:24px;line-height:1.1;color:var(--cu-color);font-weight:500}' +
        '.sub{font-size:11px;color:var(--secondary-text-color)}' +
        '.body{padding:8px 14px 14px;display:flex;flex-direction:column;gap:10px}' +
        '.row{display:flex;flex-direction:column;gap:4px}.line{display:flex;justify-content:space-between;gap:8px;font-size:13px}' +
        '.label{color:var(--primary-text-color)}.pct{color:var(--bar);font-weight:600}' +
        '.track{height:8px;border-radius:4px;background:var(--secondary-background-color,rgba(128,128,128,.18));overflow:hidden}' +
        '.fill{height:100%;border-radius:4px;background:var(--bar);transition:width .4s ease}' +
        '.reset{font-size:11px;color:var(--secondary-text-color);min-height:13px}' +
        '.note{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--secondary-text-color)}.note ha-icon{--mdc-icon-size:16px;color:var(--note)}' +
        '.muted,.empty{font-size:13px;color:var(--secondary-text-color)}.empty{padding:16px}' +
        '@media (prefers-reduced-motion:reduce){.fill{transition:none}}' +
        '</style>';
    }
  }

  class ClaudeUsageMiniCard extends ClaudeUsageCard {
    get _compact() {
      return true;
    }

    getCardSize() {
      return 2;
    }
  }

  const CARDS = [
    { type: 'claude-usage-card', element: ClaudeUsageCard, name: 'Claude Usage Card', description: 'AI plan usage (Claude, Codex, Grok): limits, resets, weekly pace, extra credits and service status' },
    { type: 'claude-usage-mini-card', element: ClaudeUsageMiniCard, name: 'Claude Usage Mini Card', description: 'Compact Claude usage card: the highest limit, its reset and the service status' },
  ];
  window.customCards = window.customCards || [];
  for (const card of CARDS) {
    if (!customElements.get(card.type)) customElements.define(card.type, card.element);
    if (!window.customCards.some((c) => c.type === card.type)) {
      window.customCards.push({ type: card.type, name: card.name, description: card.description, documentationURL: DOCS_URL });
    }
  }
  window.ClaudeUsageCardLogic = { PROFILES, percentText, extraUsage, discover, usageRows, levelOf, worstLevel, highestRow, rowLabel, durationText, paceText, statusLevel, planName, TEXTS };
  console.info(`%c CLAUDE-USAGE-CARD %c v${CLAUDE_USAGE_CARD_VERSION} `, 'color:#fff;background:#d97757;font-weight:700', 'color:#d97757;background:#fff');
})();
